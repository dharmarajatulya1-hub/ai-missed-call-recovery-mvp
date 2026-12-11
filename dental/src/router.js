/**
 * Framework-free router shared by the local server (server.js), AWS Lambda
 * (lambda.js) and Cloud Run. Input: { method, path, headers, rawBody }.
 * Output: { status, headers, body }.
 *
 * Routes
 *   POST /retell/inbound        call_inbound -> dynamic variables (Retell inbound webhook URL)
 *   POST /retell/events         call_started | call_ended | call_analyzed (agent webhook URL)
 *   POST /retell/tools/:name    custom functions
 *   POST /nexhealth/webhook     appointment_insertion.complete | .failed | .timed_out | .incomplete (signed)
 *   POST /twilio/sms            incoming texts: STOP / START / HELP and replies for the team (Twilio-signed; src/sms/inbound.js)
 *   GET  /healthz
 *   GET  /app, /app/*, /api/*   calls dashboard (src/dashboard/api.js, Cognito sign-in)
 */
const { verifyRetellSignature } = require('./retell/verify');
const { handleInbound } = require('./retell/inbound');
const { handleCallEvent } = require('./retell/events');
const { runTool } = require('./tools');
const log = require('./lib/log');
const crypto = require('node:crypto');
const { createDashboard } = require('./dashboard/api');
const { handleIncomingSms, verifyTwilioSignature, parseForm } = require('./sms/inbound');
const { publicHost } = require('./lib/public-host');

const json = (status, obj) => ({ status, headers: { 'content-type': 'application/json' }, body: obj === undefined ? '' : JSON.stringify(obj) });

function header(headers, name) {
  const k = Object.keys(headers || {}).find((h) => h.toLowerCase() === name);
  return k ? headers[k] : undefined;
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a || '')); const y = Buffer.from(String(b || ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function createRouter(deps) {
  const { env } = deps;
  const now = deps.now || (() => new Date());
  const dashboard = createDashboard(deps);

  function retellAuthorized(req) {
    if (env.DENTAL_SKIP_SIGNATURE === '1' && env.NODE_ENV !== 'production') return true;
    return verifyRetellSignature(req.rawBody, env.RETELL_API_KEY, header(req.headers, 'x-retell-signature'));
  }

  return async function route(req) {
    const started = Date.now();
    const path = req.path.split('?')[0];
    try {
      if (req.method === 'GET' && path === '/healthz') return json(200, { ok: true });
      // Browsers ask for /favicon.ico on every page; there is no icon yet, so answer "nothing here" instead of 405.
      if ((req.method === 'GET' || req.method === 'HEAD') && path === '/favicon.ico') return { status: 204, headers: { 'cache-control': 'public, max-age=86400' }, body: '' };
      if (path === '/app' || path.startsWith('/app/') || path.startsWith('/api/')) {
        const res = await dashboard(req);
        if (res) return res;
      }
      if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' });

      if (path.startsWith('/retell/')) {
        if (!retellAuthorized(req)) { log.warn('bad retell signature', { route: path }); return json(401, { error: 'unauthorized' }); }
        const payload = JSON.parse(req.rawBody || '{}');

        if (path === '/retell/inbound') {
          const res = await handleInbound(payload, deps);
          log.info('inbound', { route: path, ms: Date.now() - started });
          return json(200, res);
        }
        if (path === '/retell/events') {
          await handleCallEvent(payload, deps);
          log.info('call event', { event: payload.event, call_id: payload.call?.call_id, ms: Date.now() - started });
          return json(204);
        }
        const m = /^\/retell\/tools\/([a-z_]+)$/.exec(path);
        if (m) {
          const call = payload.call || {};
          const callId = call.call_id;
          const officeId = call.metadata?.office_id;
          const office = officeId ? await deps.officeStore.getById(officeId) : null;
          if (!office || !callId) return json(200, { ok: false, say: 'Apologize and take a message.' });
          if (!(await deps.phi.getCall(callId))) {
            const out = call.direction === 'outbound';
            await deps.phi.upsertCall(callId, { office_id: office.id, direction: call.direction || 'inbound',
              from_number: out ? call.to_number : call.from_number, to_number: out ? call.from_number : call.to_number });
          }
          const result = await runTool(payload.name || m[1], payload.args || {}, { ...deps, office, callId, call, now });
          log.info('tool', { tool: m[1], call_id: callId, outcome: result.status || result.match || result.action || (result.ok ? 'ok' : 'fail'), ms: Date.now() - started });
          return json(200, result);
        }
        return json(404, { error: 'not_found' });
      }

      if (path === '/twilio/sms') {
        // Twilio signs the exact URL it was given plus the form fields. TWILIO_SMS_WEBHOOK_URL pins that URL;
        // otherwise it is this request's public https URL (app.svaraa.co behind CloudFront, else its own host).
        const params = parseForm(req.rawBody);
        const url = env.TWILIO_SMS_WEBHOOK_URL || `https://${publicHost(req.headers, env)}${req.path}`;
        if (!verifyTwilioSignature(url, params, env.TWILIO_AUTH_TOKEN, header(req.headers, 'x-twilio-signature'))) {
          log.warn('bad twilio signature', { route: path });
          return json(401, { error: 'unauthorized' });
        }
        const res = await handleIncomingSms({ params, deps, now: now() });
        log.info('sms in', { action: res.action, reason: res.reason, auto: res.auto, auto_kind: res.auto_kind, ms: Date.now() - started }); // never the body or number
        // Empty TwiML: we never auto-reply (Twilio's own STOP/START/HELP handling answers keywords).
        return { status: 200, headers: { 'content-type': 'text/xml' }, body: '<?xml version="1.0" encoding="UTF-8"?><Response></Response>' };
      }

      if (path === '/nexhealth/webhook') {
        // NexHealth signs each delivery: header `signature` = hex HMAC-SHA256(secret_key,
        // `${timestamp}.${base64(body)}`), secret_key from POST /webhook_endpoints.
        if (!nexHealthAuthorized(req, env)) return json(401, { error: 'unauthorized' });
        const evt = JSON.parse(req.rawBody || '{}');
        await handleNexHealthEvent(evt, deps);
        return json(200, { received: true });
      }
      return json(404, { error: 'not_found' });
    } catch (e) {
      log.error('route failed', { route: path, error_code: e.code || e.name });
      // Retell retries on non-2xx; for events, a 500 is fine (idempotent). Tools get a safe message.
      if (path.startsWith('/retell/tools/')) return json(200, { ok: false, say: 'Apologize and take a message.' });
      return json(500, { error: 'internal' });
    }
  };
}

function nexHealthSignature(rawBody, timestamp, secret) {
  return crypto.createHmac('sha256', secret).update(`${timestamp}.${Buffer.from(rawBody, 'utf8').toString('base64')}`).digest('hex');
}

function nexHealthAuthorized(req, env) {
  const raw = req.rawBody || '';
  const secret = env.NEXHEALTH_WEBHOOK_SECRET;
  const sig = header(req.headers, 'signature'); const ts = header(req.headers, 'timestamp');
  if (secret && sig && ts) {
    if (safeEqual(sig, nexHealthSignature(raw, ts, secret))) return true;
    // Their docs sample signs compact re-serialized JSON; accept that form too.
    try { if (safeEqual(sig, nexHealthSignature(JSON.stringify(JSON.parse(raw)), ts, secret))) return true; } catch { /* not JSON */ }
    return false;
  }
  // Legacy shared token (mock/dev only; NexHealth can't send custom headers).
  return !!env.NEXHEALTH_WEBHOOK_TOKEN && safeEqual(header(req.headers, 'x-svaraa-token'), env.NEXHEALTH_WEBHOOK_TOKEN);
}

// Payload: { resource_type, event_name: 'appointment_insertion.complete' | .failed | .timed_out | .incomplete, data: { appointment: {...} } }
async function handleNexHealthEvent(evt, { phi }) {
  const name = evt?.event_name || evt?.event || '';
  const apptId = evt?.data?.appointment?.id ?? evt?.data?.appointment_id ?? evt?.data?.appt?.id;
  if (!apptId) return;
  if (name.startsWith('appointment_updated')) return handleChangeResult(name, apptId, phi);
  if (!name.startsWith('appointment_insertion')) return;
  if (name === 'appointment_insertion.complete') await phi.updateBookingByAppointment(apptId, { status: 'confirmed' });
  else {
    const reason = name.endsWith('.timed_out') ? 'pms_write_timed_out' : name.endsWith('.incomplete') ? 'pms_write_incomplete' : 'pms_write_failed';
    await phi.updateBookingByAppointment(apptId, { status: 'failed', failure_reason: reason });
  }
}

// A cancel or move the AI sent (change_appointment, keyed `change:<id>`). Only failures need anyone:
// the caller was told it was sent, so the desk must call them.
async function handleChangeResult(name, apptId, phi) {
  const change = await phi.getBookingByAppointment(`change:${apptId}`);
  if (!change) return; // a change made by the office itself
  if (name === 'appointment_updated') { await phi.updateBookingByAppointment(`change:${apptId}`, { status: 'confirmed' }); return; }
  await phi.updateBookingByAppointment(`change:${apptId}`, { status: 'failed', failure_reason: 'pms_change_failed' });
  await phi.addMessage({ office_id: change.office_id, retell_call_id: change.retell_call_id, reason: 'callback', urgency: 'high',
    note: `The ${change.appointment_kind === 'cancel' ? 'cancellation' : 'reschedule'} did not reach the schedule. Please update it and call the patient.` });
  if (change.retell_call_id) await phi.upsertCall(change.retell_call_id, { follow_up_status: 'open' });
}

module.exports = { createRouter, handleNexHealthEvent, nexHealthSignature };
