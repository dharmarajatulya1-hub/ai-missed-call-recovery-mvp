const test = require('node:test');
const assert = require('node:assert');
const { makeApp, signed, OFFICE } = require('./helpers');
const { isSpamCall } = require('../src/lib/spam');
const { maybeTextBack } = require('../src/sms/texting');

const call = (extra = {}) => ({ call_id: 'c_spam', from_number: '+15555550123', to_number: '+15555550100', direction: 'inbound', metadata: { office_id: OFFICE }, ...extra });

function appWith(env = {}) {
  const app = makeApp({ env });
  const store = app.deps.officeStore;
  const getById = store.getById.bind(store);
  store.getById = async (id) => { const o = await getById(id); return o && { ...o, alerts_enabled: true, alert_email: 'desk@x.test', dental: { ...o.dental, staff_text_alerts: { enabled: true, to: ['+15555550142'] } } }; };
  return app;
}

async function runCall(route, id, intent, extra = {}) {
  await signed(route, '/retell/events', { event: 'call_started', call: call({ call_id: id, start_timestamp: Date.now() }) });
  await signed(route, '/retell/events', { event: 'call_ended', call: call({ call_id: id, transcript: 'Agent: Thanks for calling. User: This is a message about your Google listing.' }) });
  await signed(route, '/retell/events', { event: 'call_analyzed', call: call({ call_id: id, call_analysis: { call_summary: 'Sales pitch.', custom_analysis_data: { intent, language: 'en', ...extra } } }) });
}

test('spam calls send no staff email and no staff text', async () => {
  const { route, deps } = appWith({ STAFF_TEXT_ALERTS: '1' });
  await runCall(route, 's1', 'spam');
  assert.equal(deps.alerter.alerts.length, 0, 'no email');
  assert.equal(deps.staffSms.sent.length, 0, 'no staff text');
  const row = await deps.phi.getCall('s1');
  assert.equal(row.intent, 'spam', 'still logged as spam in the dashboard');
});

test('a real call on the same setup still alerts', async () => {
  const { route, deps } = appWith({ STAFF_TEXT_ALERTS: '1' });
  await runCall(route, 'r1', 'existing_booking');
  assert.equal(deps.alerter.alerts.length, 1);
  assert.equal(deps.staffSms.sent.length, 1);
});

test('isSpamCall never hides an urgent call or an open follow-up', () => {
  assert.equal(isSpamCall({ intent: 'spam' }), true);
  assert.equal(isSpamCall({ intent: 'spam', emergency_tier: 1 }), false);
  assert.equal(isSpamCall({ intent: 'spam', follow_up_status: 'open' }), false);
  assert.equal(isSpamCall({ intent: 'new_patient' }), false);
  assert.equal(isSpamCall(null), false);
});

test('no missed-call text-back to a call tagged spam', async () => {
  const office = { id: OFFICE, name: 'Test Dental', timezone: 'America/New_York', dental: { texting: { missed_call_textback: true } } };
  const sent = [];
  const deps = { env: { SMS_SENDING: '1' }, sms: { send: async (m) => sent.push(m) }, phi: { isOptedOut: async () => false, outreachCount: async () => 0, addOutreach: async () => ({}), logOutreach: async () => ({}) } };
  const r = await maybeTextBack({ office, call: { direction: 'inbound', outcome: 'abandoned', intent: 'spam', from_number: '+15555550123' }, deps, now: new Date('2026-12-16T17:00:00Z') });
  assert.deepEqual(r, { skipped: 'spam' });
  assert.equal(sent.length, 0);
});
