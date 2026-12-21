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
  await app.deps.opsStore.setJob('housekeeping', { last_ok: NOW });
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
  assert.equal((await api(route, 'GET', PAUSE)).json.paused, false, 'the dashboard follows what is true');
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
  assert.deepEqual(await tw.getNumber(AI), { sid: 'PN1', trunk_sid: 'TK9', voice_url: '', voice_app_sid: null });
  await tw.detach('TK9', 'PN1'); await tw.attach('TK9', 'PN1');
  assert.equal(seen[1], 'DELETE https://trunking.twilio.com/v1/Trunks/TK9/PhoneNumbers/PN1');
  assert.equal(seen[2], 'POST https://trunking.twilio.com/v1/Trunks/TK9/PhoneNumbers PhoneNumberSid=PN1');
});

// ---------- Found in review ----------
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('pause and resume at the same moment: what the dashboard says is always what the line does', async () => {
  for (let i = 0; i < 60; i++) {
    const { route, deps, tw } = await pauseApp();
    for (const k of ['getNumber', 'setVoiceUrl', 'detach', 'attach', 'selfTest']) { const f = tw[k]; tw[k] = async (...a) => { await wait(Math.random()); const r = await f(...a); await wait(Math.random()); return r; }; }
    const a = api(route, 'POST', PAUSE, { paused: true, duration: '1h' });
    await wait(Math.random() * 10);
    const b = api(route, 'POST', PAUSE, i % 2 ? { paused: false } : { paused: true, duration: 'today' });
    const [ra, rb] = await Promise.all([a, b]);
    const s = await deps.opsStore.getPause(OFFICE);
    assert.equal(!!s?.paused, tw.rows.get(AI).trunk_sid === null, `run ${i}`);
    assert.ok([200, 409].includes(ra.status) && [200, 409].includes(rb.status)); assert.equal(mails(deps).length, 0);
  }
});

test('pause: a server that died halfway frees the lock, and the 5-minute job puts Ava back', async () => {
  const { route, deps, tw } = await pauseApp();
  await deps.opsStore.leasePause(OFFICE, 'dead', 50);
  await deps.opsStore.setPause(OFFICE, { paused: true, phase: 'pausing', trunk_sid: 'TK1', number_sid: 'PN0', ai_number: AI });
  tw.rows.get(AI).trunk_sid = null;
  assert.equal((await api(route, 'POST', PAUSE, { paused: false })).json.error, 'busy');
  await wait(60);
  await runHousekeeping({ deps, now: at(5) });
  assert.equal(tw.rows.get(AI).trunk_sid, 'TK1'); assert.equal((await api(route, 'GET', PAUSE)).json.paused, false);
});

test('pause: Ava off the line while the dashboard says she is on gets repaired, or shown as unsure', async () => {
  const { route, deps, tw } = await pauseApp();
  await api(route, 'POST', PAUSE, { paused: true, duration: '1h' }); await api(route, 'POST', PAUSE, { paused: false });
  tw.rows.get(AI).trunk_sid = null;
  await runHousekeeping({ deps, now: at(5) });
  assert.equal(tw.rows.get(AI).trunk_sid, 'TK1'); assert.equal(mails(deps).length, 1);
  const b = await pauseApp(); // never paused from here: we don't know which trunk she was on
  b.tw.rows.get(AI).trunk_sid = null;
  await runHousekeeping({ deps: b.deps, now: at(5) });
  assert.equal((await api(b.route, 'GET', PAUSE)).json.unsure, true);
  b.tw.rows.get(AI).trunk_sid = 'TK1';
  await runHousekeeping({ deps: b.deps, now: at(10) });
  assert.equal((await api(b.route, 'GET', PAUSE)).json.unsure, false);
});

test('pause: a timed pause is refused when the job that ends it is not running', async () => {
  const { route, deps } = await pauseApp();
  await deps.opsStore.setJob('housekeeping', { last_ok: at(-30).toISOString() });
  assert.equal((await api(route, 'GET', PAUSE)).json.timers, false);
  assert.equal((await api(route, 'POST', PAUSE, { paused: true, duration: '1h' })).json.error, 'timer_off');
  assert.equal((await api(route, 'POST', PAUSE, { paused: true, duration: 'until_resumed' })).status, 200);
});

test('pause: someone extends it just as the timer runs out: the extension wins', async () => {
  const { route, deps, tw } = await pauseApp();
  await api(route, 'POST', PAUSE, { paused: true, duration: '1h' });
  const real = deps.opsStore.leasePause; let once = true;
  deps.opsStore.leasePause = async (...a) => { if (once) { once = false; await deps.opsStore.setPause(OFFICE, { until: null }); } return real(...a); };
  await runHousekeeping({ deps, now: at(61) });
  assert.equal(tw.rows.get(AI).trunk_sid, null); assert.equal((await api(route, 'GET', PAUSE)).json.paused, true);
});

test('paused call: a forward that comes back under the office\'s own number still leaves a call-back', async () => {
  for (const From of [DESK, AI]) {
    const { route, deps } = await pauseApp();
    const p = { CallSid: 'CA1', From: '+15555550123', To: AI };
    await voice(route, p);
    assert.ok(!/<Dial/.test((await voice(route, { CallSid: 'CA2', From, To: AI })).body));
    await voice(route, { ...p, DialCallStatus: 'completed', DialCallDuration: '18' }, '/twilio/voice/after');
    assert.equal((await deps.phi.getCall('twilio_CA1')).follow_up_status, 'open');
  }
});

test('paused call: hidden numbers do not block each other, and are not promised a call back', async () => {
  for (const From of ['anonymous', '+266696687']) {
    const { route, deps } = await pauseApp();
    assert.match((await voice(route, { CallSid: 'CA1', From, To: AI })).body, /<Dial/);
    assert.match((await voice(route, { CallSid: 'CA2', From, To: AI })).body, /<Dial/);
    await voice(route, { CallSid: 'CA1', From, To: AI, DialCallStatus: 'completed', DialCallDuration: '60' }, '/twilio/voice/after');
    assert.equal((await deps.phi.getCall('twilio_CA1')).follow_up_status, 'none');
    const r = await voice(route, { CallSid: 'CA2', From, To: AI, DialCallStatus: 'no-answer' }, '/twilio/voice/after');
    assert.ok(!/call you back at this number/.test(r.body)); assert.match(r.body, /call us again/);
  }
});

test('paused call and tools: database down and email slow never keeps the caller waiting', async () => {
  const { route, deps } = await pauseApp();
  deps.opsStore.claimAlert = async () => { throw new Error('ddb'); };
  deps.officeStore.getByNumber = async () => { throw new Error('ddb'); };
  let sent = 0; deps.alerter.sendDigest = async () => { sent++; await wait(3000); return true; };
  const t = Date.now();
  assert.match((await voice(route, { CallSid: 'CA5', From: '+15555550123', To: AI })).body, /<Say/);
  assert.ok(Date.now() - t < 1000); assert.equal(sent, 0);
  await deps.ops.flush(); assert.equal(sent, 1);
});

test('two visits on one call: the first yes does not hide the second', async () => {
  const { route, deps } = slow();
  await book(route); await book(route);
  const [a, b] = deps.nex.appointments.map((x) => x.id);
  await runHousekeeping({ deps, now: at(16) });
  await nx(route, 'appointment_insertion.complete', a);
  let c = await deps.phi.getCall('call_1');
  assert.ok(c.booking_stuck_at); assert.equal(c.follow_up_status, 'open'); assert.equal(c.outcome, 'pending_confirmation');
  await nx(route, 'appointment_insertion.complete', b);
  c = await deps.phi.getCall('call_1');
  assert.equal(c.booking_stuck_at, null); assert.equal(c.follow_up_status, 'booked'); assert.equal(c.outcome, 'booked');
});

test('a late yes keeps the call open when a message or an unanswered text is waiting', async () => {
  const a = slow();
  await tool(a.route, 'take_message', { name: 'Maria Lopez', callback_number: '5555550123', reason: 'billing', note: 'About my bill' });
  await book(a.route);
  await nx(a.route, 'appointment_insertion.complete', a.deps.nex.appointments[0].id);
  assert.equal((await a.deps.phi.getCall('call_1')).outcome, 'booked'); assert.equal((await a.deps.phi.getCall('call_1')).follow_up_status, 'open');
  const b = slow();
  await book(b.route); await b.deps.phi.upsertCall('call_1', { last_text_at: at(3).toISOString() });
  await nx(b.route, 'appointment_insertion.complete', b.deps.nex.appointments[0].id);
  assert.equal((await b.deps.phi.getCall('call_1')).follow_up_status, 'open');
});

test('no, then yes: the "please book it" note is taken back; if staff already acted they are warned', async () => {
  const a = slow(); await book(a.route); let id = a.deps.nex.appointments[0].id;
  await nx(a.route, 'appointment_insertion.timed_out', id); await nx(a.route, 'appointment_insertion.complete', id);
  let c = await a.deps.phi.getCall('call_1');
  assert.equal(c.outcome, 'booked'); assert.equal(c.follow_up_status, 'booked');
  assert.equal((await a.deps.phi.listMessages(OFFICE)).filter((m) => m.status === 'new').length, 0);
  const b = slow(); await book(b.route); id = b.deps.nex.appointments[0].id;
  await nx(b.route, 'appointment_insertion.timed_out', id);
  c = await b.deps.phi.getCall('call_1'); await b.deps.phi.setFollowUp(c.id, 'booked', 'u', 'a@example.com');
  await nx(b.route, 'appointment_insertion.complete', id);
  assert.equal((await b.deps.phi.getCall('call_1')).follow_up_status, 'open');
  assert.ok((await b.deps.phi.listMessages(OFFICE)).some((m) => /remove the double/.test(m.note)));
});

test('yes, then no: the visit stays, one note asks a person to check', async () => {
  const { route, deps } = slow(); await book(route); const id = deps.nex.appointments[0].id;
  await nx(route, 'appointment_insertion.complete', id);
  await nx(route, 'appointment_insertion.failed', id); await nx(route, 'appointment_insertion.failed', id);
  const c = await deps.phi.getCall('call_1');
  assert.equal(c.outcome, 'booked'); assert.equal(c.follow_up_status, 'open');
  assert.equal((await deps.phi.listMessages(OFFICE)).filter((m) => /reported a problem/.test(m.note)).length, 1);
});

async function changeApp(o = {}) {
  const app = slow(o);
  const cur = await app.deps.officeStore.getById(OFFICE);
  await app.deps.officeStore.updateSettings(OFFICE, { dental: { booking_rules: { self_cancel: true, self_reschedule: true, change_min_hours: 0 }, ...(o.sandbox ? { nexhealth: { ...cur.dental.nexhealth, sandbox: true } } : {}) } });
  app.deps.nex.updateAppointment = async () => ({});
  app.cancel = async (callId) => {
    await app.deps.phi.upsertCall(callId, { office_id: OFFICE, from_number: '+15555550123' });
    await app.deps.phi.putRef(callId, 'appt_1', { appointment_id: 777, start_time: at(7200).toISOString(), end_time: at(7230).toISOString() });
    return tool(app.route, 'change_appointment', { action: 'cancel', appointment_ref: 'appt_1' }, { callId });
  };
  return app;
}

test('the same cancel failing twice reaches the team twice', async () => {
  const { route, deps, cancel } = await changeApp();
  assert.equal((await cancel('c1')).status, 'cancelled'); await nx(route, 'appointment_updated.failed', 777);
  await wait(3); await cancel('c2');
  await nx(route, 'appointment_updated.failed', 777); await nx(route, 'appointment_updated.failed', 777);
  assert.equal((await deps.phi.getCall('c2')).follow_up_status, 'open');
  assert.equal((await deps.phi.listMessages(OFFICE)).filter((m) => m.retell_call_id === 'c2').length, 1);
});

test('sandbox office: a cancel or booking that times out is not an alert or a failure', async () => {
  const { route, deps, cancel } = await changeApp({ sandbox: true, env: { NEXHEALTH_KEY_MODE: 'sandbox' } });
  await cancel('c1'); await nx(route, 'appointment_updated.timed_out', 777);
  assert.equal((await deps.phi.getCall('c1')).follow_up_status, 'none');
  await book(route); const id = deps.nex.appointments[0].id; await nx(route, 'appointment_insertion.timed_out', id);
  assert.equal((await deps.phi.getBookingByAppointment(id)).status, 'confirmed'); assert.equal(mails(deps).length, 0);
});

test('cleanup: choosing "keep" while it runs stops it at once', async () => {
  const { route, deps } = makeApp();
  await deps.opsStore.setRetentionReady(true);
  for (let i = 0; i < 60; i++) await oldCall(deps, `k${i}`, 200 + i);
  await deps.opsStore.setRetention(OFFICE, { days: 90, starts_at: at(-1).toISOString() });
  const real = deps.recordings.expire;
  deps.recordings.expire = async (x) => { if (deps.recordings.expired.length === 4) await api(route, 'PUT', `/api/offices/${OFFICE}/retention`, { days: null }); return real(x); };
  await runHousekeeping({ deps, now: at(0) });
  assert.equal(deps.recordings.expired.length, 5);
  assert.equal((await api(route, 'GET', `/api/offices/${OFFICE}/retention`)).json.last_run, null);
});

test('alerts: a code that could be about a person is not sent, and a crash mid-send loses only that try', async () => {
  const { safeCode } = require('../src/notify/ops');
  for (const c of ['Maria Lopez', '+1 (555) 555-0123', '15555550123', '555-555-0123', 'a@b.co']) assert.equal(safeCode(c), 'unlisted_error');
  for (const c of ['twilio_500', 'pms_write_timed_out', 'verify_ECONNRESET']) assert.equal(safeCode(c), c);
  const { deps } = makeApp({ env: OPS });
  await deps.ops.report('job_failed', { code: 'x', defer: true });
  const row = (await deps.opsStore.listAlerts())[0];
  assert.equal(await deps.opsStore.claimAlertTry(row.sk, 1, at(-20).toISOString()), true); // then the server died
  await deps.ops.flush();
  assert.equal(mails(deps).length, 1);
});

test('reports: a paused call nobody picked up is not "hung up"', async () => {
  const { computeOverview } = require('../src/dashboard/overview');
  const call = { retell_call_id: 'twilio_CA1', direction: 'inbound', outcome: 'abandoned', follow_up_status: 'open', started_at: at(-10).toISOString() };
  const o = computeOverview([call, { ...call, retell_call_id: 'x' }], { timezone: 'America/New_York' }, { now: at(0) });
  assert.equal(o.now.hung_up, 1); assert.equal(o.resolution.needs_call_back, 1);
  assert.equal(o.by_hour.reduce((n, h) => n + h.ai, 0), 0);
});

test('a cancel that is confirmed and then fails reaches the team; one that fails and then works is taken back', async () => {
  const a = await changeApp(); await a.cancel('c1');
  await nx(a.route, 'appointment_updated', 777); await nx(a.route, 'appointment_updated.failed', 777); await nx(a.route, 'appointment_updated.failed', 777);
  assert.equal((await a.deps.phi.getCall('c1')).follow_up_status, 'open');
  assert.equal((await a.deps.phi.listMessages(OFFICE)).filter((m) => /cancellation, then/.test(m.note)).length, 1); assert.equal(mails(a.deps).length, 1);
  const b = await changeApp(); await b.cancel('c1');
  await nx(b.route, 'appointment_updated.failed', 777); await nx(b.route, 'appointment_updated', 777);
  assert.equal((await b.deps.phi.getCall('c1')).follow_up_status, 'none');
  assert.equal((await b.deps.phi.listMessages(OFFICE)).filter((m) => m.status === 'new').length, 0);
});

test('no, yes, then no again still reaches the team', async () => {
  const { route, deps } = slow(); await book(route); const id = deps.nex.appointments[0].id;
  await nx(route, 'appointment_insertion.failed', id); await nx(route, 'appointment_insertion.complete', id); await nx(route, 'appointment_insertion.failed', id);
  assert.equal((await deps.phi.getCall('call_1')).follow_up_status, 'open');
  assert.ok((await deps.phi.listMessages(OFFICE)).some((m) => m.status === 'new' && /reported a problem/.test(m.note)));
});

test('one visit booked during the call, the other confirmed soon after: the call closes', async () => {
  const { route, deps } = slow(); await book(route); await book(route);
  const [a, b] = deps.nex.appointments.map((x) => x.id);
  await nx(route, 'appointment_insertion.complete', b);
  await deps.phi.upsertCall('call_1', { outcome: 'booked' }); // as book_appointment leaves it when b is confirmed on the line
  await nx(route, 'appointment_insertion.complete', a);
  const c = await deps.phi.getCall('call_1');
  assert.equal(c.outcome, 'booked'); assert.equal(c.follow_up_status, 'booked');
});

test('paused call: no call-back is promised when the call could not be saved, and we are told', async () => {
  const { route, deps } = await pauseApp();
  const never = () => new Promise(() => {});
  const save = deps.phi.upsertCall; deps.phi.upsertCall = never; deps.opsStore.claimAlert = never;
  const p = { CallSid: 'CA9', From: '+15555550123', To: AI };
  const r = await voice(route, p);
  assert.ok(!/call you back/.test(r.body)); assert.match(r.body, /call us again/);
  await wait(2100); await deps.ops.flush();
  assert.equal(mails(deps).length, 1);
  deps.phi.upsertCall = save; // the first step was lost, the second one saves it
  assert.match((await voice(route, { ...p, DialCallStatus: 'no-answer' }, '/twilio/voice/after')).body, /call you back/);
  assert.equal((await deps.phi.getCall('twilio_CA9')).follow_up_status, 'open');
});

test('pause: a line someone moved by hand at the phone provider is not moved back', async () => {
  const { route, deps, tw } = await pauseApp();
  await api(route, 'POST', PAUSE, { paused: true, duration: '1h' }); await api(route, 'POST', PAUSE, { paused: false });
  Object.assign(tw.rows.get(AI), { trunk_sid: null, voice_url: 'https://elsewhere.example.test' });
  for (const m of [5, 10, 15, 70]) await runHousekeeping({ deps, now: at(m) });
  assert.equal(tw.rows.get(AI).trunk_sid, null); assert.equal((await api(route, 'GET', PAUSE)).json.unsure, true); assert.equal(mails(deps).length, 1);
  assert.equal((await api(route, 'POST', PAUSE, { paused: false })).json.unsure, false, 'the button still brings her back');
  assert.equal(tw.rows.get(AI).trunk_sid, 'TK1');
});
