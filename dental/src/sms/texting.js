/**
 * Texting: missed-call text-back and appointment reminders. BUILT, NOT ON.
 *
 * Nothing is sent unless ALL of these hold:
 *   1. env SMS_SENDING=1                 (global switch; off until Svaraa turns texting on; A2P 10DLC is approved)
 *   2. a sender is configured            (TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, SMS_FROM)
 *   3. the office turned the feature on  (ai_config.dental.texting.{missed_call_textback|reminders} = true,
 *                                          Svaraa admins only, enforced in dashboard/api.js)
 *   4. the per-message checks pass       (not opted out, quiet hours, one text-back a day; reminders
 *                                          only to numbers that said yes on a call: record_sms_consent)
 * Every send or skip is logged with phi.addOutreach (channel 'sms').
 *
 * Messages carry no PHI beyond what the patient already knows: the office name, a call-back
 * number and, for reminders, the day and time. Never the reason, provider or patient name.
 */
const { toE164 } = require('../lib/phone');
const { isSpamCall } = require('../lib/spam');
const { zonedParts, localDate, zonedTimeToUtc } = require('../lib/time');
const log = require('../lib/log');
const { report } = require('../notify/ops');

const QUIET = { start: 8 * 60, end: 21 * 60 }; // 8 AM to 9 PM, recipient (office) local time

function texting(office) {
  const t = office?.dental?.texting || {};
  return { missed_call_textback: t.missed_call_textback === true, reminders: t.reminders === true, auto_reply: t.auto_reply === true,
    booking_confirmation: t.booking_confirmation === true };
}

function sendingOn(env = {}, sms) {
  return env.SMS_SENDING === '1' && !!sms;
}

function inQuietHours(now, tz) {
  const p = zonedParts(now, tz);
  const m = p.hh * 60 + p.mm;
  return m < QUIET.start || m >= QUIET.end;
}

function officePhone(office) {
  const n = toE164(office.dental?.outreach?.callback_number || office.phone);
  if (!n) return '';
  const d = n.slice(-10);
  return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;
}

const textBackBody = (office) =>
  `${office.name}: Sorry we missed your call. Call us back at ${officePhone(office)}, or reply here and the team will get back to you. Reply STOP to opt out.`;

function reminderBody(office, startIso) {
  const when = new Date(startIso).toLocaleString('en-US', { timeZone: office.timezone, weekday: 'long', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  return `${office.name}: Reminder of your appointment ${when}. To reschedule, call ${officePhone(office)}. Reply STOP to opt out.`;
}

async function logSms(phi, office, phone, campaign, status, now, extra = {}) {
  await phi.addOutreach({ office_id: office.id, campaign, phone_e164: phone, channel: 'sms', status, created_at: now.toISOString(), ...extra });
}

/**
 * After an inbound call that ended before the caller got help (outcome 'abandoned').
 * Returns { sent } or { skipped: reason }.
 */
async function maybeTextBack({ office, call, deps, now = new Date() }) {
  const { phi, sms, env } = deps;
  if (!texting(office).missed_call_textback) return { skipped: 'office_off' };
  if (!sendingOn(env, sms)) return { skipped: 'sending_off' };
  if (call.direction === 'outbound' || call.outcome !== 'abandoned') return { skipped: 'not_missed' };
  if (isSpamCall(call)) return { skipped: 'spam' };
  const phone = toE164(call.from_number);
  if (!phone || !/^\+1\d{10}$/.test(phone)) return { skipped: 'no_number' };
  if (await phi.isOptedOut(office.id, phone, 'sms')) { await logSms(phi, office, phone, 'missed_call', 'blocked', now, { block_reason: 'opted_out' }); return { skipped: 'opted_out' }; }
  if (inQuietHours(now, office.timezone)) { await logSms(phi, office, phone, 'missed_call', 'blocked', now, { block_reason: 'quiet_hours' }); return { skipped: 'quiet_hours' }; }
  if (await phi.outreachCount(office.id, phone, new Date(now.getTime() - 86400000).toISOString()) >= 1) return { skipped: 'already_texted' };
  await sms.send({ to: phone, body: textBackBody(office) });
  await logSms(phi, office, phone, 'missed_call', 'sent', now, { retell_call_id: call.retell_call_id || call.call_id });
  return { sent: true };
}

/**
 * Day-before reminders for one office (scheduled job). Live (NexHealth) offices only: the
 * appointment list comes from the PMS. Sends only to numbers with appointment-text consent.
 */
async function sendReminders({ office, deps, now = new Date() }) {
  const { phi, sms, env, nex } = deps;
  const out = { sent: 0, skipped: 0 };
  if (!texting(office).reminders || !sendingOn(env, sms) || !nex || office.booking_mode !== 'live') return { ...out, off: true };
  if (inQuietHours(now, office.timezone)) return { ...out, off: true, reason: 'quiet_hours' };
  const tomorrow = localDate(new Date(now.getTime() + 86400000), office.timezone);
  const start = zonedTimeToUtc(tomorrow, '00:00', office.timezone).toISOString();
  const end = new Date(new Date(start).getTime() + 86400000).toISOString();
  const n = office.dental?.nexhealth || {};
  const appts = await nex.listAppointmentsBetween({ subdomain: n.subdomain, location_id: n.location_id }, { start, end });
  for (const a of appts) {
    const phone = toE164(a.patient?.bio?.phone_number || a.patient?.phone_number);
    if (!phone) { out.skipped++; continue; }
    const block = await phi.isOptedOut(office.id, phone, 'sms') ? 'opted_out'
      : !(await phi.activeConsent(office.id, phone, 'sms', 'appointments')) ? 'no_consent'
        : await phi.outreachCount(office.id, phone, new Date(now.getTime() - 20 * 3600000).toISOString()) >= 1 ? 'already_texted' : null;
    if (block) { out.skipped++; if (block !== 'already_texted') await logSms(phi, office, phone, 'reminder', 'blocked', now, { block_reason: block }); continue; }
    try {
      await sms.send({ to: phone, body: reminderBody(office, a.start_time) });
      await logSms(phi, office, phone, 'reminder', 'sent', now);
      out.sent++;
    } catch (e) {
      log.warn('reminder send failed', { office_id: office.id, error_code: e.code || e.name });
      await report(deps, 'text_failed', { office, code: `reminder_${e.code || e.name}` });
      out.skipped++;
    }
  }
  return out;
}

async function runReminders({ deps, now = new Date() }) {
  const res = [];
  for (const { id } of await deps.officeStore.listDental()) {
    const office = await deps.officeStore.getById(id);
    if (office?.active) res.push({ office_id: id, ...(await sendReminders({ office, deps, now })) });
  }
  return res;
}

/** Twilio REST sender over fetch (no SDK). `from` (an office's own number on the same Twilio account) overrides SMS_FROM. */
function createTwilioSender({ accountSid, authToken, from, fetchImpl = globalThis.fetch }) {
  if (!accountSid || !authToken || !from) return null;
  return {
    async send({ to, body, from: fromOverride }) {
      const res = await fetchImpl(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(accountSid)}/Messages.json`, {
        method: 'POST',
        headers: { Authorization: 'Basic ' + Buffer.from(`${accountSid}:${authToken}`).toString('base64'), 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ To: to, From: fromOverride || from, Body: body }).toString()
      });
      if (!res.ok) { const e = new Error(`twilio ${res.status}`); e.code = 'sms_failed'; throw e; }
      return res.json();
    }
  };
}

function createMemorySender() {
  const sent = [];
  return { sent, async send(m) { sent.push(m); return { sid: `SM${sent.length}` }; } };
}

module.exports = { officePhone, logSms, maybeTextBack, sendReminders, runReminders, createTwilioSender, createMemorySender, textBackBody, reminderBody, texting, inQuietHours, sendingOn, QUIET };
