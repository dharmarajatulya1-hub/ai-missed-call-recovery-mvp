/**
 * Prints the JSON to create the Retell LLM + agent (inbound and outbound).
 *   PUBLIC_BASE_URL=https://dental-api.example.com npm run print-agent
 * Paste into the Retell dashboard or POST to the Retell API (create-retell-llm,
 * create-agent). Field names follow Retell's API reference; double-check them
 * against the current docs before creating.
 */
const { buildPrompt, BEGIN_MESSAGE, toolDefinitions } = require('../src/prompts/receptionist');
const LIVE = process.env.RETELL_LIVE_BOOKING === '1';
const { OUTBOUND_PROMPT, OUTBOUND_BEGIN_MESSAGE } = require('../src/prompts/reactivation');

const base = process.env.PUBLIC_BASE_URL || 'https://YOUR-DENTAL-API';
const tools = toolDefinitions(base, { live: LIVE });
const pick = (names) => tools.filter((t) => names.includes(t.name));
const custom = (name, description, properties, required) => ({ type: 'custom', name, description, url: `${base}/retell/tools/${name}`, speak_during_execution: false, speak_after_execution: true, timeout_ms: 8000, parameters: { type: 'object', properties, required } });

const inboundLlm = {
  model: 'gpt-4.1',              // pick per latency/cost; test Claude Haiku/GPT-5 mini too
  model_temperature: 0.2,
  general_prompt: buildPrompt({ live: LIVE }),
  begin_message: BEGIN_MESSAGE,
  general_tools: tools
};
const outboundLlm = {
  model: 'gpt-4.1',
  model_temperature: 0.2,
  general_prompt: OUTBOUND_PROMPT,
  begin_message: OUTBOUND_BEGIN_MESSAGE,
  general_tools: [
    custom('verify_identity', 'Confirm the patient by date of birth.', { date_of_birth: { type: 'string', description: 'YYYY-MM-DD' } }, ['date_of_birth']),
    custom('record_opt_out', 'Stop all calls and texts to this number.', { reason: { type: 'string', enum: ['verbal', 'left_practice'] } }, []),
    custom('record_callback_time', 'Patient asked to be called another time.', { when: { type: 'string' } }, ['when']),
    ...pick(['find_open_slots', 'book_appointment', 'take_message', 'record_sms_consent', 'end_call'])
  ]
};
const agentCommon = {
  webhook_url: `${base}/retell/events`,
  language: 'multi',             // English + Spanish; VERIFY the exact value in Retell docs
  voice_id: 'CHOOSE_A_BILINGUAL_VOICE',
  enable_backchannel: true,
  // HIPAA hygiene (confirm option names in the dashboard): PII redaction on, short data retention.
  post_call_analysis_data: [
    { type: 'enum', name: 'intent', description: 'Main reason for the call', choices: ['new_patient', 'existing_booking', 'reschedule_cancel', 'insurance', 'emergency', 'billing', 'records', 'spam', 'other'] },
    { type: 'enum', name: 'language', description: 'Language the caller mostly used', choices: ['en', 'es', 'other'] }
  ]
};

console.log(JSON.stringify({
  inbound: { retell_llm: inboundLlm, agent: { agent_name: 'Svaraa Dental Inbound', ...agentCommon } },
  outbound: { retell_llm: outboundLlm, agent: { agent_name: 'Svaraa Dental Reactivation', ...agentCommon, voicemail_message: 'see OUTBOUND_PROMPT voicemail section' } },
  phone_number: { inbound_webhook_url: `${base}/retell/inbound` }
}, null, 2));
