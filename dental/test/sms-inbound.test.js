const test = require('node:test');
const assert = require('node:assert');
const { makeApp, signed, OFFICE, ES_OFFICE } = require('./helpers');
const { twilioSignature, verifyTwilioSignature } = require('../src/sms/inbound');
const { checkOutreach } = require('../src/outbound/eligibility');
const { sendReminders } = require('../src/sms/texting');
const { computeRevenue } = require('../src/dashboard/revenue');

const TOKEN = 'tw_test_token';
const HOST = 'svaraa.example.test';
const URL_ = `https://${HOST}/twilio/sms`;
const DAY = '2027-01-12T15:00:00Z'; // Tue 10:00 ET
const PATIENT = '+15555550123';
const OFFICE_NUMBER = '+15555550100';
const STAFF = [{ id: '22222222-2222-4222-8222-222222222222', cognito_sub: 'owner', email: 'o@x.test', office_id: OFFICE, role: 'owner' }];
const verifyToken = async (t) => (t === 'owner' ? { sub: t } : null);

const app = (env = {}) => makeApp({ now: DAY, env: { TWILIO_AUTH_TOKEN: TOKEN, ...env }, staff: STAFF, verifyToken });
let sidN = 0;
function form(fields) {
  return { MessageSid: `SM${++sidN}`, AccountSid: 'AC1', From: PATIENT, To: OFFICE_NUMBER, NumMedia: '0', ...fields };
}
function sms(route, fields, { sign = true, signature } = {}) {
  const params = form(fields);
  const raw = new URLSearchParams(params).toString();
  const headers = { host: HOST, 'content-type': 'application/x-www-form-urlencoded' };
  if (sign) headers['X-Twilio-Signature'] = signature || twilioSignature(URL_, params, TOKEN);
  return route({ method: 'POST', path: '/twilio/sms', headers, rawBody: raw });
}
async function hangUp(route, id = 'm1', from = PATIENT) {
  await signed(route, '/retell/events', { event: 'call_ended', call: { call_id: id, direction: 'inbound', from_number: from, to_number: OFFICE_NUMBER,
    start_timestamp: Date.parse(DAY) - 600000, end_timestamp: Date.parse(DAY) - 596000, transcript: 'Agent: Thanks', metadata: { office_id: OFFICE } } });
}
const get = (route, path) => route({ method: 'GET', path, headers: { Authorization: 'Bearer owner' }, rawBody: '' }).then((r) => JSON.parse(r.body));

test('sms webhook: Twilio signature required (no token, none, wrong, tampered => 401); a valid one gets empty TwiML', async () => {
  const noToken = makeApp({ now: DAY });
  assert.equal((await sms(noToken.route, { Body: 'hi' })).status, 401, 'no TWILIO_AUTH_TOKEN configured');

  const { route, deps } = app();
  assert.equal((await sms(route, { Body: 'hi' }, { sign: false })).status, 401, 'unsigned');
  assert.equal((await sms(route, { Body: 'hi' }, { signature: 'AAAA' })).status, 401, 'wrong signature');
  const params = form({ Body: 'hi' });
  const sig = twilioSignature(URL_, params, TOKEN);
  const tampered = await route({ method: 'POST', path: '/twilio/sms', headers: { host: HOST, 'X-Twilio-Signature': sig },
    rawBody: new URLSearchParams({ ...params, Body: 'changed' }).toString() });
  assert.equal(tampered.status, 401, 'body changed after signing');
  assert.equal((await deps.phi.listMessages(OFFICE)).length, 0, 'nothing stored from rejected requests');

  const ok = await sms(route, { Body: 'hi' });
  assert.equal(ok.status, 200);
  assert.match(ok.headers['content-type'], /text\/xml/);
  assert.match(ok.body, /<Response><\/Response>/);
  assert.equal(verifyTwilioSignature(URL_, params, TOKEN, sig), true);
});

test('sms webhook: the dev signature skip never applies in production', async () => {
  const { route } = app({ DENTAL_SKIP_SIGNATURE: '1', NODE_ENV: 'production' });
  assert.equal((await sms(route, { Body: 'hi' }, { sign: false })).status, 401);
});

test('STOP: our records block texts, reminders and outreach calls; no reply from us', async () => {
  const { route, deps } = app({ SMS_SENDING: '1' });
  await deps.officeStore.updateSettings(OFFICE, { dental: { texting: { missed_call_textback: true, reminders: true } } });
  await deps.phi.addConsent({ office_id: OFFICE, phone_e164: PATIENT, channel: 'voice', scope: 'appointments_and_recall', consent_type: 'prior_express', source: 'intake_form' });
  await deps.phi.addConsent({ office_id: OFFICE, phone_e164: PATIENT, channel: 'sms', scope: 'appointments', consent_type: 'prior_express', source: 'inbound_call' });

  const res = await sms(route, { Body: 'Stop' });
  assert.equal(res.status, 200);
  assert.doesNotMatch(res.body, /<Message>/, 'Twilio answers STOP itself');
  assert.equal(await deps.phi.isOptedOut(OFFICE, PATIENT, 'sms'), true);
  assert.equal(await deps.phi.isOptedOut(OFFICE, PATIENT, 'voice'), true);
  assert.equal(await deps.phi.activeConsent(OFFICE, PATIENT, 'voice', 'appointments'), null, 'consent revoked');

  // Missed-call text-back skips the number.
  await hangUp(route, 'after_stop');
  assert.equal(deps.sms.sent.length, 0);
  // Outreach calls skip it.
  const office = await deps.officeStore.getById(OFFICE);
  const out = await checkOutreach({ office, patient: { phone: PATIENT }, channel: 'voice', campaign: 'hygiene_recall', now: new Date('2027-01-12T17:00:00Z'), phi: deps.phi });
  assert.equal(out.reason, 'opted_out');
  // Reminders skip it.
  deps.nex.listAppointmentsBetween = async () => [{ start_time: '2027-01-13T15:00:00Z', patient: { bio: { phone_number: '5555550123' } } }];
  const r = await sendReminders({ office, deps, now: new Date(DAY) });
  assert.equal(r.sent, 0);
  assert.equal(deps.sms.sent.length, 0);
  assert.equal((await deps.phi.listMessages(OFFICE)).length, 0, 'a keyword is not a message for the team');
});

test('STOP variants: Twilio OptOutType, Spanish and punctuation all count', async () => {
  for (const [body, extra] of [['STOP.', {}], ['alto', {}], ['please no more', { OptOutType: 'STOP' }]]) {
    const { route, deps } = app();
    await sms(route, { Body: body, ...extra });
    assert.equal(await deps.phi.isOptedOut(OFFICE, PATIENT, 'sms'), true, body);
  }
});

test('START after STOP: texts allowed again, calls stay blocked, no consent recreated; STOP again re-blocks', async () => {
  const { route, deps } = app({ SMS_SENDING: '1' });
  await deps.phi.addConsent({ office_id: OFFICE, phone_e164: PATIENT, channel: 'voice', scope: 'appointments_and_recall', consent_type: 'prior_express', source: 'intake_form' });
  await sms(route, { Body: 'STOP' });
  const res = await sms(route, { Body: 'start' });
  assert.doesNotMatch(res.body, /<Message>/);
  assert.equal(await deps.phi.isOptedOut(OFFICE, PATIENT, 'sms'), false, 'texts allowed');
  assert.equal(await deps.phi.isOptedOut(OFFICE, PATIENT, 'voice'), true, 'outreach calls still blocked');
  assert.equal(await deps.phi.activeConsent(OFFICE, PATIENT, 'voice', 'appointments'), null, 'START is not consent to calls');
  assert.equal(await deps.phi.activeConsent(OFFICE, PATIENT, 'sms', 'appointments'), null, 'nor to reminders');

  await deps.officeStore.updateSettings(OFFICE, { dental: { texting: { missed_call_textback: true } } });
  await hangUp(route, 'after_start');
  assert.equal(deps.sms.sent.length, 1, 'text-back works again after START');

  await sms(route, { Body: 'stop' });
  assert.equal(await deps.phi.isOptedOut(OFFICE, PATIENT, 'sms'), true, 'a second STOP blocks again');

  // START with no earlier STOP changes nothing.
  const other = app();
  await sms(other.route, { Body: 'UNSTOP' });
  assert.equal(await other.deps.phi.isOptedOut(OFFICE, PATIENT, 'voice'), false);
});

test('HELP: recorded, not answered by us (Twilio and the A2P campaign HELP text answer it), not a team message', async () => {
  const { route, deps } = app();
  await hangUp(route);
  const res = await sms(route, { Body: 'help' });
  assert.doesNotMatch(res.body, /<Message>/);
  assert.equal((await deps.phi.listMessages(OFFICE)).length, 0);
  assert.equal(await deps.phi.isOptedOut(OFFICE, PATIENT, 'sms'), false);
});

test('a reply lands on the caller\'s latest call, reopens it for To do, and shows in the call detail (audited)', async () => {
  const { route, deps } = app();
  const access = []; const events = [];
  const logAccess = deps.phi.logAccess; deps.phi.logAccess = async (e) => { access.push(e); return logAccess(e); };
  const addEvent = deps.phi.addEvent; deps.phi.addEvent = async (...a) => { events.push(a); return addEvent(...a); };
  await hangUp(route, 'old', PATIENT);
  const call = await deps.phi.getCall('old');
  await deps.phi.setFollowUp(call.id, 'closed', null, 'o@x.test');

  const res = await sms(route, { Body: 'Can I come in Thursday after 4?', MessageSid: 'SMdup' });
  assert.doesNotMatch(res.body, /<Message>/, 'no automatic reply to free text');
  await sms(route, { Body: 'Can I come in Thursday after 4?', MessageSid: 'SMdup' }); // Twilio retry: stored once

  const list = await get(route, '/api/calls?status=open');
  const row = list.calls.find((c) => c.retell_call_id === 'old');
  assert.ok(row, 'back in the open (To do) list');
  assert.ok(row.last_text_at);

  const detail = await get(route, `/api/calls/${call.id}`);
  const texts = detail.messages.filter((m) => m.reason === 'text_reply');
  assert.equal(texts.length, 1);
  assert.equal(texts[0].note, 'Can I come in Thursday after 4?');
  assert.equal(texts[0].callback_number, PATIENT);
  assert.ok(access.some((a) => a.action === 'view_call'), 'viewing it is in the access log');
  const evt = events.find((e) => e[1] === 'sms.reply');
  assert.ok(evt && !JSON.stringify(evt).includes('Thursday'), 'events never carry the text');
});

test('a reply from a number with no earlier call starts a "Text message" thread that is not counted as a call', async () => {
  const { route, deps } = app();
  await sms(route, { From: '+15555550999', Body: 'Do you take Delta Dental?', NumMedia: '1' });
  const list = await get(route, '/api/calls?status=open');
  const row = list.calls.find((c) => c.from_number === '+15555550999');
  assert.ok(row);
  assert.equal(row.direction, 'sms');
  const detail = await get(route, `/api/calls/${row.id}`);
  assert.match(detail.messages[0].note, /Delta Dental\?\n\[1 attachment not shown\]/);

  const offices = { [OFFICE]: await deps.officeStore.getById(OFFICE) };
  const rev = computeRevenue([{ ...row, started_at: DAY }], offices, { now: new Date(DAY), days: 30 });
  assert.equal(rev.totals.calls, 0, 'texts are not calls on Today');
});

test('texts to a number that is no office\'s are dropped; each office only gets its own', async () => {
  const { route, deps } = app();
  const res = await sms(route, { To: '+15555550777', Body: 'hello?' });
  assert.equal(res.status, 200);
  assert.equal((await deps.phi.listMessages(OFFICE)).length, 0);
  assert.equal((await deps.phi.listMessages(ES_OFFICE)).length, 0);

  await sms(route, { To: '+15555550200', Body: 'para la clínica' });
  assert.equal((await deps.phi.listMessages(ES_OFFICE)).length, 1);
  assert.equal((await deps.phi.listMessages(OFFICE)).length, 0);
});
