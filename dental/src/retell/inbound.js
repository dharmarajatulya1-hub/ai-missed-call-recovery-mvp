/**
 * Retell inbound-call webhook (event: call_inbound).
 * Looks up the office by the dialed number and returns dynamic variables that
 * fill the shared prompt. Must answer within 10 s (Retell retries, then falls
 * back to the number's default agent), so this does one indexed lookup only.
 */
const { formatWeeklyHours, formatLocalDateTime, isOpen, suggestedWindows } = require('../lib/time');
const { toE164 } = require('../lib/phone');

const list = (v, fallback = 'Not provided') => (Array.isArray(v) && v.length ? v.join(', ') : (v || fallback));

function recordingLines(d) {
  if (d.recording_enabled === false) return { en: '', es: '' };
  return {
    en: 'This call may be recorded.',
    es: 'Esta llamada puede ser grabada.'
  };
}

/**
 * Last 4 digits of a real caller ID, so the agent can confirm "the number ending in 1240"
 * instead of collecting 10 digits. Empty for blocked/anonymous/non-US caller IDs.
 * The full number never goes into the prompt; tools fall back to call.from_number.
 */
// The exact callback question Ava asks, built here so the model never has to decide whether
// it has a caller ID or how to say the digits.
function callbackQuestion(last4) {
  return last4 ? `Is the number ending in ${last4.split(' ').join(', ')} the best one to reach you?` : 'What\'s the best number to reach you?';
}

function callerLast4(fromNumber) {
  const e164 = toE164(fromNumber);
  // Spaced so the voice reads digits ("3 5 2 4"), not "three thousand five hundred twenty-four".
  return e164 && /^\+1\d{10}$/.test(e164) ? e164.slice(-4).split('').join(' ') : '';
}

function buildDynamicVariables(office, now = new Date()) {
  const d = office.dental || {};
  const open = isOpen(office.business_hours, office.timezone, now);
  const rec = recordingLines(d);
  const onCall = d.on_call || {};
  const win = suggestedWindows(office.business_hours, office.timezone, now);
  const vars = {
    office_name: office.name,
    office_address: d.address || 'Not provided',
    ai_name: d.ai_name || 'Ava',
    timezone: office.timezone,
    current_datetime_local: formatLocalDateTime(now, office.timezone),
    open_now: open ? 'open' : 'closed',
    hours_weekly: formatWeeklyHours(office.business_hours),
    providers: list(d.providers),
    services: list(d.services),
    accepted_insurance: list(d.accepted_insurance, 'Not provided; take a message for insurance questions'),
    insurance_policy_notes: d.insurance_notes || 'None',
    new_patient_offer: d.new_patient_offer || 'None',
    payment_options: d.payment_options || 'Not provided',
    cancellation_policy: d.cancellation_policy || 'None',
    parking_notes: d.parking_notes || 'Not provided',
    suggested_times: win.first || 'None; ask which day works best',
    other_times: win.second || 'None; ask which day works best',
    booking_mode: office.booking_mode || 'request', // resolved from businesses.appointment_handling_enabled + booking_mode
    on_call_available: onCall.enabled && onCall.transfer_number ? 'yes' : 'no',
    emergency_policy: d.emergency_policy || 'Follow the triage tiers in your instructions.',
    approved_first_aid: list(d.approved_first_aid, 'None approved; do not give first-aid instructions'),
    faq: d.faq || 'None',
    recording_disclosure: rec.en,
    recording_disclosure_es: rec.es
  };
  // Retell dynamic variables must be strings.
  for (const k of Object.keys(vars)) vars[k] = String(vars[k] ?? '');
  return vars;
}

async function handleInbound(payload, { officeStore, env }) {
  const inbound = payload.call_inbound || {};
  const to = toE164(inbound.to_number);
  const office = to ? await officeStore.getByNumber(to) : null;
  if (!office || !office.active) {
    // Unknown number: let the default agent answer generically rather than reject.
    return { call_inbound: { dynamic_variables: { office_name: 'our office', ai_name: 'Ava', open_now: 'closed', caller_last4: callerLast4(inbound.from_number), callback_question: callbackQuestion(callerLast4(inbound.from_number)) } } };
  }
  const d = office.dental || {};
  const res = {
    call_inbound: {
      dynamic_variables: { ...buildDynamicVariables(office), caller_last4: callerLast4(inbound.from_number), callback_question: callbackQuestion(callerLast4(inbound.from_number)) },
      metadata: { office_id: office.id } // not PHI; echoed back on every event and tool call
    }
  };
  if (d.default_language === 'es' && env.RETELL_AGENT_ID_ES) res.call_inbound.override_agent_id = env.RETELL_AGENT_ID_ES;
  return res;
}

module.exports = { handleInbound, buildDynamicVariables, callerLast4, callbackQuestion };
