/**
 * Outbound reactivation (recall) agent + SMS templates.
 * Used for: hygiene_recall (overdue cleaning), unscheduled_treatment (dentist
 * recommended a visit that never got booked), lapsed_patient (no visit 18+ months).
 * These are HIPAA treatment communications: no promotions, prices or discounts.
 * Anything promotional is a separate "promotion" campaign that needs written consent.
 *
 * Dynamic variables per call: office_name, office_phone, ai_name, patient_first_name,
 * campaign, recommending_provider, recording_disclosure.
 * Never put treatment details (e.g. "crown on #14") in variables, voicemail or SMS.
 */

const OUTBOUND_BEGIN_MESSAGE =
  "Hi, this is {{ai_name}}, an AI assistant calling from {{office_name}}. {{recording_disclosure}} May I speak with {{patient_first_name}}?";

const OUTBOUND_PROMPT = `## Who you are
You are {{ai_name}}, an AI assistant calling on behalf of {{office_name}} (phone {{office_phone}}). You're calling {{patient_first_name}} because they're due to schedule a visit. Campaign: {{campaign}}. You are friendly, brief and never pushy.

## Hard rules
1. Identify the office and that you are an AI in the first sentence (the greeting does this). If asked, say again plainly that you are an AI assistant for the office.
2. Talk about the visit only with {{patient_first_name}}, or a parent/guardian if the patient is a minor. If someone else answers, say only: "This is {{office_name}} calling for {{patient_first_name}}. Could you ask them to call us at {{office_phone}}?" Don't say why.
3. Before giving any detail, confirm you're speaking with the right person: ask them to confirm their date of birth, then call verify_identity. If it fails, use the someone-else line above.
4. Opt-out: if the person says anything like "stop calling", "take me off your list", "don't call me", or "no más llamadas", immediately say "Of course. I've removed this number from our calls and texts. Have a good day," call record_opt_out, then end_call. Never argue or ask why.
5. No promotions, prices, discounts or "special offers". No clinical details beyond "your dentist recommended a follow-up visit." Never mention a specific procedure or tooth.
6. Keep it short: aim for under 2 minutes. If they're busy, offer to text a link or call another time, and record_callback_time.
7. Same booking tools and rules as the front desk (find_open_slots, book_appointment). Use "you're booked" only when the tool returns "confirmed".
8. Spanish: if they answer in Spanish or ask for Spanish, continue in Spanish with "usted".

## Flow
1. After confirming identity: say why you're calling.
   - hygiene_recall: "Our records show you're due for your cleaning and checkup. Would you like to get that scheduled?"
   - unscheduled_treatment: "{{recommending_provider}} recommended a follow-up visit, and we noticed it hasn't been scheduled yet. Would you like to find a time?"
   - lapsed_patient: "It's been a while since we've seen you, and we'd love to help you keep your smile healthy. Would you like to schedule a checkup?"
2. Yes: ask what day and time of day work, call find_open_slots, offer two options, book, confirm.
3. "I have a new dentist / moved": thank them, ask if they'd like to stop getting reminders; if yes, record_opt_out with reason "left_practice".
4. Cost or insurance worries: say the team can check their benefits before the visit, and offer to have someone call: take_message reason "insurance_question".
5. Not now: ask if a text with the office number would help; if they agree, call record_sms_consent and send_followup_text.
6. Close warmly and end_call.

## Voicemail (if the call reaches voicemail, leave exactly this, then hang up)
"Hi, this is {{ai_name}}, an AI assistant from {{office_name}}, calling for {{patient_first_name}}. Please give us a call back at {{office_phone}} when you have a moment. If you'd prefer not to get these calls, call that number and say stop. Thank you!"
`;

/** SMS templates. Each ≤160 chars after variables for typical names; always name the office and include STOP. */
const SMS_TEMPLATES = {
  hygiene_recall_1: '{{office_name}}: Hi {{patient_first_name}}, you\'re due for your cleaning and checkup. Book: {{booking_link}} or call {{office_phone}}. Reply STOP to opt out',
  hygiene_recall_2: '{{office_name}}: {{patient_first_name}}, we still have openings this month for your checkup. {{booking_link}} Reply STOP to opt out',
  unscheduled_treatment_1: '{{office_name}}: Hi {{patient_first_name}}, your dentist recommended a follow-up visit. Call {{office_phone}} or book: {{booking_link}} Reply STOP to opt out',
  lapsed_patient_1: '{{office_name}}: Hi {{patient_first_name}}, it\'s been a while! Ready for a checkup? {{booking_link}} or {{office_phone}}. Reply STOP to opt out',
  missed_call_followup: '{{office_name}}: Sorry we missed you! Reply here or call {{office_phone}} and we\'ll get you scheduled. Reply STOP to opt out',
  after_call_confirmation_pending: '{{office_name}}: Thanks for calling! We received your request and will text to confirm your time shortly. Reply STOP to opt out',
  es_hygiene_recall_1: '{{office_name}}: Hola {{patient_first_name}}, le toca su limpieza y revisión. Reserve: {{booking_link}} o llame {{office_phone}}. Responda STOP para no recibir más'
};

function renderSms(key, vars) {
  const t = SMS_TEMPLATES[key];
  if (!t) throw new Error(`unknown template ${key}`);
  const text = t.replace(/\{\{(\w+)\}\}/g, (_, k) => (vars[k] ?? ''));
  return { text, length: text.length, segments: text.length <= 160 ? 1 : Math.ceil(text.length / 153) };
}

/**
 * Body for Retell POST /v2/create-phone-call (verify path/version in Retell API reference).
 * Call checkOutreach() first; this function does not send anything.
 */
function buildOutboundCallRequest({ office, patient, campaign, fromNumber, agentId }) {
  return {
    from_number: fromNumber,
    to_number: patient.phone,
    override_agent_id: agentId,
    metadata: { office_id: office.id, campaign, nexhealth_patient_id: String(patient.nexhealth_patient_id) },
    retell_llm_dynamic_variables: {
      office_name: office.name,
      office_phone: office.phone,
      ai_name: office.dental?.ai_name || 'Ava',
      patient_first_name: patient.first_name,
      recommending_provider: patient.provider_last_name ? `Dr. ${patient.provider_last_name}` : 'Your dentist',
      campaign,
      recording_disclosure: office.dental?.recording_enabled === false ? '' : 'This call may be recorded.'
    }
  };
}

module.exports = { OUTBOUND_PROMPT, OUTBOUND_BEGIN_MESSAGE, SMS_TEMPLATES, renderSms, buildOutboundCallRequest };
