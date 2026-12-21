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
const LOOP_MS = (RING_SECONDS + 10) * 1000;
const BUDGET_MS = 6000; // Twilio gives up after about 15 seconds and plays an error

/** Callers who hide their number all look the same, so nothing may be keyed on it. These are the codes carriers send instead. */
const HIDDEN = ['+266696687', '+7378742833', '+2562533', '+8656696', '+86282452253'];
const callerOf = (from) => { const n = toE164(from); return n && !HIDDEN.includes(n) ? n : null; };

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]);
const xml = (inner) => ({ status: 200, headers: { 'content-type': 'text/xml' }, body: `<?xml version="1.0" encoding="UTF-8"?><Response>${inner}</Response>` });

/** `promise`: only say the team will call back when we know the number AND the call is saved for them to see. */
function sorry(office, { promise = false } = {}) {
  const name = office?.name || 'our office';
  const en = `Thank you for calling ${name}. We can't come to the phone right now. ${promise ? 'Our team will call you back at this number.' : 'Please call us again a little later.'} If this is a medical emergency, please hang up and call 9 1 1.`;
  const es = `Gracias por llamar a ${name}. No podemos contestar en este momento. ${promise ? 'Nuestro equipo le devolverá la llamada a este número.' : 'Por favor, llame de nuevo un poco más tarde.'} Si es una emergencia médica, cuelgue y llame al 9 1 1.`;
  const say = { en: `<Say language="en-US">${esc(en)}</Say>`, es: `<Say language="es-MX">${esc(es)}</Say>` };
  return xml(`${office?.dental?.default_language === 'es' ? say.es + say.en : say.en}<Hangup/>`);
}

const callKey = (sid) => `twilio_${String(sid || '').replace(/[^A-Za-z0-9]/g, '').slice(0, 40)}`;
const ringKey = (officeId, from, sid) => `${officeId}#${crypto.createHash('sha256').update(from || `call:${sid}`).digest('hex').slice(0, 24)}`;

/** However slow our own systems are, the caller hears something in time. */
async function handleVoice(a) {
  const args = { ...a, done: { saved: false } };
  if (args.params.SvaraaSelfTest === '1') return xml(`<!-- ${MARKER} -->`);
  return inTime(answer(args), args, 'voice_too_slow');
}

async function inTime(work, { params, deps, done }, code) {
  let t; const slow = new Promise((ok) => { t = setTimeout(() => ok(null), BUDGET_MS); });
  const res = await Promise.race([work, slow]); clearTimeout(t);
  if (res) return res;
  log.error('voice call failed', { call_id: callKey(params.CallSid), error_code: code });
  report(deps, 'webhook_failed', { code, defer: true }).catch(() => {}); // not waited for: the caller is on the line
  return params.DialCallStatus === 'completed' ? xml('<Hangup/>') : sorry(null, { promise: done.saved && !!callerOf(params.From) });
}

async function answer({ params, deps, now, origin, done }) {
  let office = null;
  try {
    const { opsStore, officeStore, phi } = deps;
    const to = toE164(params.To); const from = callerOf(params.From);
    office = to ? await officeStore.getByNumber(to) : null;
    if (!office) { log.warn('voice call to unknown number', { route: '/twilio/voice' }); return sorry(null); }
    const state = await opsStore.getPause(office.id).catch(() => null);
    const number = toE164(state?.number) || defaultNumber(office);

    // The office's phone may itself forward unanswered calls to this line. Then the call comes back while we are still
    // ringing them, showing the caller's number, the office phone's own, or this line's (what we show for hidden callers).
    // Answer with the message instead of ringing in a circle, and don't count that as "somebody picked up".
    const key = ringKey(office.id, from, params.CallSid);
    const active = await opsStore.listRinging(office.id, now.toISOString()).catch(() => []);
    const own = active.filter((r) => r.sk === key);
    const returned = from ? from === number || from === to : active.length > 0 && !!number && toE164(params.ForwardedFrom) === number;
    if (own.length || returned) {
      // When it comes back under the office's number we can't tell whose call it was: any that is ringing stays a call-back.
      for (const r of own.length ? own : active) await opsStore.setRinging(r.sk, r.until, { looped: true }).catch(() => {});
      return sorry(office, { promise: !!from && !returned });
    }
    try {
      await phi.upsertCall(callKey(params.CallSid), { office_id: office.id, direction: 'inbound', from_number: from, to_number: to, started_at: now.toISOString(),
        outcome: 'abandoned', follow_up_status: 'open', reason: 'Called while the AI was paused', cost_cents: 0 });
      done.saved = true;
    } catch (e) { await report(deps, 'webhook_failed', { office, code: `paused_call_not_saved_${e.code || e.name}`, defer: true }); }
    if (!number) { await report(deps, 'pause_failed', { office, code: 'no_number_to_ring', defer: true }); return sorry(office, { promise: done.saved && !!from }); }
    await opsStore.setRinging(key, new Date(now.getTime() + LOOP_MS).toISOString(), { looped: false }).catch(() => {});
    const callerId = from && /^\+1\d{10}$/.test(from) ? from : to;
    return xml(`<Dial timeout="${RING_SECONDS}" answerOnBridge="true" callerId="${esc(callerId)}" method="POST" action="${esc(`${origin}/twilio/voice/after`)}"><Number>${esc(number)}</Number></Dial>`);
  } catch (e) {
    log.error('voice call failed', { office_id: office?.id, error_code: e.code || e.name });
    await report(deps, 'webhook_failed', { office, code: `voice_${e.code || e.name}`, defer: true });
    return sorry(office, { promise: done.saved && !!callerOf(params.From) });
  }
}

/** Twilio calls this when the office's phone stopped ringing or the call ended. */
async function handleAfter(a) {
  const args = { ...a, done: { saved: false } };
  return inTime(finish(args), args, 'voice_after_too_slow');
}

async function finish({ params, deps, now, done }) {
  const from = callerOf(params.From);
  const no = () => sorry(office, { promise: done.saved && !!from });
  let office = null;
  try {
    const { opsStore, officeStore, phi } = deps;
    const to = toE164(params.To);
    office = to ? await officeStore.getByNumber(to) : null;
    const key = office ? ringKey(office.id, from, params.CallSid) : null;
    const ringing = key ? await opsStore.getRinging(key).catch(() => null) : null;
    const answered = params.DialCallStatus === 'completed' && !ringing?.looped;
    if (key) await opsStore.setRinging(key, now.toISOString(), { looped: false }).catch(() => {});
    if (office) {
      const id = callKey(params.CallSid);
      const cur = await phi.getCall(id);
      await phi.upsertCall(id, { office_id: office.id, ended_at: now.toISOString(),
        // The first step could not save it: do it now, so the call-back is there to see.
        ...(cur ? {} : { direction: 'inbound', from_number: from, to_number: to, started_at: now.toISOString(), outcome: 'abandoned', follow_up_status: 'open', reason: 'Called while the AI was paused', cost_cents: 0 }),
        ...(answered ? { outcome: 'transferred', duration_seconds: Number(params.DialCallDuration) || 0, ...(cur?.follow_up_at ? {} : { follow_up_status: 'none' }) } : {}) });
      done.saved = true;
    }
    return answered ? xml('<Hangup/>') : ringing?.looped && params.DialCallStatus === 'completed' ? xml('<Hangup/>') : no();
  } catch (e) {
    log.error('voice call failed', { office_id: office?.id, error_code: e.code || e.name });
    await report(deps, 'webhook_failed', { office, code: `voice_after_${e.code || e.name}`, defer: true });
    return params.DialCallStatus === 'completed' ? xml('<Hangup/>') : no();
  }
}

module.exports = { handleVoice, handleAfter, sorry, RING_SECONDS };
