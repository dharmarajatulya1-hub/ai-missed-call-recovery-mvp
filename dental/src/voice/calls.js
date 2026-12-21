/**
 * Calls to an office's AI line while Ava is paused (POST /twilio/voice, then /twilio/voice/after).
 * The caller always gets something: the office's phone, or a spoken promise that the team will call back.
 * Even if our database is down, the endpoint answers with that spoken message instead of an error tone.
 *
 * Each call shows up in the dashboard as an open call-back, and closes itself when somebody picked up. An office
 * voicemail also counts as "picked up": the phone company can't tell us the difference.
 */
const crypto = require('node:crypto');
const { toE164 } = require('../lib/phone');
const log = require('../lib/log');
const { report } = require('../notify/ops');
const { MARKER } = require('./twilio');
const { defaultNumber } = require('./pause');

const RING_SECONDS = 25;
const LOOP_MS = 60000;

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]);
const xml = (inner) => ({ status: 200, headers: { 'content-type': 'text/xml' }, body: `<?xml version="1.0" encoding="UTF-8"?><Response>${inner}</Response>` });

function sorry(office) {
  const name = office?.name || 'our office';
  const en = `Thank you for calling ${name}. We can't come to the phone right now. Our team will call you back at this number. If this is a medical emergency, please hang up and call 9 1 1.`;
  const es = `Gracias por llamar a ${name}. No podemos contestar en este momento. Nuestro equipo le devolverá la llamada a este número. Si es una emergencia médica, cuelgue y llame al 9 1 1.`;
  const say = { en: `<Say language="en-US">${esc(en)}</Say>`, es: `<Say language="es-MX">${esc(es)}</Say>` };
  return xml(`${office?.dental?.default_language === 'es' ? say.es + say.en : say.en}<Hangup/>`);
}

const callKey = (sid) => `twilio_${String(sid || '').replace(/[^A-Za-z0-9]/g, '').slice(0, 40)}`;
const ringKey = (officeId, from) => `${officeId}#${crypto.createHash('sha256').update(from || 'anonymous').digest('hex').slice(0, 24)}`;

async function handleVoice({ params, deps, now, origin }) {
  if (params.SvaraaSelfTest === '1') return xml(`<!-- ${MARKER} -->`);
  let office = null;
  try {
    const { opsStore, officeStore, phi } = deps;
    const to = toE164(params.To); const from = toE164(params.From);
    office = to ? await officeStore.getByNumber(to) : null;
    if (!office) { log.warn('voice call to unknown number', { route: '/twilio/voice' }); return sorry(null); }
    const state = await opsStore.getPause(office.id).catch(() => null);
    const number = toE164(state?.number) || defaultNumber(office);

    // The office's phone may itself forward unanswered calls to this line. Then the same caller comes back while
    // we are still ringing them: answer with the message instead of ringing in a circle.
    const key = ringKey(office.id, from);
    const ringing = await opsStore.getRinging(key).catch(() => null);
    if ((ringing && ringing.until > now.toISOString()) || (from && from === number)) {
      if (ringing) await opsStore.setRinging(key, ringing.until, { looped: true }).catch(() => {});
      return sorry(office);
    }
    try {
      await phi.upsertCall(callKey(params.CallSid), { office_id: office.id, direction: 'inbound', from_number: from, to_number: to, started_at: now.toISOString(),
        outcome: 'needs_review', follow_up_status: 'open', reason: 'Called while the AI was paused', cost_cents: 0 });
    } catch (e) { await report(deps, 'webhook_failed', { office, code: `paused_call_not_saved_${e.code || e.name}`, defer: true }); }
    if (!number) { await report(deps, 'pause_failed', { office, code: 'no_number_to_ring', defer: true }); return sorry(office); }
    await opsStore.setRinging(key, new Date(now.getTime() + LOOP_MS).toISOString(), { looped: false }).catch(() => {});
    const callerId = from && /^\+1\d{10}$/.test(from) ? from : to;
    return xml(`<Dial timeout="${RING_SECONDS}" answerOnBridge="true" callerId="${esc(callerId)}" method="POST" action="${esc(`${origin}/twilio/voice/after`)}"><Number>${esc(number)}</Number></Dial>`);
  } catch (e) {
    log.error('voice call failed', { office_id: office?.id, error_code: e.code || e.name });
    await report(deps, 'webhook_failed', { office, code: `voice_${e.code || e.name}`, defer: true });
    return sorry(office);
  }
}

/** Twilio calls this when the office's phone stopped ringing or the call ended. */
async function handleAfter({ params, deps, now }) {
  let office = null;
  try {
    const { opsStore, officeStore, phi } = deps;
    const to = toE164(params.To);
    office = to ? await officeStore.getByNumber(to) : null;
    const key = office ? ringKey(office.id, toE164(params.From)) : null;
    const ringing = key ? await opsStore.getRinging(key).catch(() => null) : null;
    const answered = params.DialCallStatus === 'completed' && !ringing?.looped;
    if (key) await opsStore.setRinging(key, now.toISOString(), { looped: false }).catch(() => {});
    if (office) {
      const id = callKey(params.CallSid);
      const cur = await phi.getCall(id);
      await phi.upsertCall(id, { office_id: office.id, ended_at: now.toISOString(),
        ...(answered ? { outcome: 'transferred', duration_seconds: Number(params.DialCallDuration) || 0, ...(cur?.follow_up_at ? {} : { follow_up_status: 'none' }) } : {}) });
    }
    return answered ? xml('<Hangup/>') : ringing?.looped && params.DialCallStatus === 'completed' ? xml('<Hangup/>') : sorry(office);
  } catch (e) {
    log.error('voice call failed', { office_id: office?.id, error_code: e.code || e.name });
    await report(deps, 'webhook_failed', { office, code: `voice_after_${e.code || e.name}`, defer: true });
    return params.DialCallStatus === 'completed' ? xml('<Hangup/>') : sorry(office);
  }
}

module.exports = { handleVoice, handleAfter, sorry, RING_SECONDS };
