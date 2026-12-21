const test = require('node:test');
const assert = require('node:assert');
const { makeApp, tool, signed, OFFICE, ES_OFFICE } = require('./helpers');
const { twilioSignature } = require('../src/sms/inbound');
const { createMemorySinks } = require('../src/store/sinks');
const { runHousekeeping, watched } = require('../src/jobs/housekeeping');
const { createMemoryTwilioVoice, createTwilioVoice } = require('../src/voice/twilio');

const NOW = '2027-01-12T15:00:00Z';
const at = (min) => new Date(Date.parse(NOW) + min * 60000);
const OPS = { OPS_ALERT_EMAIL: 'ops@example.com' };
const AI = '+15555550100'; const DESK = '+15555550111';
const VOICE = { TWILIO_AUTH_TOKEN: 'tw_secret', DASHBOARD_URL: 'https://app.example.test' };
const mails = (deps) => deps.alerter.digests.filter((d) => d.office_id === 'svaraa-ops');
const nx = (route, event, id) => route({ method: 'POST', path: '/nexhealth/webhook', headers: { 'x-svaraa-token': 'nx_token' },
  rawBody: JSON.stringify({ event_name: event, data: { appointment: { id } } }) });
const api = (route, method, path, body) => route({ method, path, headers: { authorization: 'Bearer dev' }, rawBody: body ? JSON.stringify(body) : '' })
  .then((r) => ({ status: r.status, json: JSON.parse(r.body) }));

/** Book as a caller would; the practice system answers only when the test says so. */
async function book(route, callId = 'call_1') {
  const p = await tool(route, 'lookup_patient', { first_name: 'Maria', last_name: 'Lopez', date_of_birth: '1986-04-12' }, { callId });
  const s = await tool(route, 'find_open_slots', { appointment_kind: 'hygiene_recall' }, { callId });
  return tool(route, 'book_appointment', { appointment_kind: 'hygiene_recall', slot_id: s.slots[0].slot_id, patient_ref: p.patient_ref }, { callId });
}
const slow = (o = {}) => makeApp({ ...o, env: { MOCK_INSERTION_DELAY_MS: '99999999', ...OPS, ...o.env }, waitForInsertionMs: 0 });

// ---------- Error alerts ----------
test('alerts: one email per problem per hour, with no patient details, and a code that cannot smuggle any', async () => {
  const { deps } = makeApp({ env: OPS });
  await deps.ops.report('tool_failed', { officeId: OFFICE, code: 'Maria Lopez +1 (555) 555-0123 <b>' });
  await deps.ops.report('tool_failed', { officeId: OFFICE, code: 'Maria Lopez +1 (555) 555-0123 <b>' });
  await deps.ops.report('tool_failed', { officeId: ES_OFFICE, code: 'x' });
  assert.equal(mails(deps).length, 2);
  assert.deepEqual(mails(deps)[0].to, ['ops@example.com']);
  assert.ok(!/<b>/.test(mails(deps)[0].html));
  assert.match(mails(deps)[0].subject, /Maple Grove/);
});

test('alerts: two servers reporting the same thing send one email', async () => {
  const { createOps } = require('../src/notify/ops');
  const { deps } = makeApp({ env: OPS });
  const other = createOps({ env: OPS, store: deps.opsStore, phi: deps.phi, officeStore: deps.officeStore, alerter: deps.alerter, now: deps.now });
  await Promise.all([deps.ops.report('job_failed', { code: 'x' }), other.report('job_failed', { code: 'x' })]);
  assert.equal(mails(deps).length, 1);
});

test('alerts: a failed send is kept and retried, then stops after 5 tries', async () => {
  const sinks = createMemorySinks(); let down = true; let tries = 0;
  const real = sinks.alerter.sendDigest;
  sinks.alerter.sendDigest = async (...a) => { tries++; if (down) throw new Error('down'); return real(...a); };
  const { deps } = makeApp({ env: OPS, sinks });
  await deps.ops.report('job_failed', { code: 'x' });
  await deps.ops.flush();
  down = false;
  await deps.ops.flush(); await deps.ops.flush();
  assert.equal(mails(deps).length, 1);
  down = true; tries = 0;
  await deps.ops.report('job_failed', { code: 'y' });
  for (let i = 0; i < 9; i++) await deps.ops.flush();
  assert.equal(tries, 6);
});

test('alerts: database down still emails, and never throws', async () => {
  const { deps } = makeApp({ env: OPS });
  deps.opsStore.claimAlert = async () => { throw new Error('ddb'); };
  await deps.ops.report('webhook_failed', { code: 'x' });
  assert.equal(mails(deps).length, 1);
});

test('alerts: without OPS_ALERT_EMAIL they go to the Svaraa admins on file; with nobody, nothing breaks', async () => {
  const a = makeApp({ env: { SVARAA_ADMIN_SUBS: 'dev-user' } });
  await a.deps.ops.report('job_failed', { code: 'x' });
  assert.deepEqual(mails(a.deps)[0].to, ['frontdesk@example.com']);
  const b = makeApp();
  await b.deps.ops.report('job_failed', { code: 'x' });
  assert.equal(mails(b.deps).length, 0);
});

test('alerts: a tool error waits until the caller has hung up', async () => {
  const { route, deps } = makeApp({ env: OPS });
  deps.nex.searchPatients = async () => { throw Object.assign(new Error('x'), { code: 'nexhealth_500' }); };
  const r = await tool(route, 'lookup_patient', { first_name: 'Maria', last_name: 'Lopez', date_of_birth: '1986-04-12' });
  assert.equal(r.ok, false);
  assert.equal(mails(deps).length, 0);
  await signed(route, '/retell/events', { event: 'call_ended', call: { call_id: 'call_1', metadata: { office_id: OFFICE }, from_number: '+15555550123' } });
  assert.equal(mails(deps).length, 1);
  assert.ok(!/Maria|Lopez|0123/.test(mails(deps)[0].html + mails(deps)[0].text + mails(deps)[0].subject));
});

test('alerts: broken calls alert, normal hang-ups do not', async () => {
  const { route, deps } = makeApp({ env: OPS });
  const end = (id, reason) => signed(route, '/retell/events', { event: 'call_ended', call: { call_id: id, metadata: { office_id: OFFICE }, disconnection_reason: reason } });
  await end('a', 'user_hangup'); await end('b', 'agent_hangup'); await end('c', 'dial_no_answer');
  assert.equal(mails(deps).length, 0);
  await end('d', 'error_llm_websocket_open');
  assert.equal(mails(deps).length, 1);
});

test('alerts: a webhook with a wrong signature alerts once a day; an unsigned probe never does', async () => {
  const { route, deps } = makeApp({ env: OPS });
  await route({ method: 'POST', path: '/retell/events', headers: {}, rawBody: '{}' });
  assert.equal(mails(deps).length, 0);
  for (let i = 0; i < 3; i++) await route({ method: 'POST', path: '/retell/events', headers: { 'x-retell-signature': 'v=1,d=bad' }, rawBody: '{}' });
  assert.equal(mails(deps).length, 1);
});

test('alerts: a job that throws, one that fails inside, and a nightly one that never ran', async () => {
  const { deps } = makeApp({ env: OPS });
  await assert.rejects(watched('verify', deps, async () => { throw new Error('boom'); }));
  await watched('digest', deps, async () => [{ office_id: OFFICE, error: 'x' }]);
  assert.equal(mails(deps).length, 2);
  await deps.opsStore.setJob('digest', { last_ok: at(-27 * 60).toISOString() });
  await runHousekeeping({ deps, now: at(0) });
  assert.ok(mails(deps).some((m) => /nightly/.test(m.subject)));
  const n = mails(deps).length;
  await deps.opsStore.setJob('digest', { last_ok: at(-100 * 60).toISOString() });
  await runHousekeeping({ deps, now: at(0) });
  assert.equal(mails(deps).length, n);
});

// ---------- Stuck bookings ----------
test('stuck: a booking with no answer is flagged after 15 minutes, once, and shows in the dashboard', async () => {
  const { route, deps } = slow();
  assert.equal((await book(route)).status, 'pending');
  await runHousekeeping({ deps, now: at(14) });
  assert.ok(!(await deps.phi.getCall('call_1')).booking_stuck_at);
  await runHousekeeping({ deps, now: at(16) });
  await runHousekeeping({ deps, now: at(21) });
  const c = await deps.phi.getCall('call_1');
  assert.ok(c.booking_stuck_at); assert.equal(c.follow_up_status, 'open');
  assert.equal(mails(deps).filter((m) => /stuck/.test(m.subject)).length, 1);
  const list = await api(route, 'GET', `/api/calls?office_id=${OFFICE}`);
  assert.equal(list.json.calls[0].booking_stuck, true);
  assert.equal((await api(route, 'GET', `/api/calls/${c.id}`)).json.call.booking_stuck, true);
});

test('stuck: a late yes settles the call and clears the flag', async () => {
  const { route, deps } = slow();
  await book(route);
  await runHousekeeping({ deps, now: at(16) });
  await nx(route, 'appointment_insertion.complete', deps.nex.appointments[0].id);
  const c = await deps.phi.getCall('call_1');
  assert.equal(c.outcome, 'booked'); assert.equal(c.booking_stuck_at, null); assert.equal(c.follow_up_status, 'booked');
});

test('stuck: a late yes never overrides what the staff did', async () => {
  const { route, deps } = slow();
  await book(route);
  const c = await deps.phi.getCall('call_1');
  await deps.phi.setFollowUp(c.id, 'closed', 'u', 'a@example.com');
  await runHousekeeping({ deps, now: at(16) });
  assert.equal((await deps.phi.getCall('call_1')).follow_up_status, 'closed');
  await nx(route, 'appointment_insertion.complete', deps.nex.appointments[0].id);
  assert.equal((await deps.phi.getCall('call_1')).follow_up_status, 'closed');
});

test('late no: the call becomes failed with one urgent message, even if NexHealth says it twice', async () => {
  const { route, deps } = slow();
  await book(route);
  const id = deps.nex.appointments[0].id;
  await nx(route, 'appointment_insertion.failed', id); await nx(route, 'appointment_insertion.failed', id);
  const c = await deps.phi.getCall('call_1');
  assert.equal(c.outcome, 'failed'); assert.equal(c.follow_up_status, 'open');
  assert.equal((await deps.phi.listMessages(OFFICE)).filter((m) => m.urgency === 'high').length, 1);
  assert.equal(mails(deps).length, 1);
});

test('booking error that is not a timeout leaves the call open for the team', async () => {
  const { route, deps } = slow();
  deps.nex.createAppointment = async () => { throw Object.assign(new Error('x'), { code: 'nexhealth_422' }); };
  assert.equal((await book(route)).ok, false);
  const c = await deps.phi.getCall('call_1');
  assert.equal(c.outcome, 'failed'); assert.equal(c.follow_up_status, 'open');
});

test('sandbox office: its bookings are never tracked, and its timeouts are not failures', async () => {
  const { route, deps } = slow({ env: { NEXHEALTH_KEY_MODE: 'sandbox' } });
  const o = await deps.officeStore.getById(OFFICE);
  await deps.officeStore.updateSettings(OFFICE, { dental: { nexhealth: { ...o.dental.nexhealth, sandbox: true } } });
  await book(route);
  await nx(route, 'appointment_insertion.timed_out', deps.nex.appointments[0].id);
  await runHousekeeping({ deps, now: at(30) });
  const c = await deps.phi.getCall('call_1');
  assert.equal(c.outcome, 'booked'); assert.ok(!c.booking_stuck_at); assert.equal(mails(deps).length, 0);
});

// ---------- Cleanup ----------
const oldCall = (deps, id, daysOld) => deps.phi.upsertCall(id, { office_id: OFFICE, direction: 'inbound', started_at: at(-daysOld * 1440).toISOString(),
  transcript: 'Agent: hi', recording_s3_key: `recordings/${OFFICE}/${id}.wav`, summary: 'Asked for a cleaning' });

test('cleanup: does nothing until it is set up AND the office picked a period AND a day has passed', async () => {
  const { route, deps } = makeApp({ env: OPS });
  await oldCall(deps, 'old', 200);
  await runHousekeeping({ deps, now: at(0) });
  assert.equal((await api(route, 'PUT', `/api/offices/${OFFICE}/retention`, { days: 90 })).status, 409);
  await deps.opsStore.setRetentionReady(true);
  await runHousekeeping({ deps, now: at(1) });
  assert.equal((await api(route, 'PUT', `/api/offices/${OFFICE}/retention`, { days: 90 })).status, 200);
  await runHousekeeping({ deps, now: at(60) });
  assert.equal(deps.recordings.expired.length, 0);
  assert.ok((await deps.phi.getCall('old')).transcript);
});

test('cleanup: removes only what is past the period, keeps the rest of the call, runs once a day', async () => {
  const { route, deps } = makeApp({ env: OPS });
  await oldCall(deps, 'old', 91.5); await oldCall(deps, 'edge', 88); await oldCall(deps, 'new', 1);
  await deps.opsStore.setRetentionReady(true);
  await api(route, 'PUT', `/api/offices/${OFFICE}/retention`, { days: 90 });
  await runHousekeeping({ deps, now: at(1441) });
  await runHousekeeping({ deps, now: at(1446) });
  assert.deepEqual(deps.recordings.expired, [`recordings/${OFFICE}/old.wav`]);
  const c = await deps.phi.getCall('old');
  assert.equal(c.transcript, null); assert.equal(c.recording_s3_key, null); assert.ok(c.recording_deleted_at); assert.equal(c.summary, 'Asked for a cleaning');
  assert.ok((await deps.phi.getCall('edge')).transcript); assert.ok((await deps.phi.getCall('new')).transcript);
  assert.equal((await api(route, 'GET', `/api/offices/${OFFICE}/retention`)).json.removed, 1);
});

test('cleanup: many calls across pages, and a failed one is retried the next day', async () => {
  const { deps } = makeApp({ env: OPS });
  for (let i = 0; i < 130; i++) await oldCall(deps, `c${i}`, 100 + i / 10);
  await deps.opsStore.setRetentionReady(true);
  await deps.opsStore.setRetention(OFFICE, { days: 90, starts_at: at(-1).toISOString() });
  const real = deps.recordings.expire; let failOnce = true;
  deps.recordings.expire = async (x) => { if (failOnce && x.key.endsWith('/c7.wav')) { failOnce = false; throw new Error('s3'); } return real(x); };
  await runHousekeeping({ deps, now: at(0) });
  assert.equal(deps.recordings.expired.length, 129);
  assert.ok((await deps.phi.getCall('c7')).transcript, 'transcript stays until its recording is gone');
  assert.equal(mails(deps).length, 1);
  await runHousekeeping({ deps, now: at(1441) });
  assert.equal(deps.recordings.expired.length, 130);
});

test('cleanup: bad periods are refused, and turning it off stops it', async () => {
  const { route, deps } = makeApp();
  await deps.opsStore.setRetentionReady(true);
  for (const days of [0, 29, 1.5, '90', 99999]) assert.equal((await api(route, 'PUT', `/api/offices/${OFFICE}/retention`, { days })).status, 400);
  await oldCall(deps, 'old', 200);
  await api(route, 'PUT', `/api/offices/${OFFICE}/retention`, { days: 90 });
  await api(route, 'PUT', `/api/offices/${OFFICE}/retention`, { days: null });
  await runHousekeeping({ deps, now: at(3000) });
  assert.ok((await deps.phi.getCall('old')).transcript);
});

test('cleanup: a role without "Manage users and security" cannot see or change it', async () => {
  const { route, deps } = makeApp({ staff: [{ id: 's', cognito_sub: 'dev-user', email: 'm@example.com', office_id: OFFICE, role: 'office_manager', active: true }] });
  await deps.opsStore.setRetentionReady(true);
  assert.equal((await api(route, 'GET', `/api/offices/${OFFICE}/retention`)).status, 403);
  assert.equal((await api(route, 'PUT', `/api/offices/${OFFICE}/retention`, { days: 90 })).status, 403);
});

// ---------- Pause ----------
async function pauseApp({ role, fail, env, clock = { t: at(0) } } = {}) {
  const tw = createMemoryTwilioVoice({ numbers: [AI], fail });
  const app = makeApp({ env: { ...VOICE, ...OPS, ...env }, twilioVoice: tw,
    ...(role ? { staff: [{ id: 's', cognito_sub: 'dev-user', email: 'p@example.com', office_id: OFFICE, role, active: true }] } : {}) });
  await app.deps.officeStore.updateSettings(OFFICE, { dental: { pause: { enabled: true, ai_number: AI }, staff_transfer: { enabled: true, number: DESK } } });
  return { ...app, tw, clock };
}
const PAUSE = `/api/offices/${OFFICE}/ai-pause`;
const voice = (route, params, path = '/twilio/voice', secret = 'tw_secret') => route({ method: 'POST', path,
  headers: { 'x-twilio-signature': twilioSignature(`https://app.example.test${path}`, params, secret) }, rawBody: new URLSearchParams(params).toString() });

test('pause: off by default, and only a Svaraa admin can set it up, for a line the office owns', async () => {
  const { route, deps } = makeApp({ env: VOICE });
  assert.equal((await api(route, 'GET', PAUSE)).json.available, false);
  assert.equal((await api(route, 'POST', PAUSE, { paused: true, duration: '1h' })).status, 409);
  await api(route, 'PUT', `/api/offices/${OFFICE}/settings`, { dental: { pause: { enabled: true, ai_number: AI } } });
  assert.ok(!(await deps.officeStore.getById(OFFICE)).dental.pause);
  const admin = makeApp({ env: { ...VOICE, SVARAA_ADMIN_SUBS: 'dev-user' } });
  const put = (n) => api(admin.route, 'PUT', `/api/offices/${OFFICE}/settings`, { dental: { pause: { enabled: true, ai_number: n } } });
  assert.equal((await put('+15555550200')).status, 400);
  assert.equal((await put(AI)).status, 200);
});

test('pause: takes the number off the trunk, URL first; resume puts it back', async () => {
  const { route, tw } = await pauseApp({ role: 'receptionist' });
  const r = await api(route, 'POST', PAUSE, { paused: true, duration: 'until_resumed' });
  assert.equal(r.status, 200); assert.equal(r.json.paused, true); assert.equal(r.json.number, DESK);
  assert.equal(tw.rows.get(AI).trunk_sid, null); assert.equal(tw.rows.get(AI).voice_url, 'https://app.example.test/twilio/voice');
  const order = tw.calls.map((c) => c[0]);
  assert.ok(order.indexOf('selfTest') < order.indexOf('setVoiceUrl') && order.indexOf('setVoiceUrl') < order.indexOf('detach'));
  const back = await api(route, 'POST', PAUSE, { paused: false });
  assert.equal(back.json.paused, false); assert.equal(tw.rows.get(AI).trunk_sid, 'TK1');
});

test('pause: the front desk cannot send calls to another number, and nobody can send them to an AI line', async () => {
  const a = await pauseApp({ role: 'receptionist' });
  assert.equal((await api(a.route, 'POST', PAUSE, { paused: true, duration: '1h', number: '+15555550999' })).status, 403);
  const b = await pauseApp();
  for (const n of [AI, '+15555550200']) assert.equal((await api(b.route, 'POST', PAUSE, { paused: true, duration: '1h', number: n })).json.error, 'number_is_ai_line');
  assert.equal((await api(b.route, 'POST', PAUSE, { paused: true, duration: '1h', number: '+15555550999' })).json.number, '+15555550999');
  const c = await pauseApp({ role: 'dentist' });
  assert.equal((await api(c.route, 'POST', PAUSE, { paused: true, duration: '1h' })).status, 403);
});

test('pause: if any step fails Ava stays on, and we are told', async () => {
  for (const step of ['selfTest', 'getNumber', 'setVoiceUrl', 'detach']) {
    const { route, deps, tw } = await pauseApp({ fail: [step] });
    const r = await api(route, 'POST', PAUSE, { paused: true, duration: '1h' });
    assert.equal(r.status, 502, step); assert.equal(r.json.paused, false, step);
    assert.equal(tw.rows.get(AI).trunk_sid, 'TK1', step);
    assert.equal(mails(deps).length, 1, step);
  }
});

test('pause: a failed undo is shown as unsure, and the 5-minute job repairs it', async () => {
  const { route, deps, tw } = await pauseApp({ fail: ['attach'] });
  const detach = tw.detach; tw.detach = async (...a) => { await detach(...a); throw new Error('timeout'); };
  const r = await api(route, 'POST', PAUSE, { paused: true, duration: '1h' });
  assert.equal(r.json.unsure, true); assert.equal(tw.rows.get(AI).trunk_sid, null);
  tw.failing.clear();
  await runHousekeeping({ deps, now: at(10) });
  assert.equal(tw.rows.get(AI).trunk_sid, 'TK1');
  assert.equal((await api(route, 'GET', PAUSE)).json.paused, false);
});

test('pause: Ava comes back by herself when time is up, and retries if Twilio is down', async () => {
  const { route, deps, tw } = await pauseApp();
  await api(route, 'POST', PAUSE, { paused: true, duration: '1h' });
  await runHousekeeping({ deps, now: at(55) });
  assert.equal(tw.rows.get(AI).trunk_sid, null);
  tw.failing.add('attach');
  await runHousekeeping({ deps, now: at(61) });
  assert.equal(tw.rows.get(AI).trunk_sid, null); assert.equal(mails(deps).length, 1);
  tw.failing.clear();
  await runHousekeeping({ deps, now: at(66) });
  assert.equal(tw.rows.get(AI).trunk_sid, 'TK1');
});

test('pause: "rest of today" ends at midnight in the office\'s own time zone', async () => {
  const { route } = await pauseApp();
  assert.equal((await api(route, 'POST', PAUSE, { paused: true, duration: 'today' })).json.until, '2027-01-13T05:00:00.000Z');
});

test('pause: someone puts the line back on Ava outside the dashboard: we are told', async () => {
  const { route, deps, tw } = await pauseApp();
  await api(route, 'POST', PAUSE, { paused: true, duration: 'until_resumed' });
  tw.rows.get(AI).trunk_sid = 'TK1';
  await runHousekeeping({ deps, now: at(5) });
  assert.ok(mails(deps).some((m) => /not routed/.test(m.subject)));
});

test('paused call: rings the office, shows as a call-back, closes when someone picks up', async () => {
  const { route, deps } = await pauseApp();
  await api(route, 'POST', PAUSE, { paused: true, duration: '1h' });
  const p = { CallSid: 'CA1', From: '+15555550123', To: AI };
  const r = await voice(route, p);
  assert.match(r.body, /<Number>\+15555550111<\/Number>/); assert.match(r.body, /callerId="\+15555550123"/);
  assert.equal((await deps.phi.getCall('twilio_CA1')).follow_up_status, 'open');
  await voice(route, { ...p, DialCallStatus: 'completed', DialCallDuration: '42' }, '/twilio/voice/after');
  const c = await deps.phi.getCall('twilio_CA1');
  assert.equal(c.outcome, 'transferred'); assert.equal(c.follow_up_status, 'none'); assert.equal(c.duration_seconds, 42);
});

test('paused call: nobody picks up -> spoken message, call-back stays open', async () => {
  const { route, deps } = await pauseApp();
  const p = { CallSid: 'CA2', From: '+15555550123', To: AI };
  await voice(route, p);
  const r = await voice(route, { ...p, DialCallStatus: 'no-answer' }, '/twilio/voice/after');
  assert.match(r.body, /call you back/); assert.match(r.body, /9 1 1/);
  assert.equal((await deps.phi.getCall('twilio_CA2')).follow_up_status, 'open');
});

test('paused call: an office phone that forwards back here does not ring in circles or count as answered', async () => {
  const { route, deps } = await pauseApp();
  const p = { CallSid: 'CA3', From: '+15555550123', To: AI };
  await voice(route, p);
  const loop = await voice(route, { ...p, CallSid: 'CA4' });
  assert.ok(!/<Dial/.test(loop.body)); assert.match(loop.body, /call you back/);
  await voice(route, { ...p, DialCallStatus: 'completed', DialCallDuration: '12' }, '/twilio/voice/after');
  assert.equal((await deps.phi.getCall('twilio_CA3')).follow_up_status, 'open');
  assert.equal(await deps.phi.getCall('twilio_CA4'), null);
});

test('paused call: a database failure still gives the caller the message, never an error', async () => {
  const { route, deps } = await pauseApp();
  deps.officeStore.getByNumber = async () => { throw new Error('ddb'); };
  const r = await voice(route, { CallSid: 'CA5', From: '+15555550123', To: AI });
  assert.equal(r.status, 200); assert.match(r.body, /<Say/);
});

test('voice endpoint: refuses a wrong signature', async () => {
  const { route } = await pauseApp();
  assert.equal((await voice(route, { CallSid: 'CA6', To: AI }, '/twilio/voice', 'wrong')).status, 401);
});

test('Twilio client: the self-test passes against our own endpoint and fails against anything else', async () => {
  const { route } = await pauseApp();
  const fetchImpl = async (url, o) => { const r = await route({ method: o.method, path: new URL(url).pathname, headers: o.headers, rawBody: o.body }); return { ok: r.status === 200, text: async () => r.body }; };
  const good = createTwilioVoice({ accountSid: 'AC1', authToken: 'tw_secret', fetchImpl });
  assert.equal(await good.selfTest('https://app.example.test/twilio/voice', AI), true);
  assert.equal(await createTwilioVoice({ accountSid: 'AC1', authToken: 'old', fetchImpl }).selfTest('https://app.example.test/twilio/voice', AI), false);
});

test('Twilio client: uses the documented calls', async () => {
  const seen = [];
  const fetchImpl = async (url, o) => { seen.push(`${o.method} ${url} ${o.body || ''}`.trim());
    return { ok: true, text: async () => (o.method === 'DELETE' ? '' : JSON.stringify({ incoming_phone_numbers: [{ sid: 'PN1', phone_number: AI, trunk_sid: 'TK9', voice_url: '' }] })) }; };
  const tw = createTwilioVoice({ accountSid: 'AC1', authToken: 't', fetchImpl });
  assert.deepEqual(await tw.getNumber(AI), { sid: 'PN1', trunk_sid: 'TK9', voice_url: '' });
  await tw.detach('TK9', 'PN1'); await tw.attach('TK9', 'PN1');
  assert.equal(seen[1], 'DELETE https://trunking.twilio.com/v1/Trunks/TK9/PhoneNumbers/PN1');
  assert.equal(seen[2], 'POST https://trunking.twilio.com/v1/Trunks/TK9/PhoneNumbers PhoneNumberSid=PN1');
});
