/**
 * Calls dashboard API for office owners and the front desk.
 * Served by the same Lambda as the Retell webhooks (AWS, under the BAA).
 *
 *   GET  /app                          the dashboard (React build from dental/web, see next.js; static, no PHI in it)
 *   GET  /app/assets/*                 its hashed bundles
 *   GET  /app/classic                  the previous dashboard page, kept as a fallback (same sign-in)
 *   GET  /api/me                       signed-in user + offices they can see
 *   GET  /api/calls?status=&office_id=&before=&limit=
 *   GET  /api/calls/:id                one call: summary, transcript, requests, messages
 *   POST /api/calls/:id/follow-up      { "status": "booked" | "called_back" | "closed" | "open" }
 *   POST /api/calls/:id/notes          { "text": "1-1000 chars" }  -> the new note; detail also returns notes + history
 *   GET  /api/calls/:id/recording      { url } presigned S3 GET, valid 5 minutes (404 when there is no recording)
 *   POST /api/calls/:id/assign         { "to": "me" | null }  who is calling them back (the signed-in user's email, or nobody)
 *   POST /api/calls/:id/callback       { "result": "reached" | "no_answer" | "voicemail" }  log one call-back try
 *   POST /api/calls/:id/text           { "text": "1-320 chars" }  text the patient from the office's number (staff of that office;
 *                                      refused when texting is off, the number opted out, or outside 8 AM-9 PM office time;
 *                                      counts as a call-back try with channel Text and pauses auto mode in that thread)
 *   GET  /api/texts/summary?office_id= texts received / sent today (counts only)
 *   GET  /api/offices/:id/settings     what the AI knows about an office (owners of that office, or Svaraa admins)
 *   PUT  /api/offices/:id/settings     save it; the next inbound call uses it (no redeploy)
 *   GET|POST /api/offices/:id/ai-pause   is Ava paused; { paused, duration?: '1h' | 'today' | 'until_resumed', number? }
 *   GET|PUT  /api/offices/:id/retention  how long recordings and transcripts are kept; { days: null | 30-3650 }
 *   GET  /api/verifications?office_id=&from=&to=   insurance verification sheets for upcoming visits (default: next 7 days)
 *   GET  /api/verifications/:office/:sheet         one full sheet (sheet id = "<visit date>#<appointment id>", URL-encoded)
 *   POST /api/verifications/:office/:sheet/review  { "status": "verified" | "needs_attention" | "called_payer", "note"?: "..." }
 *   POST /api/verifications/run                    { "office_id" } run the check now (owners of that office, Svaraa admins)
 *   POST /api/verifications/sandbox                { "office_id" } Svaraa admins, test offices only, Stedi TEST key only:
 *                                                  run Stedi's 5 mock members (fictional) and store their sheets
 *   POST /api/verifications/try                    { office_id, first_name, last_name, dob, payer_id, member_id, procedure? }
 *                                                  "Check a patient": one typed-in check. Svaraa admins or the office's owners,
 *                                                  test offices only, Stedi TEST key only. -> { sheet_id, status, errors }
 *   GET  /api/outreach, POST /api/campaigns, GET /api/campaigns/:id, POST /api/campaigns/:id/status
 *                                      reactivation campaigns (src/dashboard/outreach-api.js)
 *   /api/lab/*, /api/lab-share/*       lab cases, and the page an outside lab opens (src/dashboard/lab-api.js)
 *   GET  /api/admin/usage?days=30      Svaraa admins only (Cognito group "svaraa-admins"): calls, minutes,
 *                                      Retell cost, LLM tokens and latency across ALL offices. PHI-free:
 *                                      no caller numbers, names, summaries or transcripts.
 *
 * Every /api request needs "Authorization: Bearer <Cognito access token>".
 * Access is per office via phi.staff_members; every read and change is written
 * to phi.access_log (HIPAA access audit).
 */
const { computeRevenue, visitValues } = require('./revenue');
const { computeOverview, windows, RANGES } = require('./overview');
const { dashboardPage } = require('./page');
const { nextPage, nextAsset, hasBuild } = require('./next');
const { usageFrom } = require('../retell/events');
const { localDate } = require('../lib/time');
const { buildSchedule } = require('./schedule');
const { validateSettings, settingsView, outreachChannels } = require('./settings');
const { presignS3Get } = require('../lib/s3-presign');
const { runVerification, addDays } = require('../eligibility/job');
const { runSandbox, runOne, validateTry, PAYERS, CATEGORY_STC } = require('../eligibility/sandbox');
const { REVIEW_STATUS } = require('../store/verification-store');
const { createOutreachApi } = require('./outreach-api');
const { createTeamApi } = require('./team-api');
const { createLabApi } = require('./lab-api');
const { PERMS, ROLE_LABEL, normRole, permsFor, isBillingCall } = require('./rbac');
const { inAppEvents } = require('../notify/prefs');
const { textingState, sendStaffText, messageView, textCounts, MAX_TEXT, WINDOW } = require('../sms/conversation');
const { texting } = require('../sms/texting');
const { zonedTimeToUtc } = require('../lib/time');
const { forwardedPublicHost } = require('../lib/public-host');
const { isStuck } = require('../booking/settle');
const { pause, resume, pauseView, defaultNumber, timersRunning } = require('../voice/pause');
const { retentionView, setRetention, validDays } = require('../jobs/cleanup');
const { toE164 } = require('../lib/phone');

const ADMIN_GROUP = 'svaraa-admins';
const BACKFILL_PER_REQUEST = 10;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SET_STATUS = ['open', 'booked', 'called_back', 'closed'];
const CALLBACK_RESULTS = ['reached', 'no_answer', 'voicemail'];
const NOTE_MAX = 1000;
const RECORDING_URL_SECONDS = 300;
const LIST_STATUS = ['none', 'open', 'booked', 'called_back', 'closed'];

const json = (status, obj) => ({
  status,
  headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'strict-transport-security': 'max-age=31536000; includeSubDomains', 'x-content-type-options': 'nosniff' },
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
  const outreach = createOutreachApi(deps);
  const team = createTeamApi(deps);
  const lab = createLabApi(deps);

  async function authenticate(req) {
    const m = /^Bearer (.+)$/.exec(header(req.headers, 'authorization') || '');
    if (!m || !verifyToken) return null;
    const claims = await verifyToken(m[1]);
    if (!claims?.sub) return null;
    const groups = claims['cognito:groups'] || [];
    // Group claim, or the deploy-time list of admin user ids (covers tokens issued
    // before the user was added to the group; they'd otherwise need to sign out/in).
    const adminSubs = String(env.SVARAA_ADMIN_SUBS || '').split(',').map((x) => x.trim()).filter(Boolean);
    const isAdmin = (Array.isArray(groups) && groups.includes(ADMIN_GROUP)) || adminSubs.includes(claims.sub);
    const memberships = await phi.staffBySub(claims.sub);
    if (!memberships.length && !isAdmin) return { unlinked: true }; // signed in, but no office (or access turned off)
    // What this person may do in each office (rbac.js). Super Admins: everything.
    const perms = {};
    for (const m of memberships) perms[m.office_id] = isAdmin ? new Set(PERMS) : permsFor(m.role, await officeStore.getById(m.office_id));
    return { sub: claims.sub, staffId: memberships[0]?.id || claims.sub, email: memberships[0]?.email || claims.username || '', memberships, isAdmin, perms };
  }

  /** Sandbox checks need a Stedi client in mock or TEST mode: a production key never runs the mock members. */
  const sandboxReady = () => !!(deps.stedi && deps.verifications && ['mock', 'test'].includes(deps.stediMode));

  // People whose role may "Change the AI agent" edit their offices; Svaraa admins can edit every dental office.
  const can = (user, officeId, perm) => !!user.perms?.[officeId]?.has(perm);

  async function editableOffices(user) {
    const own = [];
    for (const m of user.memberships.filter((x) => can(user, x.office_id, 'change_ai'))) {
      const o = await officeStore.getById(m.office_id);
      if (o) own.push({ id: o.id, name: o.name });
    }
    if (!user.isAdmin || !officeStore.listDental) return own;
    const all = await officeStore.listDental();
    return [...own, ...all.filter((o) => !own.some((x) => x.id === o.id))];
  }

  // Retell GET /v2/get-call, used to fill usage for calls whose webhook lacked it.
  const fetchRetellCall = deps.fetchRetellCall || (env.RETELL_API_KEY && env.DENTAL_MOCKS !== '1'
    ? async (id) => {
      const res = await fetch(`https://api.retellai.com/v2/get-call/${encodeURIComponent(id)}`, { headers: { Authorization: `Bearer ${env.RETELL_API_KEY}` } });
      return res.ok ? res.json() : null;
    }
    : null);

  async function adminUsage(days) {
    const tz = env.ADMIN_TIMEZONE || 'America/New_York';
    const now = deps.now ? deps.now() : new Date();
    const since = new Date(now.getTime() - days * 86400000).toISOString();
    let rows = (await phi.usageSince(since)).filter((r) => r.direction !== 'sms'); // text threads are not calls

    // Self-heal: fetch usage from Retell for finished calls that don't have it yet.
    if (fetchRetellCall) {
      const missing = rows.filter((r) => r.cost_cents == null && r.duration_seconds != null && r.retell_call_id).slice(0, BACKFILL_PER_REQUEST);
      for (const r of missing) {
        try {
          const c = await fetchRetellCall(r.retell_call_id);
          const u = c ? usageFrom(c) : {};
          if (Object.keys(u).length) { await phi.upsertCall(r.retell_call_id, u); Object.assign(r, u); }
        } catch { /* leave it for the next load */ }
      }
    }

    const names = new Map();
    for (const id of new Set(rows.map((r) => r.office_id).filter(Boolean))) names.set(id, (await officeStore.getById(id))?.name || 'Unknown office');
    const usd = (cents) => Math.round((cents || 0)) / 100;
    const median = (xs) => { const v = xs.filter((x) => typeof x === 'number').sort((a, b) => a - b); return v.length ? v[Math.floor((v.length - 1) / 2)] : null; };
    const bump = (map, key, init) => { if (!map.has(key)) map.set(key, init()); return map.get(key); };

    const totals = { calls: rows.length, seconds: 0, cost_cents: 0, calls_with_cost: 0, llm_tokens: 0, calls_with_tokens: 0 };
    const byDay = new Map(); const byOffice = new Map(); const byProduct = new Map(); const outcomes = {}; const disconnections = {};
    for (const r of rows) {
      const sec = Number(r.duration_seconds) || 0; const cents = typeof r.cost_cents === 'number' ? r.cost_cents : null;
      totals.seconds += sec;
      if (cents != null) { totals.cost_cents += cents; totals.calls_with_cost++; }
      if (typeof r.llm_tokens === 'number') { totals.llm_tokens += r.llm_tokens; totals.calls_with_tokens++; }
      const d = bump(byDay, localDate(new Date(r.started_at), tz), () => ({ calls: 0, seconds: 0, cost_cents: 0 }));
      d.calls++; d.seconds += sec; d.cost_cents += cents || 0;
      const o = bump(byOffice, r.office_id || 'unknown', () => ({ calls: 0, seconds: 0, cost_cents: 0, llm_tokens: 0, follow_up: 0, urgent: 0 }));
      o.calls++; o.seconds += sec; o.cost_cents += cents || 0; o.llm_tokens += r.llm_tokens || 0;
      if (r.follow_up_status && r.follow_up_status !== 'none') o.follow_up++;
      if (r.emergency_tier) o.urgent++;
      for (const p of r.cost_products || []) bump(byProduct, p.product, () => ({ cents: 0 })).cents += Number(p.cents) || 0;
      outcomes[r.outcome || 'none'] = (outcomes[r.outcome || 'none'] || 0) + 1;
      if (r.disconnection_reason) disconnections[r.disconnection_reason] = (disconnections[r.disconnection_reason] || 0) + 1;
    }
    const minutes = totals.seconds / 60;
    return {
      range: { since, days, timezone: tz },
      totals: {
        calls: totals.calls,
        minutes: Math.round(minutes * 10) / 10,
        avg_duration_seconds: totals.calls ? Math.round(totals.seconds / totals.calls) : 0,
        cost_usd: usd(totals.cost_cents),
        cost_per_call_usd: totals.calls_with_cost ? usd(totals.cost_cents / totals.calls_with_cost) : null,
        cost_per_minute_usd: minutes ? usd(totals.cost_cents / minutes) : null,
        calls_with_cost: totals.calls_with_cost,
        llm_tokens: totals.llm_tokens,
        avg_tokens_per_call: totals.calls_with_tokens ? Math.round(totals.llm_tokens / totals.calls_with_tokens) : null,
        latency_p50_ms: median(rows.map((r) => r.latency_p50_ms))
      },
      by_day: [...byDay].map(([date, v]) => ({ date, calls: v.calls, minutes: Math.round(v.seconds / 6) / 10, cost_usd: usd(v.cost_cents) }))
        .sort((a, b) => (a.date < b.date ? -1 : 1)),
      by_office: [...byOffice].map(([id, v]) => ({ office_id: id, name: names.get(id) || 'Unknown office', calls: v.calls,
        minutes: Math.round(v.seconds / 6) / 10, cost_usd: usd(v.cost_cents), llm_tokens: v.llm_tokens, follow_ups: v.follow_up, urgent: v.urgent }))
        .sort((a, b) => b.calls - a.calls),
      by_product: [...byProduct].map(([product, v]) => ({ product, cost_usd: usd(v.cents) })).sort((a, b) => b.cost_usd - a.cost_usd),
      outcomes, disconnections,
      calls: rows.sort((a, b) => (a.started_at < b.started_at ? 1 : -1)).slice(0, 200).map((r) => ({
        id: r.id, started_at: r.started_at, office: names.get(r.office_id) || 'Unknown office', duration_seconds: r.duration_seconds,
        cost_usd: typeof r.cost_cents === 'number' ? r.cost_cents / 100 : null, llm_tokens: r.llm_tokens ?? null, llm_requests: r.llm_requests ?? null,
        latency_p50_ms: r.latency_p50_ms ?? null, intent: r.intent, outcome: r.outcome, follow_up_status: r.follow_up_status,
        disconnection_reason: r.disconnection_reason, language: r.language, direction: r.direction
      }))
    };
  }

  const audit = (user, action, type, id, req, officeId) =>
    phi.logAccess({ actor: user.staffId, action, target_type: type, target_id: String(id), ip: header(req.headers, 'x-forwarded-for')?.split(',')[0],
      ...(officeId ? { office_id: officeId } : {}) });
  // Settings > Users etc.: "Manage users and security" in that office, or a Super Admin who may edit it.
  const canManageUsers = (user) => async (officeId) => can(user, officeId, 'manage_users') || (user.isAdmin && (await editableOffices(user)).some((o) => o.id === officeId));
  // Calls a person may open: all of them with "View calls", only billing and insurance ones with "See billing conversations".
  const canSeeCall = (user, c) => can(user, c.office_id, 'view_calls') || (can(user, c.office_id, 'view_billing') && isBillingCall(c));
  const DENIED = { error: 'forbidden', reason: 'role' };

  return async function handle(req) {
    const path = req.path.split('?')[0];

    // Audio plays straight from the recordings bucket (presigned URL), so allow exactly that host.
    const mediaSrc = env.RECORDINGS_BUCKET ? ` https://${env.RECORDINGS_BUCKET}.s3.${env.AWS_REGION || 'us-east-1'}.amazonaws.com` : '';
    // On the custom domain (app.svaraa.co via CloudFront) sign-in returns there; otherwise to DASHBOARD_URL.
    const publicBase = forwardedPublicHost(req.headers, env);
    const signInCfg = () => ({
      cognitoDomain: env.COGNITO_DOMAIN || '',
      clientId: env.COGNITO_CLIENT_ID || '',
      // Both dashboards return from sign-in to /app (the callback URL Cognito knows); the classic page
      // remembers it came from /app/classic and the new app sends it back there.
      redirectUri: publicBase ? `https://${publicBase}/app` : env.DASHBOARD_URL ? `${env.DASHBOARD_URL.replace(/\/$/, '')}/app` : ''
    });
    // /app/lab-case is the outside lab's page: same bundle, no sign-in (web/src/pages/LabGuest.tsx).
    if (req.method === 'GET' && (path === '/app' || path === '/app/' || path === '/app/lab-case') && hasBuild()) {
      return nextPage(signInCfg(), { cognitoDomain: env.COGNITO_DOMAIN || '', mediaSrc });
    }
    const asset = /^\/app\/assets\/([^/]+)$/.exec(path);
    if (req.method === 'GET' && asset) return nextAsset(asset[1]) || json(404, { error: 'not_found' });
    if (req.method === 'GET' && (path === '/app' || path === '/app/' || path === '/app/classic')) {
      return {
        status: 200,
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
          'content-security-policy': `default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'${env.COGNITO_DOMAIN ? ' ' + env.COGNITO_DOMAIN : ''}; media-src 'self'${mediaSrc}; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
          'x-content-type-options': 'nosniff',
          'referrer-policy': 'no-referrer',
          'strict-transport-security': 'max-age=31536000; includeSubDomains',
          'permissions-policy': 'camera=(), microphone=(), geolocation=()'
        },
        body: dashboardPage(signInCfg())
      };
    }
    if (req.method === 'GET' && path.startsWith('/app/')) return json(404, { error: 'not_found' });
    if (!path.startsWith('/api/')) return null;

    // The outside lab has a link and a code instead of an account; lab-api.js checks both.
    if (path.startsWith('/api/lab-share/')) return lab.guest(req, path, { json, header });

    const user = await authenticate(req);
    if (!user) return json(401, { error: 'unauthorized' });
    if (user.unlinked) return json(403, { error: 'no_office' }); // not a 401: signing in again would not help, and the page would loop
    const officeIds = user.memberships.map((m) => m.office_id);

    if (req.method === 'GET' && path === '/api/me') {
      const offices = [];
      for (const m of user.memberships) {
        const o = await officeStore.getById(m.office_id);
        offices.push({ id: m.office_id, name: o?.name || 'Office', role: normRole(m.role), role_label: user.isAdmin ? ROLE_LABEL.super_admin : ROLE_LABEL[normRole(m.role)],
          perms: [...(user.perms[m.office_id] || [])], in_app: o ? inAppEvents(o, m.role) : [], booking_mode: o?.booking_mode || 'request', ai_name: o?.dental?.ai_name || '', timezone: o?.timezone || 'America/New_York', business_hours: o?.business_hours || null,
          verification: !!o?.dental?.verification?.enabled,
          // Stedi sandbox check: Svaraa admins, test offices, and only with a Stedi TEST key (or offline mocks).
          verify_sandbox: !!(user.isAdmin && o?.test_office && sandboxReady()),
          // "Check a patient" form: same gates, but the test office's owners may use it too.
          verify_try: !!((user.isAdmin || can(user, m.office_id, 'change_ai')) && o?.test_office && sandboxReady()) });
      }
      return json(200, { email: user.email, offices, is_admin: user.isAdmin, editable_offices: await editableOffices(user),
        ...(offices.some((o) => o.verify_try) ? { try_options: { payers: PAYERS, categories: Object.entries(CATEGORY_STC).map(([key, [, label]]) => ({ key, label })) } } : {}) });
    }

    // Teammates to assign conversations to (any member of the office; names and emails only).
    const peoplePath = /^\/api\/offices\/([^/]+)\/people$/.exec(path);
    if (peoplePath && req.method === 'GET') {
      if (!officeIds.includes(peoplePath[1]) || !phi.listStaff) return json(403, { error: 'forbidden' });
      const staff = await phi.listStaff(peoplePath[1]);
      return json(200, { people: staff.filter((s) => s.active !== false && s.email).map((s) => ({ email: s.email, name: s.name || s.email.split('@')[0], role: normRole(s.role) }))
        .sort((a, b) => a.name.localeCompare(b.name)) });
    }

    if (/^\/api\/offices\/[^/]+\/(team|users|roles|notifications|audit)(\/|$)/.test(path)) {
      const res = await team(req, path, user, { json, audit, parseQuery, canManageUsers: canManageUsers(user), canSeeActivity: (oid) => user.isAdmin || can(user, oid, 'view_activity') });
      if (res) return res;
    }

    // Role checks for whole pages (row-level checks for calls are below).
    {
      const q = parseQuery(req.path);
      const oid = q.office_id || officeIds[0];
      const need = path === '/api/schedule' ? ['view_calls', 'manage_appointments']
        : (req.method === 'GET' && path.startsWith('/api/verifications')) ? ['view_calls', 'view_billing']
          : null;
      if (need && oid && officeIds.includes(oid) && !need.some((p) => can(user, oid, p))) return json(403, DENIED);
    }

    const settingsPath = /^\/api\/offices\/([^/]+)\/settings$/.exec(path);
    if (settingsPath) {
      const officeId = settingsPath[1];
      if (!UUID.test(officeId)) return json(404, { error: 'not_found' });
      if (!(await editableOffices(user)).some((o) => o.id === officeId)) return json(403, { error: 'forbidden' });
      if (req.method === 'GET') {
        const office = await officeStore.getById(officeId);
        if (!office) return json(404, { error: 'not_found' });
        await audit(user, 'view_office_settings', 'office', officeId, req, officeId);
        return json(200, settingsView(office));
      }
      if (req.method === 'PUT') {
        let body;
        try { body = JSON.parse(req.rawBody || '{}'); } catch { return json(400, { error: 'bad_json' }); }
        const v = validateSettings(body);
        if (!v.ok) return json(400, { error: 'invalid', errors: v.errors });
        if (v.value.dental.outreach) {
          // Outreach channel switches: Svaraa admins only. Everyone else keeps what's stored.
          const cur = await officeStore.getById(officeId);
          if (!user.isAdmin || !v.value.dental.outreach.channels) v.value.dental.outreach.channels = outreachChannels(cur);
        }
        // Texting switches: Svaraa admins only (sending also needs SMS_SENDING=1). Others can't change them.
        if (v.value.dental.texting && !user.isAdmin) delete v.value.dental.texting;
        if (v.value.dental.texting) { // keep any switch this save didn't send (the classic page has no auto-reply box)
          const cur = (await officeStore.getById(officeId))?.dental?.texting || {};
          v.value.dental.texting = { ...cur, ...v.value.dental.texting };
        }
        if (v.value.dental.on_call) { // the classic page sends only the switch and the number
          const { mode, callback_minutes } = (await officeStore.getById(officeId))?.dental?.on_call || {};
          v.value.dental.on_call = { ...(mode ? { mode } : {}), ...(callback_minutes ? { callback_minutes } : {}), ...v.value.dental.on_call };
        }
        // Pausing Ava: Svaraa admins set it up, and only for a line that really is this office's. Not while she is paused.
        if (v.value.dental.pause && !user.isAdmin) delete v.value.dental.pause;
        if (v.value.dental.pause) {
          const p = v.value.dental.pause;
          const cur = (await officeStore.getById(officeId))?.dental?.pause || {};
          const changed = p.enabled !== (cur.enabled === true) || (p.ai_number || '') !== (cur.ai_number || '');
          const cp = changed ? await deps.opsStore?.getPause(officeId) : null;
          if (cp?.paused || cp?.unsure) return json(400, { error: 'invalid', errors: ['Turn the AI back on before changing its pause settings'] });
          if (changed && p.ai_number && (await officeStore.getByNumber(p.ai_number))?.id !== officeId) return json(400, { error: 'invalid', errors: ['The AI line is not a number that belongs to this office'] });
        }
        if (v.value.dental.staff_transfer && !v.value.dental.staff_transfer.number && (await officeStore.getById(officeId))?.dental?.office_transfer_number) {
          return json(400, { error: 'invalid', errors: ['The front desk number can\'t be empty. Enter the number callers should reach.'] }); // calls would keep using the number set up at the start
        }
        const office = await officeStore.updateSettings(officeId, v.value);
        if (!office) return json(404, { error: 'not_found' });
        await audit(user, 'update_office_settings', 'office', officeId, req, officeId);
        return json(200, settingsView(office));
      }
      return json(405, { error: 'method_not_allowed' });
    }

    // Pause Ava. Anyone in the office can see it; the front desk can take calls back; only "Change the AI agent" may send them to another number.
    const pausePath = /^\/api\/offices\/([^/]+)\/ai-pause$/.exec(path);
    if (pausePath) {
      const officeId = pausePath[1];
      if (!UUID.test(officeId) || !officeIds.includes(officeId)) return json(403, { error: 'forbidden' });
      const office = await officeStore.getById(officeId);
      if (!office) return json(404, { error: 'not_found' });
      const may = can(user, officeId, 'manage_appointments') || can(user, officeId, 'change_ai');
      const view = async () => ({ ...pauseView(office, await deps.opsStore?.getPause(officeId), deps), timers: await timersRunning(deps), can_change: may, can_change_number: can(user, officeId, 'change_ai') });
      if (req.method === 'GET') return json(200, await view());
      if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' });
      if (!may) return json(403, DENIED);
      let body;
      try { body = JSON.parse(req.rawBody || '{}'); } catch { return json(400, { error: 'bad_json' }); }
      if (typeof body.paused !== 'boolean') return json(400, { error: 'bad_paused' });
      const other = body.number && toE164(body.number) !== defaultNumber(office);
      if (body.paused && other && !can(user, officeId, 'change_ai')) return json(403, DENIED);
      const now = deps.now ? deps.now() : new Date();
      const out = body.paused
        ? await pause({ office, duration: body.duration, number: body.number, by: user.email, deps, now })
        : await resume({ office, by: user.email, deps, now });
      await audit(user, `${body.paused ? 'pause_ai' : 'resume_ai'}${out.error ? '_failed' : ''}`, 'office', officeId, req, officeId);
      if (out.error) return json(out.status, { error: out.error, ...(await view()) });
      return json(200, await view());
    }

    // How long recordings and transcripts are kept. Deleting is permanent, so it needs "Manage users and security".
    const keepPath = /^\/api\/offices\/([^/]+)\/retention$/.exec(path);
    if (keepPath) {
      const officeId = keepPath[1];
      if (!UUID.test(officeId)) return json(404, { error: 'not_found' });
      // How long recordings are kept deletes them for good, so it stays with the owner even where others manage people.
      const owns = normRole(user.memberships.find((x) => x.office_id === officeId)?.role) === 'practice_owner';
      if (!(await canManageUsers(user)(officeId)) || !(user.isAdmin || owns)) return json(403, { error: 'forbidden' });
      if (!deps.opsStore) return json(501, { error: 'not_supported' });
      if (req.method === 'GET') return json(200, await retentionView(officeId, deps));
      if (req.method !== 'PUT') return json(405, { error: 'method_not_allowed' });
      let body;
      try { body = JSON.parse(req.rawBody || '{}'); } catch { return json(400, { error: 'bad_json' }); }
      if (!('days' in body) || !validDays(body.days)) return json(400, { error: 'bad_days' });
      if (body.days !== null && !(await retentionView(officeId, deps)).ready) return json(409, { error: 'not_ready' });
      await setRetention({ officeId, days: body.days, by: user.email, deps, now: deps.now ? deps.now() : new Date() });
      await audit(user, body.days === null ? 'retention_keep' : `retention_days:${body.days}`, 'office', officeId, req, officeId);
      return json(200, await retentionView(officeId, deps));
    }

    if (path.startsWith('/api/lab/')) return lab.office(req, path, user, { json, audit, parseQuery, can });

    if (path === '/api/outreach' || path.startsWith('/api/campaigns')) {
      const res = await outreach(req, path, user, { json, audit, parseQuery });
      if (res) return res;
    }

    if (path.startsWith('/api/admin/')) {
      if (!user.isAdmin) return json(403, { error: 'forbidden' });
      if (req.method === 'GET' && path === '/api/admin/usage') {
        const days = Math.min(Math.max(Number(parseQuery(req.path).days) || 30, 1), 90);
        const out = await adminUsage(days);
        await audit(user, 'admin_usage', 'all_offices', `days=${days}`, req);
        return json(200, out);
      }
      return json(404, { error: 'not_found' });
    }

    if (path.startsWith('/api/verifications')) {
      const ver = deps.verifications;
      if (!ver) return json(404, { error: 'not_found' });
      const DATE = /^\d{4}-\d{2}-\d{2}$/;

      if (req.method === 'POST' && path === '/api/verifications/run') {
        let body;
        try { body = JSON.parse(req.rawBody || '{}'); } catch { return json(400, { error: 'bad_json' }); }
        const officeId = body.office_id;
        const owner = can(user, officeId, 'change_ai');
        if (!UUID.test(officeId || '') || !(owner || user.isAdmin)) return json(403, { error: 'forbidden' });
        if (!deps.stedi || !deps.nex) return json(503, { error: 'verification_not_configured' });
        const summary = await runVerification({ deps, now: deps.now ? deps.now() : new Date(), officeId });
        await audit(user, 'run_verification', 'office', officeId, req, officeId);
        return json(200, { summary });
      }

      if (req.method === 'POST' && path === '/api/verifications/sandbox') {
        let body;
        try { body = JSON.parse(req.rawBody || '{}'); } catch { return json(400, { error: 'bad_json' }); }
        const officeId = body.office_id;
        if (!user.isAdmin || !UUID.test(officeId || '') || !officeIds.includes(officeId)) return json(403, { error: 'forbidden' });
        const office = await officeStore.getById(officeId);
        if (!office?.test_office) return json(403, { error: 'not_a_test_office' });
        if (!sandboxReady()) return json(403, { error: 'stedi_key_not_test' });
        const summary = await runSandbox({ office, stedi: deps.stedi, verifications: ver, now: deps.now ? deps.now() : new Date() });
        await audit(user, 'run_verification_sandbox', 'office', officeId, req, officeId);
        return json(200, { summary });
      }

      if (req.method === 'POST' && path === '/api/verifications/try') {
        let body;
        try { body = JSON.parse(req.rawBody || '{}'); } catch { return json(400, { error: 'bad_json' }); }
        const officeId = body.office_id;
        const member = user.memberships.find((m) => m.office_id === officeId);
        if (!UUID.test(officeId || '') || !member || !(user.isAdmin || can(user, officeId, 'change_ai'))) return json(403, { error: 'forbidden' });
        const office = await officeStore.getById(officeId);
        if (!office?.test_office) return json(403, { error: 'not_a_test_office' });
        if (!sandboxReady()) return json(403, { error: 'stedi_key_not_test' });
        const v = validateTry(body);
        if (!v.ok) return json(400, { error: 'invalid', errors: v.errors });
        let out;
        try {
          out = await runOne({ office, stedi: deps.stedi, verifications: ver, input: v.value, now: deps.now ? deps.now() : new Date() });
        } catch (e) {
          // PHI-free: payer label, error code and HTTP status only.
          console.warn(JSON.stringify({ msg: 'manual check failed', office_id: officeId, payer: v.value.payer.label, error_code: e.code || e.name || 'error', status: e.status || null }));
          await audit(user, 'run_verification_try_failed', 'office', officeId, req, officeId);
          return json(502, { error: 'stedi_error', code: e.code || 'error' });
        }
        console.log(JSON.stringify({ msg: 'manual check', office_id: officeId, payer: v.value.payer.label, status: out.status, aaa: out.errors }));
        await audit(user, 'run_verification_try', 'verification', `${officeId}/${out.sheet_id}`, req, officeId);
        return json(200, out);
      }

      if (req.method === 'GET' && path === '/api/verifications') {
        const q = parseQuery(req.path);
        const officeId = q.office_id || officeIds[0];
        if (!officeId || !officeIds.includes(officeId)) return json(403, { error: 'forbidden' });
        const office = await officeStore.getById(officeId);
        const today = localDate(deps.now ? deps.now() : new Date(), office?.timezone || 'America/New_York');
        const from = DATE.test(q.from || '') ? q.from : today;
        const to = DATE.test(q.to || '') ? q.to : addDays(from, 7);
        const sheets = await ver.list(officeId, { from, to });
        await audit(user, 'list_verifications', 'office', officeId, req, officeId);
        return json(200, {
          from, to, enabled: !!office?.dental?.verification?.enabled,
          sheets: sheets.map((x) => ({
            id: x.id, visit_date: x.visit_date, visit_start: x.visit_start, appointment_type: x.appointment_type,
            patient_name: x.patient?.name || null, payer_name: x.payer?.name || null, status: x.status, reasons: x.reasons || [],
            needs_call: !!x.needs_call, review_status: x.review?.status || null, checked_at: x.checked_at, reused: !!x.reused_from
          }))
        });
      }

      const oneV = /^\/api\/verifications\/([^/]+)\/([^/]+?)(\/review)?$/.exec(path);
      if (oneV) {
        const [, officeId, rawId, isReview] = oneV;
        let sheetId;
        try { sheetId = decodeURIComponent(rawId); } catch { return json(404, { error: 'not_found' }); }
        if (!UUID.test(officeId) || !officeIds.includes(officeId) || !/^\d{4}-\d{2}-\d{2}#[\w-]{1,64}$/.test(sheetId)) return json(404, { error: 'not_found' });
        if (req.method === 'GET' && !isReview) {
          const sheet = await ver.get(officeId, sheetId);
          if (!sheet) return json(404, { error: 'not_found' });
          await audit(user, 'view_verification', 'verification', `${officeId}/${sheetId}`, req, officeId);
          return json(200, { sheet });
        }
        if (req.method === 'POST' && isReview) {
          let body;
          try { body = JSON.parse(req.rawBody || '{}'); } catch { return json(400, { error: 'bad_json' }); }
          if (!['manage_appointments', 'view_billing'].some((p) => can(user, officeId, p))) return json(403, DENIED);
          if (!REVIEW_STATUS.includes(body.status)) return json(400, { error: 'bad_status' });
          if (body.note != null && (typeof body.note !== 'string' || body.note.length > 1000)) return json(400, { error: 'bad_note' });
          const sheet = await ver.review(officeId, sheetId, { status: body.status, note: body.note || null, by: user.email });
          if (!sheet) return json(404, { error: 'not_found' });
          await audit(user, `verification_${body.status}`, 'verification', `${officeId}/${sheetId}`, req, officeId);
          return json(200, { review: sheet.review });
        }
      }
      return json(404, { error: 'not_found' });
    }

    // Revenue tiles: what calls turned into, with estimated value (PHI-free; see revenue.js).
    if (req.method === 'GET' && path === '/api/revenue') {
      const q = parseQuery(req.path);
      if (q.office_id && !officeIds.includes(q.office_id)) return json(403, { error: 'forbidden' });
      if (q.office_id && !can(user, q.office_id, 'view_insights')) return json(403, DENIED);
      const ids = (q.office_id ? [q.office_id] : officeIds).filter((id) => can(user, id, 'view_insights'));
      if (!ids.length) return json(403, DENIED);
      const days = Math.min(Math.max(Number(q.days) || 30, 1), 365);
      const now = deps.now ? deps.now() : new Date();
      const since = new Date(now.getTime() - days * 86400000).toISOString();
      const calls = [];
      let before;
      for (let page = 0; page < 10; page++) { // up to 5,000 calls; plenty for a month at a small office
        const got = await phi.listCalls(ids, { limit: 500, before });
        calls.push(...got.filter((c) => (c.started_at || '') >= since));
        if (got.length < 500 || (got.at(-1)?.started_at || '') < since) break;
        before = got.at(-1).started_at;
      }
      const offices = {};
      for (const id of ids) { const o = await deps.officeStore.getById(id); if (o) offices[id] = o; }
      const out = computeRevenue(calls, offices, { now, days });
      const values = ids.length === 1 && offices[ids[0]] ? visitValues(offices[ids[0]]) : null;
      return json(200, { ...out, values, estimate: true });
    }

    // Command Center + Reports numbers for one office and range, with the period before (PHI-free; see overview.js).
    if (req.method === 'GET' && path === '/api/overview') {
      const q = parseQuery(req.path);
      const officeId = q.office_id || officeIds[0];
      if (!officeId || !officeIds.includes(officeId)) return json(403, { error: 'forbidden' });
      if (!can(user, officeId, 'view_insights')) return json(403, DENIED); // Reports and Command Center numbers
      const range = RANGES.includes(q.range) ? q.range : '7d';
      const office = await deps.officeStore.getById(officeId);
      if (!office) return json(404, { error: 'not_found' });
      const now = deps.now ? deps.now() : new Date();
      const since = new Date(windows(range, now, office.timezone || 'America/New_York').prevStart).toISOString();
      const calls = [];
      let before;
      for (let page = 0; page < 10; page++) {
        const got = await phi.listCalls([officeId], { limit: 500, before });
        calls.push(...got.filter((c) => (c.started_at || '') >= since));
        if (got.length < 500 || (got.at(-1)?.started_at || '') < since) break;
        before = got.at(-1).started_at;
      }
      return json(200, computeOverview(calls, office, { now, range }));
    }

    // The office's schedule, read live from the practice system through NexHealth (calendar view).
    // Not linked yet => { connected: false } and the page shows a clearly marked sample schedule.
    if (req.method === 'GET' && path === '/api/schedule') {
      const q = parseQuery(req.path);
      const officeId = q.office_id || officeIds[0];
      if (!officeId || !officeIds.includes(officeId)) return json(403, { error: 'forbidden' });
      const office = await deps.officeStore.getById(officeId);
      if (!office) return json(404, { error: 'not_found' });
      const loc = office.dental?.nexhealth || {};
      const tz = office.timezone || 'America/New_York';
      if (!deps.nex || !loc.location_id) return json(200, { connected: false, timezone: tz, appointments: [] });
      const now = deps.now ? deps.now() : new Date();
      const day = /^\d{4}-\d{2}-\d{2}$/.test(q.from || '') ? q.from : localDate(now, tz);
      const days = Math.min(Math.max(Number(q.days) || 1, 1), 42); // up to 6 weeks for the month view
      const start = zonedTimeToUtc(day, '00:00', tz);
      const end = new Date(start.getTime() + days * 86400000);
      let rows;
      try { rows = await deps.nex.listAppointmentsBetween(loc, { start: start.toISOString(), end: end.toISOString() }); }
      catch { return json(502, { error: 'practice_system_unavailable', connected: true }); }
      const { appointments, names_pending } = await buildSchedule({ rows, nex: deps.nex, phi, loc, office, now: now.getTime() });
      await audit(user, 'view_schedule', 'office', officeId, req, officeId);
      const source = env.DENTAL_MOCKS === '1' ? 'mock' : loc.sandbox ? 'sandbox' : 'live';
      return json(200, { connected: true, source, timezone: tz, from: day, days, appointments, names_pending });
    }

    if (req.method === 'GET' && path === '/api/texts/summary') {
      const q = parseQuery(req.path);
      const officeId = q.office_id || officeIds[0];
      if (!officeId || !officeIds.includes(officeId)) return json(403, { error: 'forbidden' });
      const office = await officeStore.getById(officeId);
      const tz = office?.timezone || 'America/New_York';
      const now = deps.now ? deps.now() : new Date();
      const since = zonedTimeToUtc(localDate(now, tz), '00:00', tz).toISOString();
      const today = await textCounts(phi, officeId, since);
      await audit(user, 'text_counts', 'office', officeId, req, officeId);
      return json(200, { today, auto_reply: texting(office).auto_reply, sending: env.SMS_SENDING === '1' && !!deps.sms });
    }

    if (req.method === 'GET' && path === '/api/calls') {
      const q = parseQuery(req.path);
      if (q.office_id && !officeIds.includes(q.office_id)) return json(403, { error: 'forbidden' });
      if (q.status && !LIST_STATUS.includes(q.status)) return json(400, { error: 'bad_status' });
      const before = q.before && !Number.isNaN(Date.parse(q.before)) ? new Date(q.before).toISOString() : undefined;
      const ids = (q.office_id ? [q.office_id] : officeIds).filter((o) => can(user, o, 'view_calls') || can(user, o, 'view_billing'));
      if (!ids.length) return json(403, DENIED);
      const calls = (await phi.listCalls(ids, { status: q.status, before, limit: Math.min(Number(q.limit) || 50, 200) })).filter((c) => canSeeCall(user, c));
      // Bulk export is logged as its own action so the access log shows who took PHI off-platform.
      await audit(user, q.purpose === 'export' ? 'export_calls' : 'list_calls', 'office', q.office_id || officeIds.join(','), req, q.office_id);
      const at = (deps.now ? deps.now() : new Date()).getTime();
      return json(200, { calls: calls.map((c) => ({ ...c, booking_stuck: isStuck(c, at) })) });
    }

    const one = /^\/api\/calls\/([^/]+)(\/follow-up|\/notes|\/recording|\/assign|\/callback|\/text|\/ai)?$/.exec(path);
    if (one) {
      const [, id, sub] = one;
      const followUp = sub === '/follow-up';
      if (!UUID.test(id)) return json(404, { error: 'not_found' });
      const call = await phi.getCallById(id);
      if (!call || !officeIds.includes(call.office_id)) return json(404, { error: 'not_found' }); // don't reveal other offices' ids
      if (!canSeeCall(user, call)) return json(403, DENIED);
      // Follow-ups, assigning, call-back tries and texting the patient: "Book and change appointments".
      if (req.method === 'POST' && ['/follow-up', '/assign', '/callback', '/text', '/ai'].includes(sub) && !can(user, call.office_id, 'manage_appointments')) return json(403, DENIED);
      if (sub === '/recording' && !can(user, call.office_id, 'play_recordings')) return json(403, DENIED);

      if (req.method === 'GET' && !sub) {
        const detail = await phi.callDetail(call.retell_call_id);
        await audit(user, 'view_call', 'call', id, req, call.office_id);
        const { recording_s3_key: rec, purge_after: _p, metrics_counted: _m, alert_sent_at: _a, notes, history, ...rest } = call;
        const office = await officeStore.getById(call.office_id);
        const state = office ? await textingState({ office, call, deps, now: deps.now ? deps.now() : new Date() }) : { can_send: false, reason: 'sending_off' };
        return json(200, {
          call: { ...rest, booking_stuck: isStuck(call, (deps.now ? deps.now() : new Date()).getTime()), has_recording: !!rec, office_emailed: !!_a }, // _a: the office's "new call" email was sent
          texting: { ...state, max: MAX_TEXT, window: WINDOW, auto_reply: !!office && texting(office).auto_reply, ai_paused: !!call.ai_paused,
            auto_replies: Number(call.auto_reply_count) || 0 },
          notes: notes || [],
          history: history || [],
          requests: detail.requests.map((b) => ({
            id: b.id, status: b.status, appointment_kind: b.appointment_kind, patient_name: b.patient_name,
            callback_number: b.callback_number, is_new_patient: b.is_new_patient, insurance_carrier: b.insurance_carrier,
            reason: b.reason, preferred_times: typeof b.preferred_times === 'string' ? JSON.parse(b.preferred_times) : b.preferred_times,
            start_time: b.start_time, created_at: b.created_at
          })),
          messages: detail.messages.map(messageView).sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')))
        });
      }

      if (req.method === 'POST' && followUp) {
        let body;
        try { body = JSON.parse(req.rawBody || '{}'); } catch { return json(400, { error: 'bad_json' }); }
        if (!SET_STATUS.includes(body.status)) return json(400, { error: 'bad_status' });
        const updated = await phi.setFollowUp(id, body.status, user.staffId, user.email);
        await audit(user, `follow_up_${body.status}`, 'call', id, req, call.office_id);
        return json(200, { id, follow_up_status: updated.follow_up_status, follow_up_at: updated.follow_up_at });
      }

      if (req.method === 'POST' && (sub === '/assign' || sub === '/callback')) {
        let body;
        try { body = JSON.parse(req.rawBody || '{}'); } catch { return json(400, { error: 'bad_json' }); }
        try {
          if (sub === '/assign') {
            // 'me', nobody (null), or a teammate's email (an active member of this office who can see calls).
            let to = null;
            if (body.to === 'me') to = user.email || user.staffId;
            else if (typeof body.to === 'string') {
              const mate = phi.listStaff ? (await phi.listStaff(call.office_id)).find((s) => s.active !== false && (s.email || '').toLowerCase() === body.to.toLowerCase()) : null;
              if (!mate) return json(400, { error: 'bad_assignee' });
              to = mate.email;
            } else if (body.to !== null) return json(400, { error: 'bad_assignee' });
            const c = await phi.assignCall(id, { to, by: user.email });
            if (!c) return json(404, { error: 'not_found' });
            await audit(user, to ? 'assign_call' : 'unassign_call', 'call', id, req, call.office_id);
            return json(200, { id, assigned_to: c.assigned_to ?? null, assigned_at: c.assigned_at ?? null });
          }
          if (!CALLBACK_RESULTS.includes(body.result)) return json(400, { error: 'bad_result' });
          const c = await phi.logCallback(id, { result: body.result, by: user.email });
          if (!c) return json(404, { error: 'not_found' });
          await audit(user, `callback_${body.result}`, 'call', id, req, call.office_id);
          return json(200, { id, callback_count: c.callback_count, last_callback_at: c.last_callback_at, last_callback_result: c.last_callback_result });
        } catch (e) {
          if (e.code === 'unsupported') return json(501, { error: 'not_supported' });
          throw e;
        }
      }

      // Communication Hub "Take over from AI" / "Hand back": pauses (or resumes) automated text replies in this thread.
      if (req.method === 'POST' && sub === '/ai') {
        let body;
        try { body = JSON.parse(req.rawBody || '{}'); } catch { return json(400, { error: 'bad_json' }); }
        if (typeof body.paused !== 'boolean') return json(400, { error: 'bad_paused' });
        const at = new Date().toISOString();
        await phi.upsertCall(call.retell_call_id, { ai_paused: body.paused,
          history: [...(call.history || []), { at, by: user.email, action: body.paused ? 'ai:taken_over' : 'ai:handed_back' }].slice(-200) });
        await audit(user, body.paused ? 'ai_take_over' : 'ai_hand_back', 'call', id, req, call.office_id);
        return json(200, { id, ai_paused: body.paused });
      }

      if (req.method === 'POST' && sub === '/text') {
        let body;
        try { body = JSON.parse(req.rawBody || '{}'); } catch { return json(400, { error: 'bad_json' }); }
        const office = await officeStore.getById(call.office_id);
        if (!office) return json(404, { error: 'not_found' });
        const out = await sendStaffText({ office, call, text: body.text, user, deps, now: deps.now ? deps.now() : new Date() });
        if (out.error) {
          if (out.error !== 'bad_text') await audit(user, `send_text_refused_${out.error}`, 'call', id, req, call.office_id);
          return json(out.status, { error: out.error });
        }
        await audit(user, out.message.send_status === 'sent' ? 'send_text' : 'send_text_failed', 'call', id, req, call.office_id);
        return json(200, { message: out.message });
      }

      if (req.method === 'POST' && sub === '/notes') {
        let body;
        try { body = JSON.parse(req.rawBody || '{}'); } catch { return json(400, { error: 'bad_json' }); }
        const text = typeof body.text === 'string' ? body.text.trim() : '';
        if (!text || text.length > NOTE_MAX) return json(400, { error: 'bad_text' });
        const note = await phi.addNote(id, { by: user.email, text });
        if (!note) return json(404, { error: 'not_found' });
        await audit(user, 'add_note', 'call', id, req, call.office_id);
        return json(200, { note });
      }

      if (req.method === 'GET' && sub === '/recording') {
        if (!env.RECORDINGS_BUCKET || !call.recording_s3_key) return json(404, { error: 'no recording' });
        if (!env.AWS_ACCESS_KEY_ID || !env.AWS_SECRET_ACCESS_KEY) return json(503, { error: 'recording_unavailable' });
        const url = presignS3Get({
          bucket: env.RECORDINGS_BUCKET, key: call.recording_s3_key, region: env.AWS_REGION || 'us-east-1',
          accessKeyId: env.AWS_ACCESS_KEY_ID, secretAccessKey: env.AWS_SECRET_ACCESS_KEY, sessionToken: env.AWS_SESSION_TOKEN,
          expiresIn: RECORDING_URL_SECONDS, now: deps.now ? deps.now() : new Date()
        });
        await audit(user, 'play_recording', 'call', id, req, call.office_id);
        return json(200, { url });
      }
    }
    return json(404, { error: 'not_found' });
  };
}

module.exports = { createDashboard };
