/**
 * Error alerts to the Svaraa team: one short email when something breaks (a call, a booking, a webhook, a job).
 *
 * NO PATIENT DETAILS, EVER. The email provider has no BAA, so an alert carries only: what kind of problem,
 * the office's name, an error code, and the time. The code is cut down to a safe character set and length.
 * Look the rest up in the dashboard, which needs a sign-in.
 *
 *   ops.report(kind, { office | officeId, code, defer })   never throws, never blocks the caller's work for long
 *   ops.flush()                                             sends deferred / failed ones (5-minute tick, after a call ends)
 *
 * `defer: true` is for code that runs while a patient waits on the phone: the alert is queued and sent right after.
 * Each kind + office + code is sent once per window (an hour unless noted), so a bad hour is one email, not fifty.
 * Goes to OPS_ALERT_EMAIL (comma-separated), or else to the Svaraa admins in SVARAA_ADMIN_SUBS.
 */
const log = require('../lib/log');

const HOUR = 3600000;
const KINDS = {
  call_failed: ['A call ended with an error', 'The caller may not have been helped. Check the latest calls and call them back.'],
  tool_failed: ['Ava hit an error during a call', 'A step failed while the caller was on the line. Ava was told to take a message instead.'],
  booking_failed: ['A booking failed', 'The practice system did not take a visit Ava tried to book. The call is in "Needs action".'],
  booking_timeout: ['A booking got no answer', 'The practice system did not answer in time. The call is in "Needs action" so the team can check the schedule.'],
  booking_stuck: ['A booking is stuck', 'The practice system has not confirmed it after 15 minutes. The call is in "Needs action" so the team can check the schedule.'],
  change_failed: ['A cancel or move failed', 'The practice system did not take a change Ava made. The call is in "Needs action".'],
  webhook_failed: ['A webhook failed', 'An incoming update could not be processed. The sender usually tries again.'],
  webhook_rejected: ['A webhook was refused', 'Its signature did not match. One can be a stranger probing; if calls or texts also stopped, a key has changed.', 24],
  recording_failed: ['A recording was not saved', 'The copy to our storage failed. Retell keeps its own copy for 7 days only.'],
  text_failed: ['A text did not send', 'The text provider refused it or did not answer.'],
  email_failed: ['An office email did not send', 'The email provider refused it or did not answer.'],
  dial_failed: ['An outreach call did not start', 'The dialer will try again in an hour.'],
  job_failed: ['A scheduled job failed', 'It did not finish its work.', 6],
  job_missed: ['A nightly job did not run', 'It ran before, but not in the last 26 hours.', 24],
  cleanup_failed: ['Recording cleanup failed', 'Some recordings or transcripts past their keep-until date are still stored. It tries again at the next run.', 24],
  pause_failed: ['Pausing or resuming Ava failed', 'Check who is answering this office\'s line now.'],
  pause_mismatch: ['A line is not routed as the dashboard says', 'The phone provider and the dashboard disagree about who answers this office\'s calls. Check the line now.'],
  page_failed: ['An urgent alert did not go out', 'An urgent call or text came in and nobody at the office could be texted. Check the call and the office\'s on-call number now.'],
  page_unanswered: ['Nobody has picked up an urgent call or text', 'The office was texted three times over 15 minutes and nobody has taken it. Call the office or the on-call person.'],
  api_failed: ['The dashboard hit an error', 'Someone saw an error in the dashboard.']
};
const MAX_TRIES = 5;

const SEND_MS = 5000; const STORE_MS = 2000;
/** Error codes only. Anything with spaces, an @ or a phone-length run of digits could be about a person, so it is not sent at all. */
function safeCode(c) {
  const s = String(c || 'error');
  return /^[A-Za-z0-9_.:-]+$/.test(s) && !/(\d[_.:-]*){7}/.test(s) ? s.slice(0, 60) : 'unlisted_error';
}
const within = (p, ms) => { let t; return Promise.race([p, new Promise((_, no) => { t = setTimeout(() => no(Object.assign(new Error('timeout'), { code: 'timeout' })), ms); })]).finally(() => clearTimeout(t)); };
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function buildOpsEmail({ kind, office_name: officeName, code, at }, appUrl) {
  const [title, what] = KINDS[kind] || ['Something failed', ''];
  const when = new Date(at).toLocaleString('en-US', { timeZone: 'America/New_York', weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) + ' ET';
  const where = officeName || 'All offices';
  const text = [`${title}.`, what, '', `Office: ${where}`, `When: ${when}`, `Code: ${code}`, ...(appUrl ? ['', `Open the dashboard: ${appUrl}`] : []), '',
    'You get at most one email an hour for the same problem. No patient details are included.'].join('\n');
  const html = `<div style="font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#171717">
  <h1 style="font-size:19px;margin:0 0 8px">${esc(title)}</h1><p style="margin:0 0 16px">${esc(what)}</p>
  <p style="margin:0 0 16px;line-height:1.6">Office: <strong>${esc(where)}</strong><br>When: ${esc(when)}<br>Code: ${esc(code)}</p>
  ${appUrl ? `<p style="margin:0 0 16px"><a href="${esc(appUrl)}" style="color:#171717">Open the dashboard</a></p>` : ''}
  <p style="font-size:12px;color:#666;margin:0">You get at most one email an hour for the same problem. No patient details are included.</p></div>`;
  return { subject: `Svaraa alert: ${title}${officeName ? ` (${officeName})` : ''}`, text, html };
}

function createOps({ env = {}, store, phi, officeStore, alerter, now = () => new Date() }) {
  const seen = new Map(); // warm-instance memory: skips repeat database writes for the same alert
  const held = []; // could not be stored while a caller was on the line: sent at the next flush of this instance
  const appUrl = env.STAFF_ALERT_LINK || (env.DASHBOARD_URL ? `${env.DASHBOARD_URL.replace(/\/$/, '')}/app` : '');

  async function recipients() {
    const list = String(env.OPS_ALERT_EMAIL || '').split(',').map((x) => x.trim()).filter(Boolean);
    if (list.length) return list;
    const out = new Set();
    for (const sub of String(env.SVARAA_ADMIN_SUBS || '').split(',').map((x) => x.trim()).filter(Boolean)) {
      const email = (await phi.staffBySub(sub).catch(() => []))[0]?.email;
      if (email) out.add(email);
    }
    return [...out];
  }

  async function send(row) {
    if (!alerter?.sendDigest) return 'no_sender';
    const to = await recipients();
    if (!to.length) return 'no_recipient';
    const mail = buildOpsEmail(row, appUrl);
    let ok = 0; let err;
    for (const email of to) {
      try { if (await within(alerter.sendDigest({ id: 'svaraa-ops', name: 'Svaraa', alert_email: email }, mail), SEND_MS) !== false) ok++; } catch (e) { err = e; }
    }
    if (!ok) throw err || new Error('ops email not sent');
    return 'sent';
  }

  async function report(kind, { office, officeId, code, defer = false } = {}) {
    try {
      const at = now();
      const id = office?.id || officeId || null;
      const c = safeCode(code);
      const windowMs = (KINDS[kind]?.[2] || 1) * HOUR;
      const key = `${kind}#${id || 'all'}#${c}#${Math.floor(at.getTime() / windowMs)}`;
      if (seen.has(key)) return { skipped: 'repeat' };
      if (seen.size > 500) seen.clear();
      seen.set(key, true);
      log.error('ops alert', { reason: kind, office_id: id, error_code: c });
      let name = office?.name || null;
      if (!name && id && officeStore) name = (await within(officeStore.getById(id), STORE_MS).catch(() => null))?.name || null;
      const row = { kind, office_id: id, office_name: name, code: c, at: at.toISOString(), status: defer ? 'queued' : 'sending', tries: 0 };
      let stored = true;
      try { if (!(await within(store.claimAlert(key, row), STORE_MS))) return { skipped: 'repeat' }; }
      catch { stored = false; } // the database is down or very slow: still try to tell someone (at worst twice)
      if (defer) { if (!stored && held.length < 20) held.push(row); return { queued: true }; }
      try {
        const status = await send(row);
        if (stored) await store.markAlert(key, { status, sent_at: now().toISOString() });
        return { [status]: true };
      } catch (e) {
        log.warn('ops email failed', { reason: kind, error_code: e.code || e.name });
        if (stored) await store.markAlert(key, { status: 'queued' });
        return { queued: true };
      }
    } catch (e) { // alerting must never break the thing it watches
      log.warn('ops report failed', { reason: kind, error_code: e.code || e.name });
      return { skipped: 'error' };
    }
  }

  async function flush() {
    const out = { sent: 0 };
    for (const row of held.splice(0)) {
      try { if (await send(row) === 'sent') out.sent++; } catch (e) { log.warn('ops email failed', { reason: row.kind, error_code: e.code || e.name }); }
    }
    try {
      const cutoff = new Date(now().getTime() - 10 * 60000).toISOString();
      for (const row of await store.listAlerts()) {
        const waiting = row.status === 'queued' || (row.status === 'sending' && (row.try_at || row.at) < cutoff);
        const n = (row.tries || 0) + 1;
        if (!waiting || n > MAX_TRIES) continue;
        if (!(await store.claimAlertTry(row.sk, n, now().toISOString()))) continue;
        try { const status = await send(row); await store.markAlert(row.sk, { status, tries: n, sent_at: now().toISOString() }); if (status === 'sent') out.sent++; }
        catch (e) { log.warn('ops email failed', { reason: row.kind, error_code: e.code || e.name }); await store.markAlert(row.sk, { status: 'queued', tries: n }); }
      }
    } catch (e) { log.warn('ops flush failed', { error_code: e.code || e.name }); }
    return out;
  }

  return { report, flush, recipients };
}

/** For code that may run without ops wired (older tests, the legacy Postgres path). */
const report = (deps, kind, info) => (deps?.ops ? deps.ops.report(kind, info) : Promise.resolve({ skipped: 'off' }));

module.exports = { createOps, buildOpsEmail, report, KINDS, safeCode, within };
