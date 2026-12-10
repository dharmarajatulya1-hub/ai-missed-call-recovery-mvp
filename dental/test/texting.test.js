const test = require('node:test');
const assert = require('node:assert');
const { makeApp, signed, OFFICE } = require('./helpers');
const { sendReminders, createTwilioSender, inQuietHours } = require('../src/sms/texting');

const DAY = '2027-01-12T15:00:00Z';   // Tue 10:00 ET
const NIGHT = '2027-01-13T03:30:00Z'; // Tue 22:30 ET

async function hangUp(route, id = 'm1', from = '+15555550123') {
  await signed(route, '/retell/events', { event: 'call_ended', call: { call_id: id, direction: 'inbound', from_number: from, to_number: '+15555550100',
    start_timestamp: 1, end_timestamp: 4001, transcript: 'Agent: Thanks', metadata: { office_id: OFFICE } } });
}
const on = (deps, texting = { missed_call_textback: true, reminders: true }) => deps.officeStore.updateSettings(OFFICE, { dental: { texting } });

test('missed-call text-back: nothing without SMS_SENDING=1, even with the office switch on', async () => {
  const { route, deps } = makeApp({ now: DAY });
  await on(deps);
  await hangUp(route);
  assert.equal(deps.sms.sent.length, 0);
});

test('missed-call text-back: office switch off by default', async () => {
  const { route, deps } = makeApp({ now: DAY, env: { SMS_SENDING: '1' } });
  await hangUp(route);
  assert.equal(deps.sms.sent.length, 0);
});

test('missed-call text-back: both on => one PHI-free text, once a day, not at night, never after STOP', async () => {
  const { route, deps } = makeApp({ now: DAY, env: { SMS_SENDING: '1' } });
  await on(deps);
  await hangUp(route, 'm1');
  assert.equal(deps.sms.sent.length, 1);
  assert.equal(deps.sms.sent[0].to, '+15555550123');
  assert.match(deps.sms.sent[0].body, /Sorry we missed your call.*Reply STOP/);
  await hangUp(route, 'm2');
  assert.equal(deps.sms.sent.length, 1, 'one per day per number');
  await deps.phi.addOptOut(OFFICE, '+15555550144', 'all', 'sms_keyword');
  await hangUp(route, 'm3', '+15555550144');
  assert.equal(deps.sms.sent.length, 1, 'opted out');

  const night = makeApp({ now: NIGHT, env: { SMS_SENDING: '1' } });
  await on(night.deps);
  await hangUp(night.route);
  assert.equal(night.deps.sms.sent.length, 0, 'quiet hours');
});

test('a real conversation is not a missed call', async () => {
  const { route, deps } = makeApp({ now: DAY, env: { SMS_SENDING: '1' } });
  await on(deps);
  await signed(route, '/retell/events', { event: 'call_ended', call: { call_id: 'c1', direction: 'inbound', from_number: '+15555550123', to_number: '+15555550100',
    start_timestamp: 1, end_timestamp: 90001, transcript: 'Agent: Thanks for calling. User: I need a cleaning next week please.', metadata: { office_id: OFFICE } } });
  assert.equal(deps.sms.sent.length, 0);
});

test('reminders: only consented numbers, live offices, office switch on', async () => {
  const now = new Date(DAY);
  const { deps } = makeApp({ now: DAY, env: { SMS_SENDING: '1' } });
  let office = await deps.officeStore.getById(OFFICE);
  assert.equal((await sendReminders({ office, deps, now })).off, true, 'off by default');
  await on(deps);
  office = await deps.officeStore.getById(OFFICE);
  const tomorrow = '2027-01-13T15:00:00Z';
  deps.nex.listAppointmentsBetween = async () => [
    { start_time: tomorrow, patient: { bio: { phone_number: '5555550171' } } },
    { start_time: tomorrow, patient: { bio: { phone_number: '5555550172' } } }
  ];
  await deps.phi.addConsent({ office_id: OFFICE, phone_e164: '+15555550171', channel: 'sms', scope: 'appointments', consent_type: 'prior_express', source: 'inbound_call' });
  const r = await sendReminders({ office, deps, now });
  assert.equal(r.sent, 1);
  assert.equal(r.skipped, 1);
  assert.equal(deps.sms.sent[0].to, '+15555550171');
  assert.match(deps.sms.sent[0].body, /Reminder of your appointment Wednesday/);
  assert.doesNotMatch(deps.sms.sent[0].body, /cleaning|Dr\./i);
  assert.equal((await sendReminders({ office, deps, now })).sent, 0, 'not twice');
});

test('Twilio sender: form POST with basic auth; none without credentials', async () => {
  assert.equal(createTwilioSender({ accountSid: 'AC1', authToken: '', from: '+18448412214' }), null);
  let seen;
  const s = createTwilioSender({ accountSid: 'AC1', authToken: 'tok', from: '+18448412214', fetchImpl: async (url, o) => { seen = { url, o }; return { ok: true, json: async () => ({ sid: 'SM1' }) }; } });
  await s.send({ to: '+15555550123', body: 'hi' });
  assert.match(seen.url, /Accounts\/AC1\/Messages\.json$/);
  assert.match(seen.o.body, /To=%2B15555550123/);
  assert.match(seen.o.headers.Authorization, /^Basic /);
});

test('quiet hours are 8 AM to 9 PM office time', () => {
  assert.equal(inQuietHours(new Date(DAY), 'America/New_York'), false);
  assert.equal(inQuietHours(new Date(NIGHT), 'America/New_York'), true);
});
