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

/** One change at a time per office. A crashed change frees itself within a minute. */
async function lock(store, officeId, state, now) {
  const key = `${officeId}#${(state?.seq || 0) + 1}#${Math.floor(now.getTime() / 60000)}`;
  return store.claimPause(key, crypto.randomUUID());
}

async function pause({ office, duration, number, by, deps, now = new Date() }) {
  const { opsStore, officeStore, twilioVoice: tw, env } = deps;
  const why = unavailable(office, deps);
  if (why) return fail(why);
  if (!DURATIONS.includes(duration)) return fail('bad_duration', 400);
  const to = number ? toE164(number) : defaultNumber(office);
  if (!to || !US.test(to)) return fail('bad_number', 400);
  // Ringing an AI line would send the caller straight back to an AI (or round in a circle).
  if (to === aiNumber(office) || await officeStore.getByNumber(to)) return fail('number_is_ai_line', 400);

  const state = await opsStore.getPause(office.id);
  const until = untilFor(duration, office, now);
  if (state?.paused && !state.unsure && !state.phase) { // already paused: only who rings and until when change
    return { state: await opsStore.setPause(office.id, { number: to, until, by, at: now.toISOString() }) };
  }
  if (!(await lock(opsStore, office.id, state, now))) return fail('busy');

  let pn;
  try { pn = await tw.getNumber(aiNumber(office)); } catch (e) { return stopped(office, deps, `pause_lookup_${e.code || e.name}`); }
  if (!pn) return stopped(office, deps, 'pause_number_not_found');
  if (!pn.trunk_sid) return stopped(office, deps, 'pause_not_on_trunk');
  const url = voiceUrl(env);
  if (!(await tw.selfTest(url, aiNumber(office)))) return stopped(office, deps, 'pause_self_test');

  // Saved first, so the very first call after the switch already knows who to ring.
  const seq = (state?.seq || 0) + 1;
  await opsStore.setPause(office.id, { paused: true, phase: 'pausing', unsure: false, number: to, until, by, at: now.toISOString(),
    trunk_sid: pn.trunk_sid, number_sid: pn.sid, seq });
  try {
    await tw.setVoiceUrl(pn.sid, url);
    await tw.detach(pn.trunk_sid, pn.sid);
    const after = await tw.getNumber(aiNumber(office));
    if (after?.trunk_sid || after?.voice_url !== url) throw Object.assign(new Error('not applied'), { code: 'not_applied' });
    return { state: await opsStore.setPause(office.id, { phase: null }) };
  } catch (e) {
    const back = await putBack(tw, office, pn.trunk_sid, pn.sid);
    await opsStore.setPause(office.id, back ? { paused: false, phase: null, unsure: false } : { phase: null, unsure: true });
    return stopped(office, deps, `pause_${e.code || e.name}${back ? '' : '_not_undone'}`);
  }
}

async function resume({ office, by, deps, now = new Date() }) {
  const { opsStore, twilioVoice: tw } = deps;
  const state = await opsStore.getPause(office.id);
  if (!state?.paused && !state?.unsure) return { state };
  if (!tw) return fail('not_configured');
  if (!(await lock(opsStore, office.id, state, now))) return fail('busy');
  // Twilio is told with the ids saved when it was paused, so this works even if the setting changed since.
  if (!(await putBack(tw, office, state.trunk_sid, state.number_sid))) {
    await opsStore.setPause(office.id, { unsure: true, seq: (state.seq || 0) + 1 });
    return stopped(office, deps, 'resume_not_applied');
  }
  return { state: await opsStore.setPause(office.id, { paused: false, phase: null, unsure: false, until: null, resumed_by: by, resumed_at: now.toISOString(), seq: (state.seq || 0) + 1 }) };
}

async function stopped(office, deps, code) {
  await report(deps, 'pause_failed', { office, code });
  return fail(code.startsWith('resume') ? 'resume_failed' : 'pause_failed', 502);
}

/** Put the number on Ava's trunk and check. True only when Twilio says it is there. */
async function putBack(tw, office, trunkSid, numberSid) {
  for (let i = 0; i < 2; i++) {
    try {
      const pn = await tw.getNumber(aiNumber(office));
      if (pn?.trunk_sid === trunkSid) return true;
      await tw.attach(trunkSid, numberSid);
      if ((await tw.getNumber(aiNumber(office)))?.trunk_sid === trunkSid) return true;
    } catch (e) { log.warn('attach failed', { office_id: office.id, error_code: e.code || e.name }); }
  }
  return false;
}

/** Every 5 minutes: turn Ava back on when time is up, finish or undo half-done changes, and check the rest. */
async function sweepPauses({ deps, now = new Date() }) {
  const { opsStore, officeStore, twilioVoice: tw } = deps;
  const out = { paused: 0, resumed: 0, mismatched: 0 };
  if (!opsStore || !tw) return out;
  for (const s of await opsStore.listPaused()) {
    out.paused++;
    try {
      const office = await officeStore.getById(s.office_id);
      if (!office || !aiNumber(office)) { await report(deps, 'pause_mismatch', { officeId: s.office_id, code: 'setting_removed_while_paused' }); out.mismatched++; continue; }
      if (s.phase && now.getTime() - Date.parse(s.updated_at) < 120000) continue; // being changed right now
      if (s.unsure || s.phase || (s.until && now.toISOString() >= s.until)) {
        const r = await resume({ office, by: 'timer', deps, now });
        if (!r.error) { out.resumed++; await deps.phi.logAccess({ actor: 'system', action: 'resume_ai', target_type: 'office', target_id: office.id, office_id: office.id }); }
        continue;
      }
      if ((await tw.getNumber(aiNumber(office)))?.trunk_sid) { out.mismatched++; await report(deps, 'pause_mismatch', { office, code: 'ava_answering_while_paused' }); }
    } catch (e) {
      out.mismatched++;
      await report(deps, 'pause_failed', { officeId: s.office_id, code: `check_${e.code || e.name}` });
    }
  }
  return out;
}

module.exports = { pause, resume, sweepPauses, pauseView, unavailable, voiceUrl, aiNumber, defaultNumber, DURATIONS };
