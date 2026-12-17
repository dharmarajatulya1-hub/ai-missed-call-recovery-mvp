/**
 * After-call text to the office's own staff (owner / front desk), not to patients.
 *
 * Separate from patient texting (src/sms/texting.js): it does NOT need SMS_SENDING=1, and turning it on
 * texts nobody but the numbers the office listed. Nothing is sent unless ALL of these hold:
 *   1. env STAFF_TEXT_ALERTS=1 and a staff sender (TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, STAFF_ALERT_FROM)
 *   2. the office turned it on: ai_config.dental.staff_text_alerts = { enabled: true, to: ['+1...'] }
 *      (set in the office record by a Svaraa admin; not in the settings page yet)
 *   3. the call was a real inbound call (not abandoned, not outreach), and this call wasn't texted already
 *
 * The text carries call details (caller name and number, reason, summary). That is PHI going to staff
 * phones by SMS, so the office opts in per number. Keep it short; the full call is in the dashboard.
 */
const { toE164 } = require('../lib/phone');
const log = require('../lib/log');
const { isSpamCall } = require('../lib/spam');

const MAX = 600; // ~4 SMS segments

function staffTextAlerts(office) {
  const s = office?.dental?.staff_text_alerts || {};
  const to = (Array.isArray(s.to) ? s.to : []).map((n) => toE164(n)).filter(Boolean);
  return { enabled: s.enabled === true && to.length > 0, to };
}

const pretty = (e164) => { const d = String(e164 || '').replace(/\D/g, '').slice(-10); return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : 'unknown number'; };

const OUTCOME = {
  booked: 'Booked', requested: 'Appointment request (please confirm)', pending_confirmation: 'Appointment request (please confirm)',
  message_taken: 'Message taken', callback_requested: 'Wants a call back', needs_review: 'Needs follow-up', transferred: 'Transferred to the team'
};

function staffAlertBody(office, call, dashboardUrl) {
  const lines = [];
  lines.push(`${office.name}: ${call.emergency_tier ? 'URGENT call' : 'New call'} handled by Svaraa`);
  lines.push(`Caller: ${call.caller_name ? `${call.caller_name}, ` : ''}${pretty(call.from_number)}`);
  const what = OUTCOME[call.outcome] || (call.follow_up_status === 'open' ? 'Needs follow-up' : 'Question answered');
  lines.push(`Result: ${what}${call.reason ? ` (${call.reason})` : ''}`);
  if (call.summary) lines.push(`Summary: ${call.summary}`);
  if (dashboardUrl) lines.push(`Details: ${dashboardUrl}`);
  const body = lines.join('\n');
  return body.length > MAX ? body.slice(0, MAX - 1) + '…' : body;
}

async function maybeStaffText({ office, call, deps }) {
  const { env = {}, staffSms, phi } = deps;
  if (env.STAFF_TEXT_ALERTS !== '1' || !staffSms) return { skipped: 'off' };
  const cfg = staffTextAlerts(office);
  if (!cfg.enabled) return { skipped: 'office_off' };
  if (!call || call.outcome === 'abandoned' || call.direction === 'outbound') return { skipped: 'not_inbound' };
  if (isSpamCall(call)) return { skipped: 'spam' };
  if (phi.claimStaffText && !(await phi.claimStaffText(call.retell_call_id))) return { skipped: 'already_sent' };
  // Prefer the public dashboard address (app.svaraa.co); DASHBOARD_URL is the raw function URL.
  const link = env.STAFF_ALERT_LINK || (env.DASHBOARD_URL ? `${env.DASHBOARD_URL.replace(/\/$/, '')}/app` : '');
  const body = staffAlertBody(office, call, link);
  let sent = 0;
  for (const to of cfg.to) {
    try { await staffSms.send({ to, body }); sent++; }
    catch (e) { log.warn('staff text failed', { office_id: office.id, error_code: e.code || e.name }); }
  }
  log.info('staff text', { office_id: office.id, sent });
  return { sent };
}

module.exports = { maybeStaffText, staffAlertBody, staffTextAlerts };
