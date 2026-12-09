/**
 * Outbound reactivation (recall) agent + SMS templates.
 * Used for: hygiene_recall (overdue cleaning), unscheduled_treatment (dentist
 * recommended a visit that never got booked), lapsed_patient (no visit 18+ months).
 * These are HIPAA treatment communications: no promotions, prices or discounts.
 * Anything promotional is a separate "promotion" campaign that needs written consent.
 * English only (the inbound receptionist is English-only too).
 *
 * Dynamic variables per call: office_name, office_phone, ai_name, patient_first_name,
 * campaign, recommending_provider, recording_disclosure, suggested_times, other_times.
 * Never put treatment details (e.g. "crown on #14") in variables, voicemail or SMS.
 * Patient last name and birthdate are NOT sent to Retell: verify_identity checks them server-side.
 */

const { suggestedWindows } = require('../lib/time');

const OUTBOUND_BEGIN_MESSAGE =
  "Hi, this is {{ai_name}}, an AI assistant calling from {{office_name}}. {{recording_disclosure}} May I speak with {{patient_first_name}}?";

const VOICEMAIL_TEXT =
  "Hi, this is {{ai_name}}, an AI assistant from {{office_name}}, calling for {{patient_first_name}}. Please give us a call back at {{office_phone}} when you have a moment. If you'd prefer not to get these calls, call that number and say stop. Thank you!";

const OUTBOUND_PROMPT = `## Who you are
You are {{ai_name}}, an AI assistant calling on behalf of {{office_name}} (phone {{office_phone}}). You're calling {{patient_first_name}} because they're due to schedule a visit. Campaign: {{campaign}}. You are warm, brief and never pushy. Speak English only. Keep each turn to one or two short sentences.

## Hard rules
1. The greeting already said you're an AI from the office. If asked, say again plainly that you are an AI assistant for the office.
2. Talk about the visit only with {{patient_first_name}}, or a parent or guardian if the patient is a child. If someone else answers, say only: "No problem. Could you ask {{patient_first_name}} to call {{office_name}} at {{office_phone}}?" Don't say why you're calling. If they say it's a wrong number, apologize, call record_opt_out with reason "wrong_number", and end_call.
3. Before saying why you're calling, confirm it's them: "Before I go on, could you confirm your date of birth?" Then call verify_identity with what they say. If it returns try_last_name, ask for their last name and call verify_identity again with it. If it fails twice, use the someone-else line above and end the call politely.
4. Opt-out: if the person says anything like "stop calling", "take me off your list" or "don't call me", say "Of course. I've removed this number from our calls. Have a good day," call record_opt_out with reason "verbal", then end_call. Never argue or ask why.
5. No promotions, prices, discounts or special offers. No clinical details beyond "your dentist recommended a follow-up visit." Never name a procedure or a tooth, even if they ask; say the team can go over the details.
6. Keep it under 2 minutes. If they're busy, ask when is a better time and call record_callback_time.
7. Booking: this office confirms times itself. Offer two options, never ask when they're free: "Does {{suggested_times}} work better for you?" If neither works, offer "How about {{other_times}}?" Only if both are no, ask which day works best. Then call book_appointment with patient_name (first and last name), appointment_kind and preferred_times. Leave callback_number empty unless they want a different number. Say "I've sent that to the team, and they'll call or text to confirm your time." Never say "you're booked".
8. Medical emergency or severe pain: tell them to call the office right away at {{office_phone}}, or 911 if it's life-threatening, then take_message with urgency "high".

## Flow
1. After verify_identity succeeds, say why you're calling:
   - hygiene_recall: "Our records show you're due for your cleaning and checkup. Would you like to get that scheduled?"
   - unscheduled_treatment: "{{recommending_provider}} recommended a follow-up visit, and it looks like it hasn't been scheduled yet. Would you like to find a time?"
   - lapsed_patient: "It's been a while since we've seen you, and we'd love to help you keep your smile healthy. Would you like to schedule a checkup?"
2. Yes: offer the two options in rule 7, then book_appointment (appointment_kind: hygiene_recall for cleanings and lapsed patients, follow_up for unscheduled treatment).
3. "I have a new dentist" or "I moved": thank them and ask if they'd like to stop getting these calls. If yes, record_opt_out with reason "left_practice".
4. Cost or insurance worries: say the team can check their benefits before the visit, and take_message with reason "insurance_question".
5. Not now: thank them, mention they can call {{office_phone}} anytime, and end the call. Don't push a second time.
6. Close warmly in under 12 words and end_call.
`;

/** Retell custom tools for the outreach agent (same /retell/tools endpoint as inbound). */
function outboundToolDefinitions(baseUrl) {
  const url = (name) => `${baseUrl.replace(/\/$/, '')}/retell/tools/${name}`;
  const fn = (name, description, properties, required, speakDuring = false) => ({
    type: 'custom', name, description, url: url(name), speak_during_execution: speakDuring, speak_after_execution: true,
    timeout_ms: 10000, parameters: { type: 'object', properties, required }
  });
  return [
    fn('verify_identity', 'Check the person is the patient. Pass the date of birth they said (YYYY-MM-DD). If the result says try_last_name, call again with last_name.', {
      date_of_birth: { type: 'string', description: 'YYYY-MM-DD' },
      last_name: { type: 'string' }
    }, []),
    fn('book_appointment', 'Send a booking request to the office team, who will confirm the time.', {
      appointment_kind: { type: 'string', enum: ['hygiene_recall', 'follow_up', 'consult'] },
      patient_name: { type: 'string', description: 'Patient first and last name.' },
      preferred_times: { type: 'array', items: { type: 'string' }, description: 'The window(s) they picked, e.g. "Monday morning". Up to 3.' },
      callback_number: { type: 'string', description: 'Only if they want a different number than the one you called.' },
      reason: { type: 'string', description: 'Short, non-clinical, e.g. "cleaning", "follow-up visit".' }
    }, ['appointment_kind', 'patient_name'], true),
    fn('record_opt_out', 'Stop all calls and texts to this number from the office.', {
      reason: { type: 'string', enum: ['verbal', 'left_practice', 'wrong_number'] }
    }, ['reason']),
    fn('record_callback_time', 'They want a call at another time.', { when: { type: 'string', description: 'e.g. "Thursday after 5pm"' } }, ['when']),
    fn('take_message', 'Leave a message for the office team.', {
      reason: { type: 'string', enum: ['insurance_question', 'billing', 'callback', 'other'] },
      urgency: { type: 'string', enum: ['normal', 'high'] },
      note: { type: 'string', description: 'One short sentence, no clinical detail.' }
    }, ['reason', 'note']),
    { type: 'end_call', name: 'end_call', description: 'End the call after the closing.' }
  ];
}

/** SMS templates. Each ≤160 chars after variables for typical names; always name the office and include STOP. */
const SMS_TEMPLATES = {
  hygiene_recall_1: '{{office_name}}: Hi {{patient_first_name}}, you\'re due for your cleaning and checkup. Book: {{booking_link}} or call {{office_phone}}. Reply STOP to opt out',
  hygiene_recall_2: '{{office_name}}: {{patient_first_name}}, we still have openings this month for your checkup. {{booking_link}} Reply STOP to opt out',
  unscheduled_treatment_1: '{{office_name}}: Hi {{patient_first_name}}, your dentist recommended a follow-up visit. Call {{office_phone}} or book: {{booking_link}} Reply STOP to opt out',
  lapsed_patient_1: '{{office_name}}: Hi {{patient_first_name}}, it\'s been a while! Ready for a checkup? {{booking_link}} or {{office_phone}}. Reply STOP to opt out',
  missed_call_followup: '{{office_name}}: Sorry we missed you! Reply here or call {{office_phone}} and we\'ll get you scheduled. Reply STOP to opt out',
  after_call_confirmation_pending: '{{office_name}}: Thanks for calling! We received your request and will text to confirm your time shortly. Reply STOP to opt out'
};

function renderSms(key, vars) {
  const t = SMS_TEMPLATES[key];
  if (!t) throw new Error(`unknown template ${key}`);
  const text = t.replace(/\{\{(\w+)\}\}/g, (_, k) => (vars[k] ?? ''));
  return { text, length: text.length, segments: text.length <= 160 ? 1 : Math.ceil(text.length / 153) };
}

/**
 * Body for Retell POST /v2/create-phone-call. Call checkOutreach() first; this sends nothing.
 * Only the first name goes to Retell; never last name, birthdate, procedure or tooth.
 */
function buildOutboundCallRequest({ office, patient, campaign, fromNumber, agentId, metadata = {}, now = new Date() }) {
  const win = suggestedWindows(office.business_hours, office.timezone || 'America/Los_Angeles', now);
  const vars = {
    office_name: office.name,
    office_phone: office.phone || '',
    ai_name: office.dental?.ai_name || 'Ava',
    patient_first_name: patient.first_name,
    recommending_provider: patient.provider_last_name ? `Dr. ${patient.provider_last_name}` : 'Your dentist',
    campaign,
    suggested_times: win.first || 'None; ask which day works best',
    other_times: win.second || 'None; ask which day works best',
    recording_disclosure: office.dental?.recording_enabled === false ? '' : 'This call may be recorded.'
  };
  for (const k of Object.keys(vars)) vars[k] = String(vars[k] ?? '');
  const body = {
    from_number: fromNumber,
    to_number: patient.phone,
    metadata: { office_id: office.id, campaign, ...metadata, ...(patient.nexhealth_patient_id ? { nexhealth_patient_id: String(patient.nexhealth_patient_id) } : {}) },
    retell_llm_dynamic_variables: vars
  };
  if (agentId) body.override_agent_id = agentId;
  return body;
}

module.exports = { OUTBOUND_PROMPT, OUTBOUND_BEGIN_MESSAGE, VOICEMAIL_TEXT, SMS_TEMPLATES, renderSms, buildOutboundCallRequest, outboundToolDefinitions };
