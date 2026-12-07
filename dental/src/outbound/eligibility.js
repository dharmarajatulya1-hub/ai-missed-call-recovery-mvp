/**
 * TCPA / consent gate for outbound reactivation calls and texts.
 * Every outbound attempt MUST pass checkOutreach() first; blocked attempts are
 * logged with the reason. Defaults are deliberately stricter than federal law
 * so one rule set works in strict states (FL, OK, MD: 8am–8pm and call caps).
 * This is engineering guardrails, not legal advice; have counsel review.
 *
 * Campaign classes:
 *   health care messages (HIPAA treatment / recall, no promotion):
 *     hygiene_recall, unscheduled_treatment, lapsed_patient
 *     -> need prior express consent (recorded grant with scope appointments_and_recall,
 *        or the office opts in to relying on a patient-provided number after counsel review)
 *   marketing (any offer, discount, new service push): promotion
 *     -> need prior express WRITTEN consent with scope marketing
 */
const { zonedParts } = require('../lib/time');
const { toE164 } = require('../lib/phone');

const HEALTHCARE_CAMPAIGNS = new Set(['hygiene_recall', 'unscheduled_treatment', 'lapsed_patient']);
const DEFAULT_RULES = {
  window_start: '09:00',      // recipient local time
  window_end: '20:00',
  allowed_days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat'],
  max_per_day: 1,             // across channels, per patient phone
  max_per_7_days: 3,
  rely_on_provided_number: false
};

function minutes(hhmm) { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; }

async function checkOutreach({ office, patient, channel, campaign, now = new Date(), phi, rules: overrides = {} }) {
  const rules = { ...DEFAULT_RULES, ...(office.dental?.outreach || {}), ...overrides };
  const phone = toE164(patient.phone);
  const block = (reason) => ({ allowed: false, reason });
  if (!phone) return block('invalid_phone');
  if (!['sms', 'voice'].includes(channel)) return block('invalid_channel');
  if (patient.has_upcoming_appointment) return block('already_scheduled');
  if (patient.inactive || patient.deceased) return block('inactive_patient');

  if (await phi.isOptedOut(office.id, phone, channel)) return block('opted_out');

  const isHealthcare = HEALTHCARE_CAMPAIGNS.has(campaign);
  if (isHealthcare) {
    const c = await phi.activeConsent(office.id, phone, channel, 'appointments_and_recall');
    const provided = rules.rely_on_provided_number && patient.phone_source === 'patient_provided';
    if (!c && !provided) return block('no_consent');
  } else {
    const c = await phi.activeConsent(office.id, phone, channel, 'marketing');
    if (!c || c.consent_type !== 'prior_express_written') return block('no_written_consent');
  }

  const tz = patient.timezone || office.timezone;
  const p = zonedParts(now, tz);
  const nowMin = p.hh * 60 + p.mm;
  if (!rules.allowed_days.includes(p.dow)) return block('quiet_day');
  if (nowMin < minutes(rules.window_start) || nowMin >= minutes(rules.window_end)) return block('quiet_hours');
  if ((office.dental?.outreach?.holidays || []).includes(`${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`)) return block('holiday');

  const dayAgo = new Date(now.getTime() - 24 * 3600 * 1000).toISOString();
  const weekAgo = new Date(now.getTime() - 7 * 24 * 3600 * 1000).toISOString();
  if (await phi.outreachCount(office.id, phone, dayAgo) >= rules.max_per_day) return block('daily_cap');
  if (await phi.outreachCount(office.id, phone, weekAgo) >= rules.max_per_7_days) return block('weekly_cap');

  return { allowed: true, phone };
}

/** STOP-style keywords (FCC list plus common variants and Spanish). */
const OPT_OUT_WORDS = ['stop', 'quit', 'end', 'revoke', 'opt out', 'optout', 'cancel', 'unsubscribe', 'stop all', 'stopall', 'alto', 'parar', 'cancelar'];

function isOptOutText(body) {
  const t = String(body || '').trim().toLowerCase().replace(/[.!]+$/, '');
  return OPT_OUT_WORDS.includes(t);
}

/** Apply an inbound SMS reply: STOP-type words revoke consent for all channels within the office. */
async function handleInboundSms({ office, from, body, phi }) {
  const phone = toE164(from);
  if (!phone) return { action: 'ignored' };
  if (isOptOutText(body)) {
    await phi.addOptOut(office.id, phone, 'all', 'sms_keyword');
    await phi.revokeConsent(office.id, phone, 'sms_keyword');
    return { action: 'opted_out', reply: `${office.name}: You're unsubscribed and won't get more messages. To get texts again, call the office.` };
  }
  if (/^help$/i.test(String(body).trim())) return { action: 'help', reply: `${office.name}: Call us at ${office.phone} for help. Reply STOP to opt out.` };
  return { action: 'forward_to_inbox' };
}

module.exports = { checkOutreach, isOptOutText, handleInboundSms, DEFAULT_RULES, HEALTHCARE_CAMPAIGNS };
