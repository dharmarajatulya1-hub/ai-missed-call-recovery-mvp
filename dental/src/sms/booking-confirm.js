/**
 * Booking confirmation text to the patient, right after the AI books a visit. BUILT, NOT ON.
 *
 * Nothing is sent unless ALL of these hold (same rules as src/sms/texting.js, plus a test-number gate):
 *   1. env SMS_SENDING=1 and a sender (TWILIO_*, SMS_FROM)               patient texting is OFF today
 *   2. the office switch ai_config.dental.texting.booking_confirmation    Svaraa admins only; off by default
 *   3. the call really booked (outcome 'booked', inbound) and has a start time
 *   4. until SMS_PATIENT_LIVE=1, and always for test/demo offices: only numbers in SMS_TEST_NUMBERS
 *      (comma-separated E.164 numbers of people who agreed to get test texts)
 *   5. not opted out, 8 AM to 9 PM office time, once per call
 * The text says only the office, day and time, and the office number. Never the visit reason or provider.
 */
const { toE164 } = require('../lib/phone');
const { texting, sendingOn, inQuietHours, officePhone, logSms } = require('./texting');
const log = require('../lib/log');
const { report } = require('../notify/ops');

const testNumbers = (env) => String(env.SMS_TEST_NUMBERS || '').split(',').map((x) => toE164(x.trim())).filter(Boolean);

function bookingTextBody(office, startIso) {
  const when = new Date(startIso).toLocaleString('en-US', { timeZone: office.timezone || 'America/New_York', weekday: 'long', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  return `${office.name}: You're booked for ${when}. To change it, call ${officePhone(office)}. Reply STOP to opt out.`;
}

async function maybeBookingText({ office, call, deps, now = new Date() }) {
  const { phi, sms, env = {} } = deps;
  if (!texting(office).booking_confirmation) return { skipped: 'office_off' };
  if (!sendingOn(env, sms)) return { skipped: 'sending_off' };
  if (!call || call.direction === 'outbound' || call.outcome !== 'booked') return { skipped: 'not_booked' };
  const phone = toE164(call.from_number);
  if (!phone || !/^\+1\d{10}$/.test(phone)) return { skipped: 'no_number' };
  if (env.SMS_PATIENT_LIVE !== '1' || office.test_office) {
    if (!testNumbers(env).includes(phone)) return { skipped: 'not_a_test_number' };
  }
  const detail = await phi.callDetail(call.retell_call_id);
  const booking = (detail.requests || []).filter((b) => b.start_time && b.status !== 'failed').at(-1);
  if (!booking) return { skipped: 'no_time' };
  if (await phi.isOptedOut(office.id, phone, 'sms')) { await logSms(phi, office, phone, 'booking_confirmation', 'blocked', now, { block_reason: 'opted_out' }); return { skipped: 'opted_out' }; }
  if (inQuietHours(now, office.timezone)) { await logSms(phi, office, phone, 'booking_confirmation', 'blocked', now, { block_reason: 'quiet_hours' }); return { skipped: 'quiet_hours' }; }
  if (phi.claimBookingText && !(await phi.claimBookingText(call.retell_call_id))) return { skipped: 'already_sent' };
  try {
    await sms.send({ to: phone, body: bookingTextBody(office, booking.start_time) });
  } catch (e) {
    log.warn('booking text failed', { office_id: office.id, error_code: e.code || e.name });
    await report(deps, 'text_failed', { office, code: `booking_${e.code || e.name}` });
    await logSms(phi, office, phone, 'booking_confirmation', 'failed', now, { retell_call_id: call.retell_call_id });
    return { skipped: 'send_failed' };
  }
  await logSms(phi, office, phone, 'booking_confirmation', 'sent', now, { retell_call_id: call.retell_call_id });
  log.info('booking text', { office_id: office.id });
  return { sent: true };
}

module.exports = { maybeBookingText, bookingTextBody };
