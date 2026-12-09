/**
 * Local preview of the calls dashboard with made-up calls (no PHI, no network).
 *   npm run demo:dashboard   then open http://localhost:8787/app
 * Runs the real webhook + tool code against in-memory mocks to create the calls.
 */
process.env.DENTAL_MOCKS = '1';
process.env.DENTAL_SKIP_SIGNATURE = '1';
process.env.DENTAL_SILENT = '1';
const http = require('node:http');
const { createApp } = require('../src/app');

const MAPLE = '6f1c2a7e-0000-4000-8000-000000000001';
const SONRISA = '6f1c2a7e-0000-4000-8000-000000000002';
const { route, deps } = createApp(process.env);
const post = (path, body) => route({ method: 'POST', path, headers: {}, rawBody: JSON.stringify(body) });
const minutesAgo = (m) => Date.now() - m * 60000;

async function fakeCall({ id, office, from, ago, mins = 3, tools = [], summary, transcript, language }) {
  const call = { call_id: id, from_number: from, to_number: '+15555550100', direction: 'inbound', metadata: { office_id: office } };
  await post('/retell/events', { event: 'call_started', call: { ...call, start_timestamp: minutesAgo(ago) } });
  for (const [name, args] of tools) await post(`/retell/tools/${name}`, { name, args, call });
  await post('/retell/events', { event: 'call_ended', call: { ...call, start_timestamp: minutesAgo(ago), end_timestamp: minutesAgo(ago) + mins * 60000, transcript } });
  await post('/retell/events', { event: 'call_analyzed', call: { ...call, call_analysis: { call_summary: summary, custom_analysis_data: { language } } } });
}

async function seed() {
  const T = 'Agent: Thanks for calling, this is Ava, the office\'s AI assistant. How can I help?\nUser: Hi, I need to book a cleaning.\n…';
  await fakeCall({ id: 'demo_1', office: SONRISA, from: '+15555550142', ago: 12, transcript: T, language: 'es',
    tools: [['book_appointment', { appointment_kind: 'hygiene_recall', patient_name: 'Rosa Diaz', is_new_patient: false, reason: 'cleaning', preferred_times: ['Tuesday morning', 'Thursday after 3pm'] }]],
    summary: 'Existing patient Rosa Diaz asked for a cleaning next week, prefers Tuesday morning or Thursday after 3pm. Spoke Spanish.' });
  await fakeCall({ id: 'demo_2', office: MAPLE, from: '+15555550187', ago: 47, mins: 4, transcript: T,
    tools: [['escalate_emergency', { tier: 2, summary: 'Son knocked out a front tooth at soccer practice', patient_name: 'Sam Lee', callback_number: '5555550187' }]],
    summary: 'Parent called after hours: 12-year-old knocked out a permanent front tooth. On-call dentist callback promised within 20 minutes.' });
  await fakeCall({ id: 'demo_3', office: MAPLE, from: '+15555550123', ago: 95, transcript: T,
    tools: [['lookup_patient', { first_name: 'Maria', last_name: 'Lopez', date_of_birth: '1986-04-12' }]],
    summary: 'Maria Lopez asked about parking and confirmed the office takes Delta Dental PPO. No follow-up needed.' });
  await fakeCall({ id: 'demo_4', office: SONRISA, from: '+15555550166', ago: 180, transcript: T,
    tools: [['take_message', { name: 'Kevin Park', callback_number: '5555550166', reason: 'insurance_question', note: 'Wants to know if MetLife covers night guards' }]],
    summary: 'Kevin Park asked whether his MetLife plan covers a night guard. Wants a call back.' });
  await fakeCall({ id: 'demo_5', office: SONRISA, from: '+15555550111', ago: 60 * 26, transcript: T,
    tools: [['book_appointment', { appointment_kind: 'new_patient_exam', new_patient: { first_name: 'Priya', last_name: 'Shah', date_of_birth: '1990-05-05', phone: '5555550111', insurance_carrier: 'Cigna' }, reason: 'new patient checkup', preferred_times: ['any weekday after 4pm'] }]],
    summary: 'New patient Priya Shah wants a first checkup, has Cigna, weekdays after 4pm.' });
  const c5 = await deps.phi.getCall('demo_5');
  await deps.phi.setFollowUp(c5.id, 'booked', '00000000-0000-4000-8000-00000000d000');
  for (const id of ['demo_3']) await deps.phi.upsertCall(id, { reason: 'Hours and insurance question', follow_up_status: 'none', outcome: 'info_only' });
  // Insurance tab: run the nightly check against the fictional schedule and 271s.
  await require('../src/eligibility/job').runVerification({ deps, now: new Date() });
}

// Outreach demo: one campaign from the audit's made-up Open Dental recall export, a tick of the dialer
// (fake Retell), and a few call results. No network.
async function seedOutreach() {
  const fs = require('node:fs'); const path = require('node:path');
  const { runOutreach } = require('../src/outbound/runner');
  const { importCsv } = require('../src/outbound/csv-import');
  const file = path.join(__dirname, '..', 'test', 'fixtures', 'opendental_recall_demo.csv');
  const { targets } = importCsv(fs.readFileSync(file, 'utf8'), { fileName: 'opendental_recall_demo.csv' });
  const c = await deps.campaigns.createCampaign({ office_id: MAPLE, name: 'Overdue cleanings · Dec', created_by: 'frontdesk@example.com',
    sources: [{ file: 'opendental_recall_demo.csv', vendor: 'Open Dental', report: 'Recall List', rows: targets.length, added: targets.length }],
    attestation: { text: 'demo', by: 'frontdesk@example.com', at: new Date().toISOString() }, channel: 'voice' });
  await deps.officeStore.updateSettings(MAPLE, { dental: { outreach: { channels: { voice: true, sms: false } } } });
  await deps.campaigns.addTargets(c.id, targets.map((t) => ({ ...t, source_file: 'opendental_recall_demo.csv' })));
  await deps.campaigns.setStatus(c.id, 'running', 'frontdesk@example.com');
  let n = 0;
  const env = { ...process.env, OUTREACH_ENABLED: '1', OUTREACH_LIVE: '1', RETELL_OUTBOUND_AGENT_ID: 'agent_demo', OUTREACH_MAX_PER_TICK: '6', OUTREACH_FROM_NUMBER: '+15555550100' };
  const placed = [];
  const d = { ...deps, env, retell: { async createPhoneCall(b) { placed.push(b); return { call_id: `demo_out_${++n}` }; } } };
  const noon = new Date(); noon.setUTCHours(17, 0, 0, 0); if (noon.getUTCDay() === 0) noon.setUTCDate(noon.getUTCDate() + 1);
  await runOutreach({ deps: d, now: noon });
  const results = [
    ['voicemail_reached', null], ['agent_hangup', ['book_appointment', { appointment_kind: 'hygiene_recall', patient_name: 'NAME', preferred_times: ['Saturday morning'] }]],
    ['dial_no_answer', null], ['agent_hangup', ['record_opt_out', { reason: 'left_practice' }]], ['agent_hangup', ['record_callback_time', { when: 'Thursday after 5pm' }]], ['voicemail_reached', null]
  ];
  for (let i = 0; i < placed.length; i++) {
    const b = placed[i]; const [reason, tool] = results[i % results.length];
    const call = { call_id: `demo_out_${i + 1}`, direction: 'outbound', from_number: b.from_number, to_number: b.to_number, metadata: b.metadata };
    if (tool) {
      const args = JSON.parse(JSON.stringify(tool[1]).replace('NAME', b.retell_llm_dynamic_variables.patient_first_name + ' Demo'));
      await post(`/retell/tools/${tool[0]}`, { name: tool[0], args, call });
    }
    await post('/retell/events', { event: 'call_ended', call: { ...call, disconnection_reason: reason, start_timestamp: minutesAgo(30 + i * 5), end_timestamp: minutesAgo(29 + i * 5), transcript: tool ? 'Agent: Hi, this is Ava, an AI assistant… User: Sure.' : '' } });
    if (tool) await post('/retell/events', { event: 'call_analyzed', call: { ...call, call_analysis: { call_summary: `Outreach call: ${tool[0].replace(/_/g, ' ')}.`, custom_analysis_data: {} } } });
  }
}

seed().then(seedOutreach).then(() => {
  const port = Number(process.env.PORT || 8787);
  http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', async () => {
      const out = await route({ method: req.method, path: req.url, headers: req.headers, rawBody: Buffer.concat(chunks).toString('utf8') });
      res.writeHead(out.status, out.headers); res.end(out.body);
    });
  }).listen(port, () => console.log(`Dashboard demo: http://localhost:${port}/app  (alerts that would be emailed: ${deps.alerter.alerts.length})`));
});
