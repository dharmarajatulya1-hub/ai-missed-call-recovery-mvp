/**
 * Create or update the Svaraa Dental inbound agent in Retell, and optionally buy
 * one test number pointed at it. Idempotent: ids are kept in .retell-state.json.
 *
 *   RETELL_API_KEY=... PUBLIC_BASE_URL=https://<lambda url> node scripts/retell-setup.js
 *   ... BUY_NUMBER_AREA_CODE=919 node scripts/retell-setup.js     # buys one US number (~$2/mo)
 *
 * A second, live-booking agent for ONE number (e.g. the sandbox demo line), leaving every other
 * number on the request-mode agent:
 *   RETELL_LIVE_BOOKING=1 RETELL_STATE_FILE=.retell-state-live.json RETELL_PHONE_NUMBER=+17077020520 \
 *   RETELL_AGENT_NAME="Svaraa Dental Inbound (live demo)" RETELL_SKIP_OUTBOUND=1 node scripts/retell-setup.js
 *   Undo: re-run the plain command (default state file), which points that number back.
 *
 * Also creates/updates the outbound reactivation agent (state.outbound_agent_id); RETELL_SKIP_OUTBOUND=1 skips it.
 * Needs network access to api.retellai.com (run it on your machine).
 */
const fs = require('node:fs');
const path = require('node:path');
const { buildPrompt, BEGIN_MESSAGE, toolDefinitions } = require('../src/prompts/receptionist');
const { OUTBOUND_PROMPT, OUTBOUND_BEGIN_MESSAGE, VOICEMAIL_TEXT, outboundToolDefinitions } = require('../src/prompts/reactivation');
// Live booking (PMS) prompt + tools only when an office needs it; request mode stays under the 4k-token surcharge.
const LIVE = process.env.RETELL_LIVE_BOOKING === '1';

// Shown as "What happened" on the dashboard and in staff texts: write it like a front-desk note.
const CALL_SUMMARY_PROMPT = 'Write a 1-2 sentence note for the dental front desk. Say who called (patient, or e.g. "Mom" for a parent calling for a child), '
  + 'the patient\'s name, and exactly what they need in the caller\'s own dental words (e.g. "retie", "power chain", "braces off", "lost retainer", "cleaning", "broken bracket"), '
  + 'not generic words like "follow-up appointment". Then the preferred day/time, new or existing patient, and anything the team must do (call back, verify insurance, urgent). '
  + 'Note whether a request was sent and if the caller agreed to texts. No filler like "the user" or "the agent successfully".';

const KEY = process.env.RETELL_API_KEY;
const BASE = (process.env.PUBLIC_BASE_URL || '').replace(/\/$/, '');
if (!KEY || !BASE) { console.error('Set RETELL_API_KEY and PUBLIC_BASE_URL'); process.exit(1); }
const STATE = path.resolve(path.join(__dirname, '..'), process.env.RETELL_STATE_FILE || '.retell-state.json');
const state = fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, 'utf8')) : {};
// Bind this one existing number (it must already be in Retell). Never buys a number.
if (process.env.RETELL_PHONE_NUMBER) state.phone_number = process.env.RETELL_PHONE_NUMBER;
const save = () => fs.writeFileSync(STATE, JSON.stringify(state, null, 2));

async function api(method, route, body) {
  const res = await fetch(`https://api.retellai.com${route}`, {
    method, headers: { Authorization: `Bearer ${KEY}`, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${route} -> ${res.status} ${text.slice(0, 500)}`);
  return text ? JSON.parse(text) : {};
}

const llmBody = {
  model_config: { type: 'cascading', primary: { model: process.env.RETELL_MODEL || 'gpt-6.1-terra' }, temperature: 0.2 },
  start_speaker: 'agent',
  begin_message: BEGIN_MESSAGE,
  general_prompt: buildPrompt({ live: LIVE }),
  general_tools: toolDefinitions(BASE, { live: LIVE }),
  default_dynamic_variables: { office_name: 'our office', ai_name: 'Ava', open_now: 'closed', booking_mode: 'request', suggested_times: 'None; ask which day works best', other_times: 'None; ask which day works best', recording_disclosure: '' }
};

const agentBody = (llmId) => ({
  agent_name: process.env.RETELL_AGENT_NAME || 'Svaraa Dental Inbound (test)',
  response_engine: { type: 'retell-llm', llm_id: llmId },
  voice_id: process.env.RETELL_VOICE_ID || 'retell-Cimo',
  language: 'en-US', // English only: STT stays English so names (e.g. Rooprai, Cheema) aren't heard as Spanish
  // Phone audio often echoes the agent's own words back ("Thanks… for…"). At the
  // default (1) a single echoed word cuts the greeting off. 0.6 needs a few real
  // words to interrupt, so callers can still barge in.
  interruption_sensitivity: Number(process.env.RETELL_INTERRUPTION_SENSITIVITY || 0.6),
  // Wait a little longer before answering, and adapt to slow or hesitant callers (Dec 11 demo: Ava
  // answered a caller thinking out loud after 0.7 s). 0.5 felt sluggish in phone tests (3.3 s median gap).
  responsiveness: Number(process.env.RETELL_RESPONSIVENESS || 0.8),
  enable_dynamic_responsiveness: process.env.RETELL_DYNAMIC_RESPONSIVENESS !== "0",
  denoising_mode: process.env.RETELL_DENOISING || 'noise-cancellation',
  // Help speech-to-text hear dental and orthodontic shorthand (Dec 11 demo: "retie").
  boosted_keywords: ['retie', 're-tie', 'power chain', 'C-chain', 'E-chain', 'brackets', 'bracket', 'braces', 'debond', 'deband',
    'Invisalign', 'aligners', 'ClearCorrect', 'retainer', 'expander', 'elastics', 'spacers', 'separators', 'archwire',
    'orthodontist', 'orthodontic', 'cleaning', 'crown', 'filling', 'root canal', 'extraction', 'Denti-Cal', 'Delta Dental'],
  // Call limits. A receptionist call is 2-5 min; cap runaway calls (stuck line,
  // robocaller, someone who never hangs up) so they can't burn an hour of minutes.
  max_call_duration_ms: Number(process.env.RETELL_MAX_CALL_MS || 600000),          // 10 min
  end_call_after_silence_ms: Number(process.env.RETELL_SILENCE_HANGUP_MS || 30000), // 30 s of dead air
  reminder_trigger_ms: Number(process.env.RETELL_REMINDER_MS || 10000),             // nudge after 10 s quiet
  reminder_max_count: Number(process.env.RETELL_REMINDER_COUNT || 2),
  webhook_url: `${BASE}/retell/events`,
  webhook_events: ['call_started', 'call_ended', 'call_analyzed'],
  // HIPAA: Retell keeps its copy only briefly (ours lives encrypted in AWS), and its
  // recording/log URLs are signed and expire, so a leaked URL stops working.
  // 'everything' (not 'everything_except_pii') because the dashboard needs the caller's
  // name and callback number from the webhook; Retell is covered by its BAA.
  data_storage_setting: 'everything',
  data_storage_retention_days: Number(process.env.RETELL_RETENTION_DAYS || 7),
  opt_in_signed_url: true,
  signed_url_expiration_ms: Number(process.env.RETELL_SIGNED_URL_MS || 3600000), // 1 h; we copy the recording at call end
  post_call_analysis_data: [
    { type: 'system-presets', name: 'call_summary', description: CALL_SUMMARY_PROMPT },
    { type: 'system-presets', name: 'user_sentiment' },
    { type: 'enum', name: 'intent', description: 'Main reason for the call', choices: ['new_patient', 'existing_booking', 'reschedule_cancel', 'insurance', 'emergency', 'billing', 'records', 'spam', 'other'] },
    { type: 'enum', name: 'language', description: 'Language the caller mostly used', choices: ['en', 'es', 'other'] }
  ]
});

// ---------- Outreach (reactivation) agent: outbound only, never bound to inbound ----------
const outboundLlmBody = {
  model_config: { type: 'cascading', primary: { model: process.env.RETELL_MODEL || 'gpt-6.1-terra' }, temperature: 0.2 },
  start_speaker: 'agent',
  // Wait for the callee's "Hello?" before the greeting, so it isn't spoken over a ringback or lost.
  begin_after_user_silence_ms: 1500,
  begin_message: OUTBOUND_BEGIN_MESSAGE,
  general_prompt: OUTBOUND_PROMPT,
  general_tools: outboundToolDefinitions(BASE),
  default_dynamic_variables: { office_name: 'our office', ai_name: 'Ava', patient_first_name: 'there', office_phone: '', campaign: 'hygiene_recall', recommending_provider: 'Your dentist', recording_disclosure: '', suggested_times: 'None; ask which day works best', other_times: 'None; ask which day works best' }
};
const outboundAgentBody = (llmId) => {
  const base = agentBody(llmId);
  return {
    ...base,
    agent_name: 'Svaraa Dental Outreach (test)',
    max_call_duration_ms: Number(process.env.RETELL_OUTBOUND_MAX_CALL_MS || 300000), // 5 min; outreach calls aim for under 2
    // Voicemail: leave the fixed, PHI-free message (office, first name, call-back number) and hang up.
    voicemail_option: { action: { type: 'static_text', text: VOICEMAIL_TEXT } },
    post_call_analysis_data: [
      { type: 'system-presets', name: 'call_summary' },
      { type: 'system-presets', name: 'user_sentiment' },
      { type: 'enum', name: 'reactivation_result', description: 'What happened on this outreach call',
        choices: ['wants_appointment', 'callback_later', 'not_interested', 'left_practice', 'wrong_person', 'opted_out', 'voicemail', 'no_conversation'] }
    ]
  };
};

(async () => {
  if (state.llm_id) await api('PATCH', `/update-retell-llm/${state.llm_id}`, llmBody);
  else { state.llm_id = (await api('POST', '/create-retell-llm', llmBody)).llm_id; save(); }
  console.log('LLM', state.llm_id);

  if (state.agent_id) await api('PATCH', `/update-agent/${state.agent_id}`, agentBody(state.llm_id));
  else { state.agent_id = (await api('POST', '/create-agent', agentBody(state.llm_id))).agent_id; save(); }
  console.log('Agent', state.agent_id);

  const phoneBody = { inbound_agents: [{ agent_id: state.agent_id, weight: 1 }], inbound_webhook_url: `${BASE}/retell/inbound`, nickname: process.env.RETELL_PHONE_NICKNAME || 'Svaraa Dental test' };
  if (state.phone_number) {
    await api('PATCH', `/update-phone-number/${encodeURIComponent(state.phone_number)}`, phoneBody);
  } else if (process.env.BUY_NUMBER_AREA_CODE) {
    const num = await api('POST', '/create-phone-number', { ...phoneBody, area_code: Number(process.env.BUY_NUMBER_AREA_CODE) });
    state.phone_number = num.phone_number; save();
  }
  console.log('Phone', state.phone_number || '(none; set BUY_NUMBER_AREA_CODE to buy one)');

  if (process.env.RETELL_SKIP_OUTBOUND !== '1') {
    if (state.outbound_llm_id) await api('PATCH', `/update-retell-llm/${state.outbound_llm_id}`, outboundLlmBody);
    else { state.outbound_llm_id = (await api('POST', '/create-retell-llm', outboundLlmBody)).llm_id; save(); }
    if (state.outbound_agent_id) await api('PATCH', `/update-agent/${state.outbound_agent_id}`, outboundAgentBody(state.outbound_llm_id));
    else { state.outbound_agent_id = (await api('POST', '/create-agent', outboundAgentBody(state.outbound_llm_id))).agent_id; save(); }
    console.log('Outreach agent', state.outbound_agent_id, '(set as RETELL_OUTBOUND_AGENT_ID; calls use it via override_agent_id)');
  }
  console.log(JSON.stringify(state));
})().catch((e) => { console.error(e.message); process.exit(1); });
