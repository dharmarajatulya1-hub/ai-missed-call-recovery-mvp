/**
 * Reach a person NOW about an urgent call or text: a text to the on-call phone, then a phone call if nobody answers it.
 *
 *   page()   right away: one text. Says whether it went out, so Ava only promises a call back when someone was told.
 *   sweep()  every 5 minutes: nobody has it yet after 5 minutes -> text again and ring the on-call phone;
 *            after 15 minutes -> once more, and an alert to the Svaraa team.
 *   ack()    the on-call person texted back "1" (src/sms/inbound.js). Working the call in the dashboard also stops it.
 *
 * Who: the office's on-call number when that is switched on (Settings), else the phones that get "Emergency call" texts
 * (Settings > Notifications, or the older after-call list). Those are texted again but never rung.
 * The text carries the number to call back and nothing else about the patient: no name, no reason, no message.
 * It needs the staff text sender (STAFF_TEXT_ALERTS=1 and STAFF_ALERT_FROM), like the after-call texts.
 */
const { toE164 } = require('../lib/phone');
const log = require('../lib/log');
const { report, within } = require('./ops');
const { textPhones } = require('./prefs');

const SEND_MS = 3000; const STORE_MS = 1500;
const AGAIN_MS = [5 * 60000, 15 * 60000];
const DROP_MS = 2 * 3600000;

const pretty = (e164) => { const d = String(e164 || '').replace(/\D/g, '').slice(-10); return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : null; };
const link = (env) => env.STAFF_ALERT_LINK || (env.DASHBOARD_URL ? `${env.DASHBOARD_URL.replace(/\/$/, '')}/app` : '');

function onCallNumber(office) {
  const c = office?.dental?.on_call || {};
  return c.enabled === true ? toE164(c.transfer_number) : null;
}

/** Has someone on the team picked this call or thread up since `at`? */
function handledSince(call, at) {
  if (!call) return true;
  return call.follow_up_status !== 'open' || [call.follow_up_at, call.last_callback_at, call.assigned_at].some((t) => t && t >= at);
}

const WHAT = {
  urgent_dental: 'A patient needs an urgent call back',
  emergency_er_advised: 'A caller was told to call 911 or go to the ER. Please check on them',
  urgent_text: 'A patient sent an urgent text. Please call them'
};
function pageBody(officeName, { kind, phone, again }, url) {
  const n = pretty(phone);
  return [`${officeName}: ${again ? 'STILL WAITING. ' : 'URGENT. '}${WHAT[kind] || WHAT.urgent_dental}${n ? `: ${n}` : ' (no number shown, see Svaraa)'}.`,
    'Reply 1 if you have it.', url].filter(Boolean).join(' ');
}

/** `deps` is read at call time, so the order things are wired in does not matter. */
function createPager(deps) {
  const pages = []; // newest few, for tests and local runs. No phone numbers.

  async function sendAll(to, body) {
    const done = await Promise.allSettled(to.map((n) => within(deps.staffSms.send({ to: n, body }), SEND_MS)));
    for (const d of done) if (d.status === 'rejected') log.warn('page text failed', { error_code: d.reason?.code || d.reason?.name });
    return done.filter((d) => d.status === 'fulfilled').length;
  }

  /** -> { reached, on_call }. Never throws. `phone`: the number to call back. `window`: page again for the same thread in a new window. */
  async function page(office, { kind, callId, phone, window = '' }) {
    const onCall = onCallNumber(office);
    try {
      pages.push({ office_id: office.id, kind, callId }); if (pages.length > 50) pages.shift();
      const at = (deps.now ? deps.now() : new Date()).toISOString();
      let to = onCall ? [onCall] : [];
      if (!to.length) {
        const staff = deps.phi.listStaff ? await within(deps.phi.listStaff(office.id), STORE_MS).catch(() => []) : [];
        to = textPhones(office, 'emergency_call', staff);
      }
      const fail = async (code) => { await report(deps, 'page_failed', { office, code, defer: true }); return { reached: false, on_call: !!onCall }; };
      if (!to.length) return await fail('nobody_set_up');
      if (!deps.staffSms) return await fail('staff_texts_off');
      const key = `${callId}#${kind}#${window}`;
      let stored = !!deps.opsStore;
      if (stored) {
        try {
          const prior = await within(deps.opsStore.claimPage(key, { office_id: office.id, retell_call_id: callId, kind, to, on_call: !!onCall, at, ...(phone ? { phone } : {}) }), STORE_MS);
          if (prior?.sent > 0 || prior?.done_at) return { reached: true, on_call: !!onCall }; // already paged. A try that reached nobody is made again.
        } catch { stored = false; } // the database is down: text anyway
      }
      const sent = await sendAll(to, pageBody(office.name, { kind, phone }, link(deps.env)));
      try {
        if (stored) await within(deps.opsStore.setPage(key, { sent }), STORE_MS);
        if (sent) await within(deps.phi.upsertCall(callId, { paged_at: at }), STORE_MS);
      } catch (e) { log.warn('page not recorded', { call_id: callId, error_code: e.code || e.name }); }
      log.info('page', { office_id: office.id, call_id: callId, kind, sent });
      return sent ? { reached: true, on_call: !!onCall } : await fail('text_failed');
    } catch (e) {
      log.error('page failed', { office_id: office.id, call_id: callId, error_code: e.code || e.name });
      await report(deps, 'page_failed', { office, code: e.code || e.name, defer: true });
      return { reached: false, on_call: !!onCall };
    }
  }

  async function sweep({ now = new Date() } = {}) {
    const out = { again: 0, closed: 0 };
    if (!deps.opsStore) return out;
    for (const row of await deps.opsStore.openPages()) {
      try {
        const age = now.getTime() - Date.parse(row.at);
        const step = row.step || 0;
        const call = await deps.phi.getCall(row.retell_call_id);
        if (age > DROP_MS || handledSince(call, row.at)) { await deps.opsStore.setPage(row.sk, { done_at: now.toISOString() }); out.closed++; continue; }
        if (step >= AGAIN_MS.length || age < AGAIN_MS[step]) continue;
        if (!(await deps.opsStore.claimPageStep(row.sk, step + 1, now.toISOString()))) continue; // an overlapping run has it
        const office = await deps.officeStore.getById(row.office_id);
        if (!office) continue;
        const sent = deps.staffSms ? await sendAll(row.to, pageBody(office.name, { kind: row.kind, phone: row.phone, again: true }, link(deps.env))) : 0;
        let rang = false;
        if (row.on_call && deps.twilioVoice?.ring && deps.env.STAFF_ALERT_FROM) {
          try {
            await deps.twilioVoice.ring({ to: row.to[0], from: deps.env.STAFF_ALERT_FROM,
              say: `This is Svaraa, for ${office.name}. A patient needs an urgent call back. The number is in the text we just sent you. Please reply 1 to that text when you have it.` });
            rang = true;
          } catch (e) { log.warn('page ring failed', { office_id: office.id, error_code: e.code || e.name }); }
        }
        if (!sent && !rang) await report(deps, 'page_failed', { office, code: 'repeat_failed' });
        if (step + 1 === AGAIN_MS.length) await report(deps, 'page_unanswered', { office, code: row.kind });
        out.again++;
      } catch (e) { log.warn('page sweep failed', { office_id: row.office_id, error_code: e.code || e.name }); await report(deps, 'page_failed', { officeId: row.office_id, code: `sweep_${e.code || e.name}` }); }
    }
    return out;
  }

  /** The newest page still waiting on this phone is theirs. One reply, one patient. */
  async function ack(from, now = new Date()) {
    if (!deps.opsStore) return null;
    const cutoff = new Date(now.getTime() - DROP_MS).toISOString();
    const mine = (await deps.opsStore.openPages()).filter((r) => r.to.includes(from) && r.at >= cutoff).sort((a, b) => (a.at < b.at ? 1 : -1))[0];
    if (!mine) return null;
    const at = now.toISOString();
    await deps.opsStore.setPage(mine.sk, { acked_at: at, done_at: at });
    await deps.phi.upsertCall(mine.retell_call_id, { page_acked_at: at });
    await deps.phi.addEvent(mine.retell_call_id, 'page.acked', 'ok', {});
    return { office_id: mine.office_id };
  }

  return { pages, page, sweep, ack };
}

module.exports = { createPager, pageBody, onCallNumber, handledSince, link };
