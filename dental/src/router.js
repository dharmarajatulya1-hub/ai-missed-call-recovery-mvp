/**
 * Framework-free router shared by the local server (server.js), AWS Lambda
 * (lambda.js) and Cloud Run. Input: { method, path, headers, rawBody }.
 * Output: { status, headers, body }.
 *
 * Routes
 *   POST /retell/inbound        call_inbound -> dynamic variables (Retell inbound webhook URL)
 *   POST /retell/events         call_started | call_ended | call_analyzed (agent webhook URL)
 *   POST /retell/tools/:name    custom functions
 *   POST /nexhealth/webhook     appointment_insertion.complete | .failed
 *   GET  /healthz
 *   GET  /app, /api/*           calls dashboard (src/dashboard/api.js, Cognito sign-in)
 */
const { verifyRetellSignature } = require('./retell/verify');
const { handleInbound } = require('./retell/inbound');
const { handleCallEvent } = require('./retell/events');
const { runTool } = require('./tools');
const log = require('./lib/log');
const crypto = require('node:crypto');
const { createDashboard } = require('./dashboard/api');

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
      if (path === '/app' || path === '/app/' || path.startsWith('/api/')) {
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

      if (path === '/nexhealth/webhook') {
        // NexHealth webhook auth: register the endpoint with a secret token in the URL/header.
        // VERIFY whether NexHealth offers a signature header and switch to it if so.
        if (!safeEqual(header(req.headers, 'x-svaraa-token'), env.NEXHEALTH_WEBHOOK_TOKEN)) return json(401, { error: 'unauthorized' });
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

async function handleNexHealthEvent(evt, { phi }) {
  const apptId = evt?.data?.appointment_id ?? evt?.data?.appt?.id;
  if (!apptId) return;
  if (evt.event === 'appointment_insertion.complete') await phi.updateBookingByAppointment(apptId, { status: 'confirmed' });
  else if (evt.event === 'appointment_insertion.failed') await phi.updateBookingByAppointment(apptId, { status: 'failed', failure_reason: 'pms_write_failed' });
}

module.exports = { createRouter, handleNexHealthEvent };
