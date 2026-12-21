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
 *   POST /twilio/voice[/after]  calls to an office's AI line while Ava is paused (Twilio-signed; src/voice/calls.js)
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
const { report } = require('./notify/ops');
const { settleConfirmed, settleFailed, settleConflict, settleChangeConfirmed } = require('./booking/settle');
const { isSandbox } = require('./lib/sandbox');
const { handleVoice, handleAfter } = require('./voice/calls');
const { voiceUrl } = require('./voice/pause');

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

  // Only requests that carry a signature: a bare probe from the internet is not worth an email.
  const rejected = (who, signature) => (signature ? report(deps, 'webhook_rejected', { code: `${who}_signature` }) : null);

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
        if (!retellAuthorized(req)) { log.warn('bad retell signature', { route: path }); await rejected('retell', header(req.headers, 'x-retell-signature')); return json(401, { error: 'unauthorized' }); }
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
          await rejected('twilio_sms', header(req.headers, 'x-twilio-signature'));
          return json(401, { error: 'unauthorized' });
        }
        const res = await handleIncomingSms({ params, deps, now: now() });
        log.info('sms in', { action: res.action, reason: res.reason, auto: res.auto, auto_kind: res.auto_kind, ms: Date.now() - started }); // never the body or number
        // Empty TwiML: we never auto-reply (Twilio's own STOP/START/HELP handling answers keywords).
        return { status: 200, headers: { 'content-type': 'text/xml' }, body: '<?xml version="1.0" encoding="UTF-8"?><Response></Response>' };
      }

      if (path === '/twilio/voice' || path === '/twilio/voice/after') {
        const params = parseForm(req.rawBody);
        const pinned = voiceUrl(env); // the URL we gave Twilio, which is also the one it signs
        const origin = pinned ? new URL(pinned).origin : `https://${publicHost(req.headers, env)}`;
        if (!verifyTwilioSignature(`${origin}${req.path}`, params, env.TWILIO_AUTH_TOKEN, header(req.headers, 'x-twilio-signature'))) {
          log.warn('bad twilio signature', { route: path });
          await rejected('twilio_voice', header(req.headers, 'x-twilio-signature'));
          return json(401, { error: 'unauthorized' });
        }
        return path === '/twilio/voice' ? await handleVoice({ params, deps, now: now(), origin }) : await handleAfter({ params, deps, now: now() });
      }

      if (path === '/nexhealth/webhook') {
        // NexHealth signs each delivery: header `signature` = hex HMAC-SHA256(secret_key,
        // `${timestamp}.${base64(body)}`), secret_key from POST /webhook_endpoints.
        if (!nexHealthAuthorized(req, env)) { await rejected('nexhealth', header(req.headers, 'signature')); return json(401, { error: 'unauthorized' }); }
        const evt = JSON.parse(req.rawBody || '{}');
        await handleNexHealthEvent(evt, deps);
        return json(200, { received: true });
      }
      return json(404, { error: 'not_found' });
    } catch (e) {
      log.error('route failed', { route: path, error_code: e.code || e.name });
      const caller = path.startsWith('/retell/tools/') || path === '/retell/inbound'; // someone is on the line: email later
      const code = `${path.split('/').slice(1, 3).join('_')}_${e.code || e.name}`;
      await report(deps, path.startsWith('/api/') || path.startsWith('/app') ? 'api_failed' : path.startsWith('/retell/tools/') ? 'tool_failed' : 'webhook_failed', { code, defer: caller });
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
async function handleNexHealthEvent(evt, deps) {
  const { phi } = deps;
  const name = evt?.event_name || evt?.event || '';
  const apptId = evt?.data?.appointment?.id ?? evt?.data?.appointment_id ?? evt?.data?.appt?.id;
  if (!apptId) return;
  if (name.startsWith('appointment_updated')) return handleChangeResult(name, apptId, deps);
  if (!name.startsWith('appointment_insertion')) return;
  const before = await phi.getBookingByAppointment(apptId);
  if (!before) return; // booked by the office itself
  const was = before.status;
  if (name === 'appointment_insertion.complete') {
    const booking = await phi.updateBookingByAppointment(apptId, { status: 'confirmed' });
    await settleConfirmed(booking || before, deps, { wasFailed: was === 'failed' }); // safe to repeat: does nothing once the call is settled
    return;
  }
  const reason = name.endsWith('.timed_out') ? 'pms_write_timed_out' : name.endsWith('.incomplete') ? 'pms_write_incomplete' : 'pms_write_failed';
  if (was === 'failed') return; // a repeat delivery: the team already has it
  if (await fromSandbox(before, deps)) return;
  if (was === 'confirmed') {
    if (before.conflict_reason) return; // already handed to the team
    await phi.updateBookingByAppointment(apptId, { conflict_reason: reason });
    return settleConflict(before, deps, reason);
  }
  const booking = await phi.updateBookingByAppointment(apptId, { status: 'failed', failure_reason: reason });
  await settleFailed(booking || before, deps, reason);
}

/** The demo practice has no schedule behind it, so NexHealth always times out there. That is not a failure. */
async function fromSandbox(row, deps) {
  const office = row.office_id ? await deps.officeStore.getById(row.office_id) : null;
  return !!office && isSandbox(office, deps.env);
}

// A cancel or move the AI sent (change_appointment, keyed `change:<id>`). Only failures need anyone:
// the caller was told it was sent, so the desk must call them.
async function handleChangeResult(name, apptId, deps) {
  const { phi } = deps;
  const change = await phi.getBookingByAppointment(`change:${apptId}`);
  if (!change) return; // a change made by the office itself
  const was = change.status;
  if (name === 'appointment_updated') {
    await phi.updateBookingByAppointment(`change:${apptId}`, { status: 'confirmed' });
    await settleChangeConfirmed(change, deps, { wasFailed: was === 'failed' });
    return;
  }
  if (was === 'failed' || await fromSandbox(change, deps)) return;
  if (was === 'confirmed') {
    if (change.conflict_reason) return;
    await phi.updateBookingByAppointment(`change:${apptId}`, { conflict_reason: 'pms_change_failed' });
    return settleConflict(change, deps, 'pms_change_failed');
  }
  await phi.updateBookingByAppointment(`change:${apptId}`, { status: 'failed', failure_reason: 'pms_change_failed' });
  await report(deps, 'change_failed', { officeId: change.office_id, code: 'pms_change_failed' });
  await phi.addMessage({ office_id: change.office_id, retell_call_id: change.retell_call_id, reason: 'callback', urgency: 'high', booking_ref: `change:${apptId}`,
    note: `The ${change.appointment_kind === 'cancel' ? 'cancellation' : 'reschedule'} did not reach the schedule. Please update it and call the patient.` });
  if (change.retell_call_id) await phi.upsertCall(change.retell_call_id, { follow_up_status: 'open', booking_stuck_at: null });
}

module.exports = { createRouter, handleNexHealthEvent, nexHealthSignature };
