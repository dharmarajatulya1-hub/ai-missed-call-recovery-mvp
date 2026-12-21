/**
 * Tell the office's own people that a patient texted in ("Patient sent a text" in Settings > Notifications).
 *
 * - One alert per thread, then quiet for 15 minutes. If more came in meanwhile and nobody has looked, one more follows.
 * - Staff phones are not texted between 9 PM and 8 AM (office time) for an ordinary text: that alert waits for 8 AM.
 *   The email goes at once. An urgent text ignores all of this: it pages the on-call phone (src/notify/page.js) and
 *   alerts everyone who gets "Emergency call".
 * - A bare "ok thanks" alerts nobody.
 * - No patient details in the text or the email: only that a text is waiting, and a link that needs a sign-in.
 * Until an office saves Settings > Notifications: the after-call text numbers and the office's alert email are used.
 */
const { inQuietHours } = require('./texting');
const { staffTextAlerts } = require('./staff-alerts');
const { recipientsForEvents } = require('../notify/prefs');
const { report, within } = require('../notify/ops');
const { takenSince, link } = require('../notify/page');
const log = require('../lib/log');

const QUIET_MS = 15 * 60000;
const SEND_MS = 4000;
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function wording(office, call, urgent, env) {
  const url = link(env) ? `${link(env)}#calls/${encodeURIComponent(call.id)}` : '';
  const title = urgent ? 'URGENT text from a patient' : 'New text from a patient';
  const todo = urgent ? 'Please read it and call them now.' : 'Please read it and reply.';
  return {
    sms: `${office.name}: ${title}. ${todo}${url ? ` ${url}` : ''}`,
    mail: { subject: `${title} (${office.name})`,
      text: `${title}. ${todo}${url ? `\n\nOpen it in Svaraa: ${url}` : ''}\n\nFor patient privacy, who it is and what they wrote are only shown after you sign in.`,
      html: `<div style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;max-width:520px;margin:auto;padding:24px;color:#1f2937">
  <p style="font-size:13px;color:#6b7280;margin:0 0 8px">${esc(office.name)}</p>
  <h1 style="font-size:20px;margin:0 0 6px;color:${urgent ? '#b91c1c' : '#1f2937'}">${esc(title)}</h1><p style="margin:0 0 18px">${esc(todo)}</p>
  ${url ? `<a href="${esc(url)}" style="display:inline-block;background:#1f4fd1;color:#fff;text-decoration:none;padding:10px 18px;border-radius:8px;font-weight:600">Open the text</a>` : ''}
  <p style="font-size:12px;color:#6b7280;margin:24px 0 0">For patient privacy, who it is and what they wrote are only shown after you sign in.</p></div>` }
  };
}

async function recipients(office, urgent, deps) {
  const staff = deps.phi.listStaff ? await deps.phi.listStaff(office.id).catch(() => []) : [];
  const who = recipientsForEvents(office, urgent ? ['patient_text', 'emergency_call'] : ['patient_text'], staff);
  if (who) return who;
  const old = staffTextAlerts(office);
  return { texts: old.enabled ? old.to : [], emails: office.alerts_enabled && office.alert_email ? [office.alert_email] : [] };
}

async function send({ office, call, urgent, deps, texts = true, emails = true, skip = [] }) {
  const who = await recipients(office, urgent, deps);
  const w = wording(office, call, urgent, deps.env);
  const textsOn = deps.env.STAFF_TEXT_ALERTS === '1' && !!deps.staffSms;
  const jobs = [
    ...(texts && textsOn ? who.texts.filter((n) => !skip.includes(n)).map((to) => ['text_failed', () => deps.staffSms.send({ to, body: w.sms })]) : []),
    ...(emails && deps.alerter?.sendDigest ? who.emails.map((to) => ['email_failed', () => deps.alerter.sendDigest({ id: office.id, name: office.name, alert_email: to }, w.mail)]) : [])
  ];
  let sent = 0;
  await Promise.all(jobs.map(async ([kind, fn]) => {
    try { await within(fn(), SEND_MS); sent++; }
    catch (e) { log.warn('text alert failed', { office_id: office.id, error_code: e.code || e.name }); await report(deps, kind, { office, code: `patient_text_${e.code || e.name}` }); }
  }));
  return sent;
}

/** After a patient's text is saved. Never throws: the text itself is already in the dashboard. */
async function alertPatientText({ office, call, tier, triage, phone, deps, now = new Date() }) {
  try {
    if (tier) {
      const p = deps.notifier ? await deps.notifier.page(office, { kind: 'urgent_text', callId: call.retell_call_id, phone, tier }) : { reached: false };
      const first = !deps.opsStore || await deps.opsStore.leaseTextAlert(`${call.retell_call_id}#urgent${tier}`, { office_id: office.id }, now.getTime(), QUIET_MS);
      return { paged: p.reached, sent: first ? await send({ office, call, urgent: true, deps, skip: p.to || [] }) : 0 }; // the phones just paged already know
    }
    if (triage?.intent === 'ack') return { skipped: 'ack' };
    const night = inQuietHours(now, office.timezone);
    const key = call.retell_call_id;
    if (deps.opsStore && !(await deps.opsStore.leaseTextAlert(key, { office_id: office.id, retell_call_id: key }, now.getTime(), QUIET_MS))) {
      await deps.opsStore.setTextAlert(key, { due: 'all', due_at: now.toISOString() }); // told moments ago: follow up later if still waiting
      return { skipped: 'recent' };
    }
    if (night && deps.opsStore) await deps.opsStore.setTextAlert(key, { due: 'texts', due_at: now.toISOString() });
    return { sent: await send({ office, call, urgent: false, deps, texts: !night }), held: night || undefined };
  } catch (e) {
    log.warn('text alert failed', { office_id: office.id, error_code: e.code || e.name });
    await report(deps, 'text_failed', { office, code: `patient_text_${e.code || e.name}` });
    return { skipped: 'error' };
  }
}

/** Every 5 minutes: alerts that were held for the morning, or for texts that came in during the quiet 15 minutes. */
async function sweepTextAlerts({ deps, now = new Date() }) {
  const out = { sent: 0 };
  for (const row of await deps.opsStore.dueTextAlerts()) {
    try {
      const office = await deps.officeStore.getById(row.office_id);
      const call = await deps.phi.getCall(row.retell_call_id);
      if (!office || !call || call.follow_up_status !== 'open' || takenSince(call, row.due_at)) { await deps.opsStore.setTextAlert(row.sk, { due: null }); continue; }
      const night = inQuietHours(now, office.timezone);
      if (row.until > now.getTime() || (night && row.due === 'texts')) continue;
      if (!(await deps.opsStore.takeTextAlert(row.sk, row.due_at, { due: night ? 'texts' : null, until: now.getTime() + QUIET_MS }))) continue;
      out.sent += await send({ office, call, urgent: false, deps, texts: !night, emails: row.due === 'all' });
    } catch (e) { // one bad row must not hold up the others
      log.warn('text alert sweep failed', { office_id: row.office_id, error_code: e.code || e.name });
      await report(deps, 'text_failed', { officeId: row.office_id, code: `patient_text_${e.code || e.name}` });
    }
  }
  return out;
}

module.exports = { alertPatientText, sweepTextAlerts, wording };
