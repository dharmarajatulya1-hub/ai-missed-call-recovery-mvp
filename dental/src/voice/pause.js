/**
 * Pause Ava: the office's AI line rings a person instead, until someone (or the timer) turns her back on.
 *
 * Normal:  caller -> Twilio number -> SIP trunk -> Ava
 * Paused:  caller -> Twilio number -> POST /twilio/voice (voice/calls.js) -> the office's phone
 *
 * Pausing takes the number off the trunk; resuming puts it back. Every change is read back from Twilio before the
 * dashboard says it happened, and a failed change is undone. The 5-minute job turns Ava back on when time is up and
 * emails us if Twilio and the dashboard ever disagree.
 *
 * Off unless a Svaraa admin sets dental.pause = { enabled: true, ai_number } for the office.
 */
const crypto = require('node:crypto');
const { toE164 } = require('../lib/phone');
const { localDate, zonedTimeToUtc } = require('../lib/time');
const { addDays } = require('../eligibility/job');
const { report } = require('../notify/ops');
const log = require('../lib/log');

const DURATIONS = ['1h', 'today', 'until_resumed'];
const US = /^\+1\d{10}$/;

function voiceUrl(env = {}) {
  if (env.TWILIO_VOICE_WEBHOOK_URL) return env.TWILIO_VOICE_WEBHOOK_URL;
  const base = env.TWILIO_SMS_WEBHOOK_URL || env.DASHBOARD_URL;
  try { return base ? `${new URL(base).origin}/twilio/voice` : ''; } catch { return ''; }
}

const aiNumber = (office) => toE164(office?.dental?.pause?.ai_number) || null;
const defaultNumber = (office) => toE164(office?.dental?.staff_transfer?.number) || null;

/** Why the control can't be used here, or null when it can. */
function unavailable(office, deps) {
  if (office?.dental?.pause?.enabled !== true || !aiNumber(office)) return 'not_set_up';
  if (!deps.twilioVoice || !deps.opsStore || !voiceUrl(deps.env)) return 'not_configured';
  return null;
}

function pauseView(office, state, deps) {
  const why = unavailable(office, deps);
  return { available: !why, ...(why ? { reason: why } : {}), paused: state?.paused === true, unsure: state?.unsure === true,
    number: state?.paused ? state.number : defaultNumber(office), until: state?.paused ? state.until || null : null,
    by: state?.paused ? state.by || null : null, at: state?.paused ? state.at || null : null };
}

function untilFor(duration, office, now) {
  if (duration === '1h') return new Date(now.getTime() + 3600000).toISOString();
  if (duration === 'today') { const tz = office.timezone || 'America/New_York'; return zonedTimeToUtc(addDays(localDate(now, tz), 1), '00:00', tz).toISOString(); }
  return null;
}

const fail = (error, status = 409) => ({ error, status });

const LEASE_MS = 120000; // longer than every Twilio call of one change timing out in a row
const TIMER_FRESH_MS = 15 * 60000;

/**
 * One change at a time per office: `fn` gets the state as it is once nobody else is changing it. If the server dies
 * halfway, the lease runs out and the 5-minute job finishes or undoes the change.
 */
async function withLease(officeId, deps, fn) {
  const owner = crypto.randomUUID();
  if (!(await deps.opsStore.leasePause(officeId, owner, LEASE_MS))) return fail('busy');
  try { return await fn(await deps.opsStore.getPause(officeId)); }
  finally { await deps.opsStore.releasePause(officeId, owner).catch(() => {}); }
}

/** Is the 5-minute job that ends a timed pause really running? */
async function timersRunning(deps) {
  const last = (await deps.opsStore?.getJob('housekeeping').catch(() => null))?.last_ok;
  return !!last && (deps.now ? deps.now() : new Date()).getTime() - Date.parse(last) < TIMER_FRESH_MS;
}

async function pause({ office, duration, number, by, deps, now = new Date() }) {
  const { opsStore, officeStore, twilioVoice: tw, env } = deps;
  const why = unavailable(office, deps);
  if (why) return fail(why);
  if (!DURATIONS.includes(duration)) return fail('bad_duration', 400);
  if (duration !== 'until_resumed' && !(await timersRunning(deps))) return fail('timer_off');
  const to = number ? toE164(number) : defaultNumber(office);
  if (!to || !US.test(to)) return fail('bad_number', 400);
  // Ringing an AI line would send the caller straight back to an AI (or round in a circle).
  const line = aiNumber(office);
  if (to === line || await officeStore.getByNumber(to)) return fail('number_is_ai_line', 400);

  return withLease(office.id, deps, async (state) => {
    const until = untilFor(duration, office, now);
    if (state?.paused && !state.unsure && !state.phase) { // already paused: only who rings and until when change
      return { state: await opsStore.setPause(office.id, { number: to, until, by, at: now.toISOString() }) };
    }
    let pn;
    try { pn = await tw.getNumber(line); } catch (e) { return stopped(office, deps, `pause_lookup_${e.code || e.name}`); }
    if (!pn) return stopped(office, deps, 'pause_number_not_found');
    if (!pn.trunk_sid) return stopped(office, deps, 'pause_not_on_trunk');
    const url = voiceUrl(env);
    if (!(await tw.selfTest(url, line))) return stopped(office, deps, 'pause_self_test');

    // Saved first, so the very first call after the switch already knows who to ring.
    await opsStore.setPause(office.id, { paused: true, phase: 'pausing', unsure: false, outside: false, number: to, until, by, at: now.toISOString(),
      ai_number: line, trunk_sid: pn.trunk_sid, number_sid: pn.sid });
    try {
      await tw.setVoiceUrl(pn.sid, url, env.TWILIO_VOICE_FALLBACK_URL);
      await tw.detach(pn.trunk_sid, pn.sid);
      const after = await tw.getNumber(line);
      if (!after || after.trunk_sid || after.voice_app_sid || after.voice_url !== url) throw Object.assign(new Error('not applied'), { code: 'not_applied' });
      return { state: await opsStore.setPause(office.id, { phase: null }) };
    } catch (e) {
      const back = await putBack(tw, office.id, line, pn.trunk_sid, pn.sid);
      await opsStore.setPause(office.id, back ? { paused: false, phase: null, unsure: false } : { phase: null, unsure: true });
      return stopped(office, deps, `pause_${e.code || e.name}${back ? '' : '_not_undone'}`);
    }
  });
}

/** `only(state)`: checked again once nobody else is changing it, so the timer never undoes a pause someone just extended. */
async function resume({ office, by, deps, now = new Date(), only }) {
  const { opsStore, twilioVoice: tw } = deps;
  if (!tw) return fail('not_configured');
  return withLease(office.id, deps, async (state) => {
    if ((!state?.paused && !state?.unsure) || (only && !only(state))) return { state, unchanged: true };
    // The line and ids saved when it was paused, so this works even if the setting changed since.
    if (!(await putBack(tw, office.id, state.ai_number || aiNumber(office), state.trunk_sid, state.number_sid))) {
      await opsStore.setPause(office.id, { unsure: true, phase: null });
      return stopped(office, deps, 'resume_not_applied');
    }
    return { state: await opsStore.setPause(office.id, { paused: false, phase: null, unsure: false, outside: false, until: null, resumed_by: by, resumed_at: now.toISOString() }) };
  });
}

async function stopped(office, deps, code) {
  await report(deps, 'pause_failed', { office, code });
  return fail(code.startsWith('resume') ? 'resume_failed' : 'pause_failed', 502);
}

/** Put the number on Ava's trunk and check. True only when Twilio says it is on a trunk. */
async function putBack(tw, officeId, line, trunkSid, numberSid) {
  for (let i = 0; i < 2; i++) {
    try {
      if ((await tw.getNumber(line))?.trunk_sid) return true;
      if (!trunkSid || !numberSid) return false; // never seen on a trunk: only a person knows where she belongs
      await tw.attach(trunkSid, numberSid);
      if ((await tw.getNumber(line))?.trunk_sid) return true;
    } catch (e) { log.warn('attach failed', { office_id: officeId, error_code: e.code || e.name }); }
  }
  return false;
}

/** Every 5 minutes: turn Ava back on when time is up, finish or undo half-done changes, and check every line that can be paused. */
async function sweepPauses({ deps, now = new Date() }) {
  const { opsStore, officeStore, twilioVoice: tw, phi } = deps;
  const out = { paused: 0, resumed: 0, mismatched: 0 };
  if (!opsStore || !tw) return out;
  const ids = new Set([...(await officeStore.listDental()).map((o) => o.id), ...(await opsStore.listPaused()).map((s) => s.office_id)]);
  // `outside`: someone moved the line at the phone provider, maybe on purpose. We say we're unsure, and don't move it back.
  const due = (s) => (s.unsure && !s.outside) || s.phase || (s.until && now.toISOString() >= s.until);
  const mismatch = async (office, code) => { out.mismatched++; await report(deps, 'pause_mismatch', { office, code }); };
  for (const id of ids) {
    try {
      const office = await officeStore.getById(id);
      const s = await opsStore.getPause(id);
      const isPaused = s?.paused || s?.unsure;
      if (isPaused) out.paused++;
      else if (!office || unavailable(office, deps)) continue;
      const target = office || { id };
      if (isPaused && due(s)) {
        const r = await resume({ office: target, by: 'timer', deps, now, only: due });
        if (!r.error && !r.unchanged) { out.resumed++; await phi.logAccess({ actor: 'system', action: 'resume_ai', target_type: 'office', target_id: id, office_id: id }); }
        continue; // 'busy' = someone is changing it right now
      }
      const line = (isPaused && s.ai_number) || aiNumber(target);
      const pn = await tw.getNumber(line);
      const wrong = isPaused ? !!pn?.trunk_sid : !!pn && !pn.trunk_sid;
      if (!wrong) continue;
      // Look again with nobody else changing it: a pause or resume may have finished since the first look.
      const r = await withLease(id, deps, async (cur) => {
        const nowPaused = !!(cur?.paused || cur?.unsure);
        const real = await tw.getNumber(line);
        if (!real || nowPaused !== !!isPaused || nowPaused !== !!real.trunk_sid) return null;
        // Somebody moved the line at the phone provider. The dashboard follows what is true.
        if (nowPaused) { await opsStore.setPause(id, { paused: false, phase: null, unsure: false, outside: false, until: null, resumed_by: 'outside', resumed_at: now.toISOString() }); return cur.outside ? null : 'ava_answering_while_paused'; }
        // The dashboard says Ava is on but callers reach our paused endpoint (or nothing). Put her back if we know where she was.
        if (cur?.trunk_sid && cur.ai_number === line && real.voice_url === voiceUrl(deps.env) && await putBack(tw, id, line, cur.trunk_sid, cur.number_sid)) return 'ava_was_off_now_back';
        await opsStore.setPause(id, { unsure: true, outside: true, ai_number: line, number_sid: real.sid, trunk_sid: cur?.ai_number === line ? cur.trunk_sid || null : null });
        return 'ava_off_the_line';
      });
      if (typeof r === 'string') await mismatch(target, r);
    } catch (e) {
      out.mismatched++;
      await report(deps, 'pause_failed', { officeId: id, code: `check_${e.code || e.name}` });
    }
  }
  return out;
}

module.exports = { pause, resume, sweepPauses, pauseView, unavailable, voiceUrl, aiNumber, defaultNumber, timersRunning, DURATIONS };
