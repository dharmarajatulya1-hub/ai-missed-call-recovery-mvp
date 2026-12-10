const test = require('node:test');
const assert = require('node:assert');
const { makeApp, signed, OFFICE, ES_OFFICE } = require('./helpers');
const { twilioSignature } = require('../src/sms/inbound');
const { classify, respond, hoursText, HANDOFF, EMERGENCY_TEXT, URGENT_TEXT, BOOKING_TEXT } = require('../src/sms/auto-reply');
const { createMemorySender } = require('../src/sms/texting');
const { computeRevenue } = require('../src/dashboard/revenue');

const TOKEN = 'tw_test_token';
const HOST = 'svaraa.example.test';
const URL_ = `https://${HOST}/twilio/sms`;
const DAY = '2027-01-12T15:00:00Z';   // Tue 10:00 AM ET (office open, inside the 8 AM-9 PM window)
const NIGHT = '2027-01-13T03:00:00Z'; // Tue 10:00 PM ET (outside the window)
const PATIENT = '+15555550123';
const NAME = 'Maple Grove Family Dental (demo)';
const OFFICE_NUMBER = '+15555550100';
const STAFF = [
  { id: '22222222-2222-4222-8222-222222222222', cognito_sub: 'desk', email: 'desk@x.test', office_id: OFFICE, role: 'front_desk' },
  { id: '33333333-3333-4333-8333-333333333333', cognito_sub: 'owner', email: 'owner@x.test', office_id: OFFICE, role: 'owner' },
  { id: '44444444-4444-4444-8444-444444444444', cognito_sub: 'other', email: 'other@x.test', office_id: ES_OFFICE, role: 'owner' }
];
const verifyToken = async (t) => (['desk', 'owner', 'other', 'admin'].includes(t) ? { sub: t } : null);

function app({ now = DAY, env = {}, sms } = {}) {
  return makeApp({ now, env: { TWILIO_AUTH_TOKEN: TOKEN, SMS_SENDING: '1', SVARAA_ADMIN_SUBS: 'admin', ...env }, staff: STAFF, verifyToken,
    sms: sms || createMemorySender() });
}
let sidN = 0;
function inbound(route, body, extra = {}) {
  const params = { MessageSid: `SM2w${++sidN}`, AccountSid: 'AC1', From: PATIENT, To: OFFICE_NUMBER, NumMedia: '0', Body: body, ...extra };
  return route({ method: 'POST', path: '/twilio/sms', headers: { host: HOST, 'X-Twilio-Signature': twilioSignature(URL_, params, TOKEN) },
    rawBody: new URLSearchParams(params).toString() });
}
async function hangUp(route, id = 'tw1') {
  await signed(route, '/retell/events', { event: 'call_ended', call: { call_id: id, direction: 'inbound', from_number: PATIENT, to_number: OFFICE_NUMBER,
    start_timestamp: Date.parse(DAY) - 600000, end_timestamp: Date.parse(DAY) - 596000, transcript: 'Agent: Thanks', metadata: { office_id: OFFICE } } });
}
const req = (route, method, path, who = 'desk', body) =>
  route({ method, path, headers: { Authorization: `Bearer ${who}` }, rawBody: body === undefined ? '' : JSON.stringify(body) })
    .then((r) => ({ status: r.status, json: r.body ? JSON.parse(r.body) : null }));
const autoOn = (deps, on = true) => deps.officeStore.updateSettings(OFFICE, { dental: { texting: { auto_reply: on } } });
async function callId(deps, rid = 'tw1') { return (await deps.phi.getCall(rid)).id; }
const sent = (deps) => deps.sms.sent;

function spyAudit(deps) {
  const seen = []; const orig = deps.phi.logAccess.bind(deps.phi);
  deps.phi.logAccess = async (e) => { seen.push(e); return orig(e); };
  return seen;
}

// ---------- Staff replies ----------

test('reply box: staff of the office text the patient from the office number, exactly as typed; counts as a Text try; pauses auto mode', async () => {
  const { route, deps } = app();
  await hangUp(route);
  const id = await callId(deps);
  const audits = spyAudit(deps);

  assert.equal((await req(route, 'POST', `/api/calls/${id}/text`, 'nobody', { text: 'hi' })).status, 401, 'signed-out');
  assert.equal((await req(route, 'POST', `/api/calls/${id}/text`, 'other', { text: 'hi' })).status, 404, 'staff of another office');
  assert.equal(sent(deps).length, 0);

  const r = await req(route, 'POST', `/api/calls/${id}/text`, 'desk', { text: '  Hi Sam, this is Bright Smiles. Does 3 PM Thursday work?  ' });
  assert.equal(r.status, 200);
  assert.equal(sent(deps).length, 1);
  assert.deepEqual(sent(deps)[0], { to: PATIENT, from: OFFICE_NUMBER, body: 'Hi Sam, this is Bright Smiles. Does 3 PM Thursday work?' }, 'nothing appended');
  assert.equal(r.json.message.reason, 'text_out');
  assert.equal(r.json.message.sent_by, 'desk@x.test');
  assert.equal(r.json.message.send_status, 'sent');

  const call = await deps.phi.getCall('tw1');
  assert.equal(call.ai_paused, true, 'a staff reply pauses auto mode for this thread');
  assert.equal(call.callback_count, 1);
  assert.equal(call.last_callback_result, 'texted');
  assert.ok(call.last_text_out_at);
  assert.ok(audits.some((a) => a.action === 'send_text' && a.target_id === id && a.actor === STAFF[0].id), 'audited with who sent it');

  const d = await req(route, 'GET', `/api/calls/${id}`);
  assert.equal(d.json.texting.can_send, true);
  assert.equal(d.json.texting.max, 320);
  assert.equal(d.json.messages.filter((m) => m.reason === 'text_out').length, 1);
  assert.equal(d.json.call.last_callback_result, 'texted');
});

test('reply box: refused (409, nothing sent) when texting is off, the number opted out, or outside 8 AM-9 PM; length checked', async () => {
  { // SMS_SENDING off (today's production state)
    const { route, deps } = app({ env: { SMS_SENDING: '' } });
    await hangUp(route);
    const id = await callId(deps);
    const r = await req(route, 'POST', `/api/calls/${id}/text`, 'desk', { text: 'hello' });
    assert.deepEqual([r.status, r.json.error], [409, 'sending_off']);
    assert.equal((await req(route, 'GET', `/api/calls/${id}`)).json.texting.reason, 'sending_off');
    assert.equal(sent(deps).length, 0);
  }
  { // opted out by a texted STOP
    const { route, deps } = app();
    await hangUp(route);
    const id = await callId(deps);
    await inbound(route, 'STOP');
    const r = await req(route, 'POST', `/api/calls/${id}/text`, 'desk', { text: 'hello' });
    assert.deepEqual([r.status, r.json.error], [409, 'opted_out']);
    assert.equal((await req(route, 'GET', `/api/calls/${id}`)).json.texting.reason, 'opted_out');
    assert.equal(sent(deps).length, 0);
  }
  { // 10 PM office time
    const { route, deps } = app({ now: NIGHT });
    await hangUp(route);
    const id = await callId(deps);
    const r = await req(route, 'POST', `/api/calls/${id}/text`, 'desk', { text: 'hello' });
    assert.deepEqual([r.status, r.json.error], [409, 'quiet_hours']);
    assert.deepEqual((await req(route, 'GET', `/api/calls/${id}`)).json.texting.window, { start: '8 AM', end: '9 PM' });
    assert.equal(sent(deps).length, 0);
  }
  { // length
    const { route, deps } = app();
    await hangUp(route);
    const id = await callId(deps);
    assert.equal((await req(route, 'POST', `/api/calls/${id}/text`, 'desk', { text: '   ' })).status, 400);
    assert.equal((await req(route, 'POST', `/api/calls/${id}/text`, 'desk', { text: 'x'.repeat(321) })).status, 400);
    assert.equal((await req(route, 'POST', `/api/calls/${id}/text`, 'desk', { text: 'x'.repeat(320) })).status, 200);
  }
});

test('reply box: a provider failure is saved on the message as failed, and is not counted as a try', async () => {
  const broken = { sent: [], async send() { const e = new Error('twilio 400'); e.code = 'sms_failed'; throw e; } };
  const { route, deps } = app({ sms: broken });
  await hangUp(route);
  const id = await callId(deps);
  const r = await req(route, 'POST', `/api/calls/${id}/text`, 'desk', { text: 'hello' });
  assert.equal(r.status, 200);
  assert.equal(r.json.message.send_status, 'failed');
  assert.equal(r.json.message.send_error, 'sms_failed');
  assert.ok(!(await deps.phi.getCall('tw1')).callback_count);
  const d = await req(route, 'GET', `/api/calls/${id}`);
  assert.equal(d.json.messages.find((m) => m.reason === 'text_out').send_status, 'failed');
});

// ---------- Auto mode ----------

test('auto mode is off by default: a question gets no automatic text', async () => {
  const { route, deps } = app();
  await hangUp(route);
  await inbound(route, 'What are your hours?');
  assert.equal(sent(deps).length, 0);
  assert.equal((await req(route, 'GET', `/api/calls/${await callId(deps)}`)).json.texting.auto_reply, false);
});

test('auto mode: answers hours, open-now, address and parking from the office settings, labelled as automated', async () => {
  const { route, deps } = app();
  await autoOn(deps);
  await hangUp(route);
  await inbound(route, 'What are your hours?');
  assert.equal(sent(deps).length, 1);
  assert.equal(sent(deps)[0].from, OFFICE_NUMBER);
  assert.match(sent(deps)[0].body, /^Maple Grove Family Dental \(demo\) \(automated\): Our hours are Mon–Thu 8 AM–5 PM, Fri 8 AM–2 PM; closed Sat–Sun\.$/);
  await inbound(route, 'Where are you located and is there parking?');
  assert.match(sent(deps)[1].body, /We're at 120 Example Ave, Suite 200, Springfield\. Parking: Free parking behind the building/);
  const d = await req(route, 'GET', `/api/calls/${await callId(deps)}`);
  const autos = d.json.messages.filter((m) => m.reason === 'text_auto');
  assert.equal(autos.length, 2);
  assert.ok(autos.every((m) => m.sent_by === 'auto' && m.send_status === 'sent'));
  assert.equal((await deps.phi.getCall('tw1')).auto_reply_count, 2);

  assert.equal(respond({ triage: classify('are you open right now?'), office: { name: 'X', timezone: 'America/New_York', business_hours: { tue: { start: '08:00', end: '17:00' } } }, now: new Date(DAY) }).body,
    "We're open now, until 5 PM today.");
  assert.equal(respond({ triage: classify('are you open?'), office: { name: 'X', timezone: 'America/New_York', business_hours: { mon: { start: '08:00', end: '17:00' }, tue: { closed: true } } }, now: new Date(DAY) }).body,
    "We're closed right now. We open Monday at 8 AM.");
});

test('auto mode: after 2 automatic answers the thread goes to the team with one handoff text, then silence', async () => {
  const { route, deps } = app();
  await autoOn(deps);
  await hangUp(route);
  await inbound(route, 'What are your hours?');
  await inbound(route, 'What is your address?');
  await inbound(route, 'Where do I park?');
  assert.equal(sent(deps).length, 3);
  assert.equal(sent(deps)[2].body, `${NAME} (automated): ${HANDOFF}`);
  await inbound(route, 'Are you open now?');
  assert.equal(sent(deps).length, 3, 'nothing more after the handoff');
});

test('auto mode hands off clinical, medication, cost, insurance, complaints and unclear texts (one short text, never advice)', async () => {
  for (const t of ['My tooth hurts when I bite', 'Can I take ibuprofen before my visit?', 'How much is a crown?', 'Do you take Delta Dental insurance?',
    'Your front desk was rude to me', 'hmm', 'I have a question about my bill']) {
    assert.equal(classify(t).intent, 'handoff', t);
  }
  const { route, deps } = app();
  await autoOn(deps);
  await hangUp(route);
  await inbound(route, 'Can I take ibuprofen before my visit?');
  await inbound(route, 'Also how much will it cost?');
  assert.equal(sent(deps).length, 1, 'at most one handoff per thread');
  assert.equal(sent(deps)[0].body, `${NAME} (automated): ${HANDOFF}`);
  assert.doesNotMatch(sent(deps)[0].body, /ibuprofen|cost/i, 'no health details echoed');
  assert.equal((await deps.phi.getCall('tw1')).follow_up_status, 'open');
});

test('emergency words: the phone flow\'s urgent flag and wording; the on-call page fires; flagged even with auto mode off', async () => {
  { // auto mode off: flagged urgent for the team, nothing sent
    const { route, deps } = app();
    await hangUp(route);
    await inbound(route, "My face is swelling up to my eye and I can't swallow");
    const call = await deps.phi.getCall('tw1');
    assert.equal(call.emergency_tier, 1);
    assert.equal((await deps.phi.callDetail('tw1')).messages.find((m) => m.reason === 'text_reply').urgency, 'emergency');
    assert.equal(sent(deps).length, 0);
  }
  { // auto mode on
    const { route, deps } = app();
    await autoOn(deps);
    await hangUp(route);
    await inbound(route, "My face is swelling up to my eye and I can't swallow");
    assert.equal(sent(deps)[0].body, `${NAME} (automated): ${EMERGENCY_TEXT}`);
    assert.match(EMERGENCY_TEXT, /emergency care right now.*911.*nearest emergency room/);
    assert.equal(deps.notifier.pages.length, 1);
    assert.deepEqual(Object.keys(deps.notifier.pages[0]).sort(), ['callId', 'kind', 'office_id'], 'page has no PHI');
    await inbound(route, 'My tooth got knocked out');
    assert.equal(sent(deps)[1].body, `${NAME} (automated): ${URGENT_TEXT}`);
    assert.equal((await deps.phi.getCall('tw1')).emergency_tier, 1, 'tier never downgraded');
  }
  assert.equal(classify('Do you have emergency appointments?').intent, 'urgent', '"emergency" alone is urgent (tier 2), not a 911 text');
});

test('auto mode: a staff reply pauses it for that thread', async () => {
  const { route, deps } = app();
  await autoOn(deps);
  await hangUp(route);
  await req(route, 'POST', `/api/calls/${await callId(deps)}/text`, 'desk', { text: 'Hi, this is the front desk.' });
  await inbound(route, 'What are your hours?');
  assert.equal(sent(deps).length, 1, 'only the staff text');
  const d = await req(route, 'GET', `/api/calls/${await callId(deps)}`);
  assert.equal(d.json.texting.ai_paused, true);
});

test('auto mode: a request to book or move a visit is acknowledged (never confirmed) and leaves the phone flow\'s follow-up', async () => {
  const { route, deps } = app();
  await autoOn(deps);
  await hangUp(route);
  await inbound(route, "Hi, I'd like to schedule a cleaning");
  assert.equal(sent(deps)[0].body, `${NAME} (automated): ${BOOKING_TEXT.book}`);
  assert.match(BOOKING_TEXT.book, /Nothing is booked yet/);
  for (const t of Object.values(BOOKING_TEXT)) assert.doesNotMatch(t, /you('re| are) (booked|confirmed|scheduled)|is confirmed/i);
  const { requests, messages } = await deps.phi.callDetail('tw1');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].status, 'requested');
  assert.equal(requests[0].callback_number, PATIENT);
  await inbound(route, 'Can I schedule an appointment?');
  assert.equal((await deps.phi.callDetail('tw1')).requests.length, 1, 'one request per thread');

  const b = app();
  await autoOn(b.deps);
  await hangUp(b.route);
  await inbound(b.route, 'I need to reschedule my appointment');
  assert.equal(b.deps.sms.sent[0].body, `${NAME} (automated): ${BOOKING_TEXT.reschedule}`);
  assert.ok((await b.deps.phi.callDetail('tw1')).messages.some((m) => m.reason === 'callback' && /Reschedule request by text/.test(m.note)));
  assert.equal(messages.filter((m) => m.reason === 'callback').length, 0);
});

test('auto mode never replies to STOP/START/HELP, to an opted-out number, or outside 8 AM-9 PM', async () => {
  const { route, deps } = app();
  await autoOn(deps);
  await hangUp(route);
  await inbound(route, 'HELP');
  await inbound(route, 'STOP');
  await inbound(route, 'What are your hours?'); // after STOP: opted out
  assert.equal(sent(deps).length, 0);
  await inbound(route, 'START');
  assert.equal(sent(deps).length, 0);

  const night = app({ now: NIGHT });
  await autoOn(night.deps);
  await hangUp(night.route);
  await inbound(night.route, 'What are your hours?');
  assert.equal(night.deps.sms.sent.length, 0);
  assert.equal((await night.deps.phi.callDetail('tw1')).messages.filter((m) => m.reason === 'text_reply').length, 1, 'still saved for the team');

  const off = app({ env: { SMS_SENDING: '' } });
  await autoOn(off.deps);
  await hangUp(off.route);
  await inbound(off.route, 'What are your hours?');
  assert.equal(off.deps.sms.sent.length, 0, 'texting off globally => no auto reply');
});

test('auto mode: plain thanks gets no reply; unknown offices settings => handoff, not a made-up answer', async () => {
  assert.equal(classify('ok thanks!').intent, 'ack');
  assert.equal(respond({ triage: classify('ok thanks!'), office: {}, now: new Date(DAY) }).kind, 'none');
  assert.equal(respond({ triage: classify('what is your address?'), office: { name: 'X', dental: {} }, now: new Date(DAY) }).kind, 'handoff');
  assert.equal(hoursText({}), null);
  assert.equal(classify('x '.repeat(200) + 'hours').intent, 'handoff', 'long texts are not simple');
});

// ---------- Settings ----------

test('settings: auto mode is a separate switch, off by default, Svaraa admins only; older saves keep it', async () => {
  const { route, deps } = app();
  const view = await req(route, 'GET', `/api/offices/${OFFICE}/settings`, 'owner');
  assert.equal(view.json.dental.texting.auto_reply, false);
  // an owner (not admin) cannot switch it on
  await req(route, 'PUT', `/api/offices/${OFFICE}/settings`, 'owner', { dental: { texting: { missed_call_textback: false, reminders: false, auto_reply: true } } });
  assert.equal((await deps.officeStore.getById(OFFICE)).dental.texting?.auto_reply === true, false);
  // an admin can
  const r = await req(route, 'PUT', `/api/offices/${OFFICE}/settings`, 'admin', { dental: { texting: { missed_call_textback: false, reminders: false, auto_reply: true } } });
  assert.equal(r.status, 200);
  assert.equal(r.json.dental.texting.auto_reply, true);
  assert.equal(r.json.dental.texting.missed_call_textback, false, 'separate from text-back');
  // the classic page sends only the two older switches: auto mode stays on
  const c = await req(route, 'PUT', `/api/offices/${OFFICE}/settings`, 'admin', { dental: { texting: { missed_call_textback: true, reminders: false } } });
  assert.equal(c.json.dental.texting.auto_reply, true);
  assert.equal(c.json.dental.texting.missed_call_textback, true);
});

// ---------- Counts ----------

test('texts today: counts only, own office only; texts are still not calls, revenue or usage minutes', async () => {
  const { route, deps } = app();
  await autoOn(deps);
  await hangUp(route);
  await inbound(route, 'What are your hours?');
  await req(route, 'POST', `/api/calls/${await callId(deps)}/text`, 'desk', { text: 'See you soon' });
  const s = await req(route, 'GET', `/api/texts/summary?office_id=${OFFICE}`);
  assert.deepEqual(s.json.today, { received: 1, sent: 2, auto: 1, failed: 0 });
  assert.equal((await req(route, 'GET', `/api/texts/summary?office_id=${OFFICE}`, 'other')).status, 403);

  const calls = await deps.phi.listCalls([OFFICE], {});
  assert.equal(calls.length, 1, 'texting adds no call rows to a thread that started as a call');
  const office = await deps.officeStore.getById(OFFICE);
  const before = computeRevenue(calls.map((c) => ({ ...c, last_text_at: null, last_text_out_at: null, callback_count: 0 })), { [OFFICE]: office }, { now: new Date(DAY), days: 30 });
  const after = computeRevenue(calls, { [OFFICE]: office }, { now: new Date(DAY), days: 30 });
  assert.deepEqual(after.totals, before.totals);
});
