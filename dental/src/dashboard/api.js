/**
 * Calls dashboard API for office owners and the front desk.
 * Served by the same Lambda as the Retell webhooks (AWS, under the BAA).
 *
 *   GET  /app                          the dashboard page (static, no PHI in it)
 *   GET  /api/me                       signed-in user + offices they can see
 *   GET  /api/calls?status=&office_id=&before=&limit=
 *   GET  /api/calls/:id                one call: summary, transcript, requests, messages
 *   POST /api/calls/:id/follow-up      { "status": "booked" | "called_back" | "closed" | "open" }
 *
 * Every /api request needs "Authorization: Bearer <Cognito access token>".
 * Access is per office via phi.staff_members; every read and change is written
 * to phi.access_log (HIPAA access audit).
 */
const { dashboardPage } = require('./page');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SET_STATUS = ['open', 'booked', 'called_back', 'closed'];
const LIST_STATUS = ['none', 'open', 'booked', 'called_back', 'closed'];

const json = (status, obj) => ({
  status,
  headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  body: JSON.stringify(obj)
});

function header(headers, name) {
  const k = Object.keys(headers || {}).find((h) => h.toLowerCase() === name);
  return k ? headers[k] : undefined;
}

function parseQuery(path) {
  const i = path.indexOf('?');
  return i < 0 ? {} : Object.fromEntries(new URLSearchParams(path.slice(i + 1)));
}

function createDashboard(deps) {
  const { env, phi, officeStore, verifyToken } = deps;

  async function authenticate(req) {
    const m = /^Bearer (.+)$/.exec(header(req.headers, 'authorization') || '');
    if (!m || !verifyToken) return null;
    const claims = await verifyToken(m[1]);
    if (!claims?.sub) return null;
    const memberships = await phi.staffBySub(claims.sub);
    if (!memberships.length) return null;
    return { sub: claims.sub, staffId: memberships[0].id, email: memberships[0].email, memberships };
  }

  const audit = (user, action, type, id, req) =>
    phi.logAccess({ actor: user.staffId, action, target_type: type, target_id: String(id), ip: header(req.headers, 'x-forwarded-for')?.split(',')[0] });

  return async function handle(req) {
    const path = req.path.split('?')[0];

    if (req.method === 'GET' && (path === '/app' || path === '/app/')) {
      return {
        status: 200,
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
          'content-security-policy': `default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'${env.COGNITO_DOMAIN ? ' ' + env.COGNITO_DOMAIN : ''}; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
          'x-content-type-options': 'nosniff',
          'referrer-policy': 'no-referrer'
        },
        body: dashboardPage({
          cognitoDomain: env.COGNITO_DOMAIN || '',
          clientId: env.COGNITO_CLIENT_ID || '',
          redirectUri: env.DASHBOARD_URL ? `${env.DASHBOARD_URL.replace(/\/$/, '')}/app` : ''
        })
      };
    }
    if (!path.startsWith('/api/')) return null;

    const user = await authenticate(req);
    if (!user) return json(401, { error: 'unauthorized' });
    const officeIds = user.memberships.map((m) => m.office_id);

    if (req.method === 'GET' && path === '/api/me') {
      const offices = [];
      for (const m of user.memberships) {
        const o = await officeStore.getById(m.office_id);
        offices.push({ id: m.office_id, name: o?.name || 'Office', role: m.role, booking_mode: o?.booking_mode || 'request' });
      }
      return json(200, { email: user.email, offices });
    }

    if (req.method === 'GET' && path === '/api/calls') {
      const q = parseQuery(req.path);
      if (q.office_id && !officeIds.includes(q.office_id)) return json(403, { error: 'forbidden' });
      if (q.status && !LIST_STATUS.includes(q.status)) return json(400, { error: 'bad_status' });
      const before = q.before && !Number.isNaN(Date.parse(q.before)) ? new Date(q.before).toISOString() : undefined;
      const calls = await phi.listCalls(q.office_id ? [q.office_id] : officeIds, { status: q.status, before, limit: Math.min(Number(q.limit) || 50, 200) });
      await audit(user, 'list_calls', 'office', q.office_id || officeIds.join(','), req);
      return json(200, { calls });
    }

    const one = /^\/api\/calls\/([^/]+)(\/follow-up)?$/.exec(path);
    if (one) {
      const [, id, followUp] = one;
      if (!UUID.test(id)) return json(404, { error: 'not_found' });
      const call = await phi.getCallById(id);
      if (!call || !officeIds.includes(call.office_id)) return json(404, { error: 'not_found' }); // don't reveal other offices' ids

      if (req.method === 'GET' && !followUp) {
        const detail = await phi.callDetail(call.retell_call_id);
        await audit(user, 'view_call', 'call', id, req);
        const { recording_s3_key: rec, purge_after: _p, metrics_counted: _m, alert_sent_at: _a, ...rest } = call;
        return json(200, {
          call: { ...rest, has_recording: !!rec },
          requests: detail.requests.map((b) => ({
            id: b.id, status: b.status, appointment_kind: b.appointment_kind, patient_name: b.patient_name,
            callback_number: b.callback_number, is_new_patient: b.is_new_patient, insurance_carrier: b.insurance_carrier,
            reason: b.reason, preferred_times: typeof b.preferred_times === 'string' ? JSON.parse(b.preferred_times) : b.preferred_times,
            start_time: b.start_time, created_at: b.created_at
          })),
          messages: detail.messages.map((m) => ({
            id: m.id, reason: m.reason, urgency: m.urgency, caller_name: m.caller_name, callback_number: m.callback_number,
            note: m.note, preferred_language: m.preferred_language, status: m.status, created_at: m.created_at
          }))
        });
      }

      if (req.method === 'POST' && followUp) {
        let body;
        try { body = JSON.parse(req.rawBody || '{}'); } catch { return json(400, { error: 'bad_json' }); }
        if (!SET_STATUS.includes(body.status)) return json(400, { error: 'bad_status' });
        const updated = await phi.setFollowUp(id, body.status, user.staffId);
        await audit(user, `follow_up_${body.status}`, 'call', id, req);
        return json(200, { id, follow_up_status: updated.follow_up_status, follow_up_at: updated.follow_up_at });
      }
    }
    return json(404, { error: 'not_found' });
  };
}

module.exports = { createDashboard };
