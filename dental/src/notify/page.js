/**
 * Reach a person NOW about an urgent call or text: a text to the on-call phone, then a phone call if nobody answers it.
 *
 *   page()    right away: one text. Says whether it went out, so Ava only promises a call back when someone was told.
 *   sweep()   every 5 minutes: nobody has it yet after 5 minutes -> text again and ring the on-call phone;
 *             after 15 minutes -> once more, and an alert to the Svaraa team.
 *   ack()     the on-call person texted back "1" (src/sms/inbound.js): the patient we texted them about last is theirs.
 *
 * The chase stops only when a PERSON has it: a "1", or the follow-up closed, the patient reached, or a text answered in
 * the dashboard. Nothing Ava does later in the call stops it, and neither does assigning it, logging "no answer", or a
 * transfer that "connected" (a voicemail connects too).
 * One page per call or thread at a time. A new one goes out when it got worse, when the reminders ran out, or 15 minutes
 * after someone took the last one. Sooner than that, whoever took it gets one line: "texted again".
 *
 * Who: the office's on-call number when that is switched on (Settings), else the phones that get "Emergency call" texts
 * (Settings > Notifications, or the older after-call list). Those are texted again but never rung.
 * The text carries the number to call back and nothing else about the patient: no name, no reason, no message.
 * It needs the staff text sender (STAFF_TEXT_ALERTS=1 and STAFF_ALERT_FROM), like the after-call texts.
 * Time: a caller is waiting on the line, so every step has a limit; page() takes at most about 4.5 seconds.
 */
const { toE164 } = require('../lib/phone');
const log = require('../lib/log');
const { report, within } = require('./ops');
const { textPhones } = require('./prefs');

const SEND_MS = 2800; const STORE_MS = 1000; const RECORD_MS = 700;
const AGAIN_MS = [5 * 60000, 15 * 60000];
const DROP_MS = 2 * 3600000;
const AFTER_TAKEN_MS = 15 * 60000; const NOTE_MS = 5 * 60000; const UNSENT_MS = 2 * 60000;

const pretty = (e164) => { const d = String(e164 || '').replace(/\D/g, '').slice(-10); return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : null; };
const link = (env) => env.STAFF_ALERT_LINK || (env.DASHBOARD_URL ? `${env.DASHBOARD_URL.replace(/\/$/, '')}/app` : '');

function onCallNumber(office) {
  const c = office?.dental?.on_call || {};
  return c.enabled === true ? toE164(c.transfer_number) : null;
}

/** Has a person on the team dealt with this since `at`? Only things staff do count, never what Ava recorded. */
function takenSince(call, at) {
  const since = (t) => !!t && t >= at;
  return !!call && ((since(call.follow_up_at) && call.follow_up_status !== 'open')
    || (since(call.last_callback_at) && call.last_callback_result === 'reached')
    || (since(call.last_text_out_at) && call.ai_paused === true)); // ai_paused: a staff member wrote it
}

/** The number, said digit by digit. */
const spoken = (e164) => { const d = String(e164 || '').replace(/\D/g, '').slice(-10); return d.length === 10 ? [d.slice(0, 3), d.slice(3, 6), d.slice(6)].map((x) => x.split('').join(' ')).join(', ') : null; };

const WHAT = {
  urgent_dental: 'A patient needs an urgent call back',
  urgent_connecting: 'An urgent patient is being connected to you now. If you miss them, please call back',
  emergency_er_advised: 'A caller was told to call 911 or go to the ER. Please check on them',
  urgent_text: 'A patient sent an urgent text. Please call them'
};
function pageBody(officeName, { kind, phone, again }, url) {
  const n = pretty(phone);
  const what = WHAT[again && kind === 'urgent_connecting' ? 'urgent_dental' : kind] || WHAT.urgent_dental;
  return [`${officeName}: ${again ? 'STILL WAITING. ' : 'URGENT. '}${what}${n ? `: ${n}` : ' (no number shown, see Svaraa)'}.`,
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

  // A caller may be waiting: never hold them up for our own alert email.
  const tell = (kind, o) => within(report(deps, kind, { ...o, defer: true }), 300).catch(() => {});
  async function phonesFor(office) {
    const onCall = onCallNumber(office);
    if (onCall) return [onCall];
    const staff = deps.phi.listStaff ? await within(deps.phi.listStaff(office.id), STORE_MS).catch(() => []) : [];
    return textPhones(office, 'emergency_call', staff);
  }

  /** This call's pages, oldest first. */
  const pagesFor = async (callId) => (await deps.opsStore.listPages()).filter((r) => r.retell_call_id === callId).sort((a, b) => (a.at < b.at ? -1 : 1));

  /**
   * -> { reached, on_call, to? }. Never throws. `phone`: the number to call back. `tier`: 1 is worse than 2.
   * `once`: only if this call was never paged. `to` lists the phones texted just now (absent when an earlier page stands).
   */
  async function page(office, { kind, callId, phone, tier = 2, once = false }) {
    const onCall = onCallNumber(office);
    try {
      const now = deps.now ? deps.now() : new Date(); const at = now.toISOString();
      const fail = async (code) => { await tell('page_failed', { office, code }); return { reached: false, on_call: !!onCall }; };
      const row = { office_id: office.id, retell_call_id: callId, kind, tier, on_call: !!onCall, at, last_sent_at: at, ...(phone ? { phone } : {}) };

      async function claim() { // -> { key } to send, or { standing: true } when an earlier page is still good
        const all = await pagesFor(callId); const prior = all.at(-1);
        let n = all.length + 1;
        if (prior?.sent > 0) {
          const worse = tier < (prior.tier || 2);
          const age = (t) => now.getTime() - Date.parse(t);
          const again = !once && (worse || (prior.done_at ? age(prior.done_at) >= AFTER_TAKEN_MS : (prior.step || 0) >= AGAIN_MS.length));
          if (!again) return { standing: true, prior };
        } else if (prior && prior.sent === undefined && !prior.done_at && !prior.step && now.getTime() - Date.parse(prior.at) < UNSENT_MS) n = all.length; // being sent this moment
        if (prior && !prior.done_at && n > all.length) await deps.opsStore.setPage(prior.sk, { done_at: at }); // the new one takes over the chase
        const key = `${callId}#${n}`;
        const got = await deps.opsStore.claimPage(key, row);
        return got?.sent > 0 ? { standing: true } : { key };
      }

      const [to, claimed] = await Promise.all([
        phonesFor(office),
        deps.opsStore ? within(claim(), STORE_MS).catch(() => ({})) : {} // the database is down or slow: text anyway
      ]);
      if (claimed.standing) {
        const p = claimed.prior; // someone took it a moment ago and the patient wrote again: tell them, once per 5 minutes
        if (kind === 'urgent_text' && p?.done_at && deps.staffSms && !(p.noted_at && now.getTime() - Date.parse(p.noted_at) < NOTE_MS)) {
          await within(deps.opsStore.setPage(p.sk, { noted_at: at }), RECORD_MS).catch(() => {});
          const told = p.acked_by ? [p.acked_by] : p.to || [];
          await sendAll(told, `${office.name}: ${pretty(phone) || 'The patient'} texted again. It sounds urgent. ${link(deps.env)}`.trim());
          return { reached: true, on_call: !!onCall, to: told };
        }
        return { reached: true, on_call: !!onCall };
      }
      pages.push({ office_id: office.id, kind, callId }); if (pages.length > 50) pages.shift();
      if (!to.length) return await fail('nobody_set_up');
      if (!deps.staffSms) return await fail('staff_texts_off');
      const sent = await sendAll(to, pageBody(office.name, { kind, phone }, link(deps.env)));
      const track = async () => {
        if (!deps.opsStore) return;
        const key = claimed.key || `${callId}#${at}`;
        await deps.opsStore.setPage(key, { ...row, to, sent, ttl: deps.opsStore.pageTtl() }); // the whole row: it may not have been saved before
      };
      const saved = await Promise.allSettled([within(track(), RECORD_MS), sent ? within(deps.phi.upsertCall(callId, { paged_at: at, page_acked_at: null }), RECORD_MS) : null]);
      if (saved.some((x) => x.status === 'rejected')) log.warn('page not recorded', { call_id: callId });
      if (sent && saved[0].status === 'rejected') await tell('page_failed', { office, code: 'not_tracked' }); // told once, but nothing will chase it
      log.info('page', { office_id: office.id, call_id: callId, kind, sent });
      return sent ? { reached: true, on_call: !!onCall, to } : await fail('text_failed');
    } catch (e) {
      log.error('page failed', { office_id: office.id, call_id: callId, error_code: e.code || e.name });
      await tell('page_failed', { office, code: e.code || e.name });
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
        if (age > DROP_MS || takenSince(call, row.at)) { await deps.opsStore.setPage(row.sk, { done_at: now.toISOString() }); out.closed++; continue; }
        if (row.sent === undefined) { // saved but never sent: nobody was set up, or the server stopped in between
          if (age >= UNSENT_MS && (await pagesFor(row.retell_call_id)).some((r) => r.sent > 0 && r.at >= row.at)) { await deps.opsStore.setPage(row.sk, { done_at: now.toISOString() }); continue; } // it did go out: saved late, under another row
          if (age < UNSENT_MS || !(await deps.opsStore.claimPageStep(row.sk, 'first', now.toISOString()))) continue;
          const office = await deps.officeStore.getById(row.office_id);
          const to = office ? await phonesFor(office) : [];
          const sent = to.length && deps.staffSms ? await sendAll(to, pageBody(office.name, { kind: row.kind === 'urgent_connecting' ? 'urgent_dental' : row.kind, phone: row.phone }, link(deps.env))) : 0;
          await deps.opsStore.setPage(row.sk, { step: 0, to, sent, ...(to.length ? {} : { done_at: now.toISOString() }) });
          if (sent) await deps.phi.upsertCall(row.retell_call_id, { paged_at: now.toISOString() });
          else await report(deps, 'page_failed', { office, officeId: row.office_id, code: to.length ? 'text_failed' : 'nobody_set_up' });
          out.again++; continue;
        }
        if (step >= AGAIN_MS.length || age < AGAIN_MS[step]) continue;
        if (!(await deps.opsStore.claimPageStep(row.sk, step + 1, now.toISOString()))) continue; // an overlapping run has it
        const office = await deps.officeStore.getById(row.office_id);
        if (!office) continue;
        const sent = deps.staffSms ? await sendAll(row.to, pageBody(office.name, { kind: row.kind, phone: row.phone, again: true }, link(deps.env))) : 0;
        if (sent && !row.sent) await deps.opsStore.setPage(row.sk, { sent }); // the first try had reached nobody
        let rang = false;
        if (row.on_call && deps.twilioVoice?.ring && deps.env.STAFF_ALERT_FROM) {
          try {
            await deps.twilioVoice.ring({ to: row.to[0], from: deps.env.STAFF_ALERT_FROM,
              say: `This is Svaraa, for ${office.name}. A patient needs an urgent call back. ${spoken(row.phone) ? `The number is ${spoken(row.phone)}. Again, ${spoken(row.phone)}.` : 'Please open Svaraa to see the call.'} Please reply 1 to our text when you have it.` });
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

  /** The patient we texted this phone about last is theirs. One reply, one patient; we text back which one. */
  async function ack(from, now = new Date()) {
    if (!deps.opsStore) return null;
    const cutoff = new Date(now.getTime() - DROP_MS).toISOString();
    const [mine, ...rest] = (await deps.opsStore.openPages()).filter((r) => r.to?.includes(from) && r.at >= cutoff)
      .sort((a, b) => (a.last_sent_at < b.last_sent_at ? 1 : -1));
    if (!mine) {
      // Someone else was quicker: say so, or both think they have the patient. Told once.
      const taken = (await deps.opsStore.listPages()).filter((r) => r.acked_by && r.acked_by !== from && r.to?.includes(from) && r.at >= cutoff && !r.late_told?.includes(from)).at(-1);
      if (!taken) return null;
      await deps.opsStore.setPage(taken.sk, { late_told: [...(taken.late_told || []), from] });
      if (deps.staffSms) await sendAll([from], `Thanks. Someone else already has ${pretty(taken.phone) || 'this caller'}.`);
      return { office_id: taken.office_id };
    }
    const at = now.toISOString();
    await deps.opsStore.setPage(mine.sk, { acked_at: at, done_at: at, acked_by: from });
    await deps.phi.upsertCall(mine.retell_call_id, { page_acked_at: at });
    await deps.phi.addEvent(mine.retell_call_id, 'page.acked', 'ok', {});
    if (deps.staffSms) {
      const name = (r) => pretty(r.phone) || 'the caller with no number';
      await sendAll([from], `Thanks. You have ${name(mine)}.${rest.length ? ` Still waiting: ${rest.map(name).join(', ')}. Reply 1 to take ${rest.length > 1 ? 'the next one' : 'that one too'}.` : ''}`);
    }
    return { office_id: mine.office_id };
  }

  return { pages, page, sweep, ack };
}

module.exports = { createPager, pageBody, onCallNumber, takenSince, link };
