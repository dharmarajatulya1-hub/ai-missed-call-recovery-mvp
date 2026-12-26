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
// DEMO_AS=demo-lisa (office manager), demo-amanda (front desk), demo-michaellee (dentist) opens the demo as that person.
let demoAs = 'dev-user';
const { route, deps } = createApp(process.env, { verifyToken: async (t) => (t === 'dev' ? { sub: demoAs } : null) });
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

// A month of made-up call history at Maple Grove so the Command Center and Reports have shape. Fictional people only.
async function seedHistory() {
  let x = 7; const rnd = () => ((x = (x * 16807) % 2147483647) / 2147483647);
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  const FIRST = ['Ava', 'Ben', 'Chloe', 'Dev', 'Elena', 'Femi', 'Grace', 'Hiro', 'Isla', 'Jonah', 'Kira', 'Liam', 'Maya', 'Noah', 'Omar', 'Pia', 'Quinn', 'Rosa', 'Sam', 'Tara'];
  const LAST = ['Adler', 'Brooks', 'Chen', 'Diaz', 'Evans', 'Fox', 'Gill', 'Hart', 'Ito', 'Jones', 'Khan', 'Lowe', 'Moss', 'Nash', 'Ortiz', 'Park', 'Reed', 'Stone', 'Tran', 'Vale'];
  const KINDS = [
    [24, { outcome: 'booked', follow_up_status: 'none', reason: 'Existing patient: Cleaning / checkup', intent: 'book' }],
    [12, { outcome: 'booked', follow_up_status: 'none', reason: 'New patient: New patient exam', intent: 'new_patient' }],
    [14, { outcome: 'requested', follow_up_status: 'booked', reason: 'Existing patient: Consultation', intent: 'book' }],
    [6, { outcome: 'requested', follow_up_status: 'open', reason: 'New patient: New patient exam', intent: 'new_patient' }],
    [8, { outcome: 'rescheduled', follow_up_status: 'none', reason: 'Moved a cleaning', intent: 'reschedule_cancel' }],
    [4, { outcome: 'cancelled', follow_up_status: 'none', reason: 'Cancelled a visit', intent: 'reschedule_cancel' }],
    [16, { outcome: 'info_only', follow_up_status: 'none', reason: 'Hours and parking', intent: 'question' }],
    [9, { outcome: 'info_only', follow_up_status: 'none', reason: 'Insurance question', intent: 'insurance' }],
    [6, { outcome: 'transferred', follow_up_status: 'none', reason: 'Billing question', intent: 'billing' }],
    [5, { outcome: 'message_taken', follow_up_status: 'called_back', reason: 'Message: records request', intent: 'message' }],
    [7, { outcome: 'abandoned', follow_up_status: 'none', reason: null, intent: null }],
    [3, { outcome: 'needs_review', follow_up_status: 'closed', reason: 'Tooth pain', intent: 'emergency', emergency_tier: 3 }]
  ];
  const total = KINDS.reduce((s, k) => s + k[0], 0);
  const HOURS = [7, 8, 8, 9, 9, 9, 10, 10, 10, 11, 11, 12, 13, 14, 14, 15, 15, 16, 16, 17, 18, 19, 20, 21];
  for (let i = 0; i < 150; i++) {
    let r = rnd() * total; const kind = KINDS.find((k) => (r -= k[0]) < 0)[1];
    const d = new Date(); d.setDate(d.getDate() - 1 - Math.floor(rnd() * 29)); d.setHours(pick(HOURS), Math.floor(rnd() * 60), 0, 0);
    await deps.phi.upsertCall(`hist_${i}`, {
      office_id: MAPLE, direction: rnd() < 0.12 && kind.outcome === 'booked' ? 'outbound' : 'inbound', started_at: d.toISOString(),
      duration_seconds: kind.outcome === 'abandoned' ? 8 + Math.floor(rnd() * 20) : 60 + Math.floor(rnd() * 260),
      caller_name: `${pick(FIRST)} ${pick(LAST)}`, from_number: `+1555555${String(1000 + i).slice(-4)}`,
      sentiment: pick(['positive', 'positive', 'neutral', 'neutral', 'negative']), language: rnd() < 0.1 ? 'es' : 'en',
      summary: 'Made-up demo call.', ...kind
    });
  }
}

// Made-up team for Settings > Users (fictional people, example.com addresses).
async function seedTeam() {
  const people = [['Lisa Chen', 'lisa@example.com', 'office_manager'], ['Amanda Ruiz', 'amanda@example.com', 'receptionist'],
    ['Rachel Ortiz', 'rachel@example.com', 'receptionist'], ['Dr. Michael Lee', 'michael.lee@example.com', 'dentist'],
    ['Former billing contractor', 'billing@example.com', 'billing_staff', false]];
  for (const [name, email, role, active = true] of people) {
    const sub = `demo-${email.split('@')[0].replace(/\W/g, '')}`;
    await deps.phi.addStaff({ id: sub, cognito_sub: sub, email, name, role, office_id: MAPLE, active });
  }
}

// Made-up lab cases: fictional patients and labs, and a one-line PDF.
async function seedLab() {
  const day = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
  // One step per few milliseconds, so messages keep their order.
  const api = async (method, path, body, token = 'dev') => (await new Promise((r) => setTimeout(r, 5)), JSON.parse((await route({ method, path, headers: token ? { authorization: `Bearer ${token}` } : {}, rawBody: body ? JSON.stringify(body) : '' })).body));
  const open = (f) => api('POST', '/api/lab/cases', { office_id: MAPLE, sample: true, ...f }).then((r) => r.case);
  const base = (c) => `/api/lab/cases/${MAPLE}/${c.id}`;
  const lab = { lab_name: 'Example Dental Lab', lab_email: 'cases@example.com', lab_phone: '(555) 555-0190' };
  const a = await open({ ...lab, patient_name: 'Sample Patient One', item: 'Crown', teeth: '#14', shade: 'A2', due_date: day(6), instructions: 'Full zirconia. Light contact with #13. Please call before changing the shade.' });
  const pdf = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 400 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj 4 0 obj<</Length 58>>stream\nBT /F1 18 Tf 40 100 Td (Sample chart, not a patient) Tj ET\nendstream endobj 5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\ntrailer<</Root 1 0 R>>');
  await api('POST', `${base(a)}/files`, { name: 'Sample chart.pdf', data: pdf.toString('base64') });
  await api('POST', `${base(a)}/messages`, { text: 'Chart attached. Is the 6 days enough?' });
  const link = await api('POST', `${base(a)}/share`, {});
  const { session } = await api('POST', '/api/lab-share/open', { token: link.token, code: link.code }, null);
  await api('POST', '/api/lab-share/status', { status: 'in_progress' }, session);
  await api('POST', '/api/lab-share/messages', { text: 'Yes. Can you confirm the margin on the distal side? The photo is a little dark there.' }, session);
  const b = await open({ ...lab, patient_name: 'Sample Patient Two', item: 'Night guard', teeth: 'Upper', due_date: day(-2) });
  await api('POST', `${base(b)}/status`, { status: 'sent' });
  await open({ patient_name: 'Sample Patient Three', lab_name: 'Placeholder Ceramics', item: 'Bridge', teeth: '#18 to #20', shade: 'B1', due_date: day(12) });
  const done = await open({ ...lab, patient_name: 'Sample Patient Four', item: 'Veneer', teeth: '#8', shade: 'A1', due_date: day(-9) });
  await api('POST', `${base(done)}/status`, { status: 'done' });
}

seed().then(seedOutreach).then(seedHistory).then(seedTeam).then(seedLab).then(() => {
  demoAs = process.env.DEMO_AS || demoAs;
  const port = Number(process.env.PORT || 8787);
  http.createServer((req, res) => {
    const file = req.url.startsWith('/demo-files/') && deps.labFiles.objects.get(decodeURIComponent(req.url.slice('/demo-files/'.length)));
    if (file) { res.writeHead(200, { 'content-type': file.type, 'x-content-type-options': 'nosniff' }); res.end(file.body); return; }
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', async () => {
      const out = await route({ method: req.method, path: req.url, headers: req.headers, rawBody: Buffer.concat(chunks).toString('utf8') });
      res.writeHead(out.status, out.headers); res.end(out.body);
    });
  }).listen(port, () => console.log(`Dashboard demo: http://localhost:${port}/app  (alerts that would be emailed: ${deps.alerter.alerts.length})`));
});
