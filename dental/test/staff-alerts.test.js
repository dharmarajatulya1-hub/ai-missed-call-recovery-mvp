const test = require('node:test');
const assert = require('node:assert');
const { makeApp, signed, OFFICE } = require('./helpers');
const { staffAlertBody } = require('../src/sms/staff-alerts');

const call = (extra = {}) => ({ call_id: 'call_staff', from_number: '+15555550123', to_number: '+15555550100', direction: 'inbound', metadata: { office_id: OFFICE }, ...extra });

function appWith({ env = {}, alerts } = {}) {
  const app = makeApp({ env });
  const store = app.deps.officeStore;
  const getById = store.getById.bind(store);
  store.getById = async (id) => { const o = await getById(id); return o && alerts ? { ...o, dental: { ...o.dental, staff_text_alerts: alerts } } : o; };
  return app;
}

async function runCall(route, id = 'call_staff', transcript = 'Agent: Thanks for calling. User: I need a cleaning next week please.') {
  await signed(route, '/retell/events', { event: 'call_started', call: call({ call_id: id, start_timestamp: Date.now() }) });
  await signed(route, '/retell/events', { event: 'call_ended', call: call({ call_id: id, transcript }) });
  const analyzed = { event: 'call_analyzed', call: call({ call_id: id, call_analysis: { call_summary: 'Caller wants a cleaning next week.', custom_analysis_data: { intent: 'existing_booking', language: 'en' } } }) };
  await signed(route, '/retell/events', analyzed);
  await signed(route, '/retell/events', analyzed); // duplicate delivery
}

test('staff text goes to the office numbers once per call when both switches are on', async () => {
  const { route, deps } = appWith({ env: { STAFF_TEXT_ALERTS: '1', DASHBOARD_URL: 'https://fn.example', STAFF_ALERT_LINK: 'https://app.svaraa.co/app' }, alerts: { enabled: true, to: ['(555) 555-0142'] } });
  await runCall(route);
  assert.equal(deps.staffSms.sent.length, 1, 'once, despite duplicate call_analyzed');
  const m = deps.staffSms.sent[0];
  assert.equal(m.to, '+15555550142');
  assert.match(m.body, /New call handled by Svaraa/);
  assert.match(m.body, /\(555\) 555-0123/);
  assert.match(m.body, /Caller wants a cleaning next week\./);
  assert.match(m.body, /https:\/\/app\.svaraa\.co\/app/);
  assert.equal(deps.sms.sent.length, 0, 'no patient text');
});

test('no staff text without the env switch, without office numbers, or for an abandoned call', async () => {
  let a = appWith({ alerts: { enabled: true, to: ['+15555550142'] } });
  await runCall(a.route); assert.equal(a.deps.staffSms.sent.length, 0);
  a = appWith({ env: { STAFF_TEXT_ALERTS: '1' }, alerts: { enabled: false, to: ['+15555550142'] } });
  await runCall(a.route); assert.equal(a.deps.staffSms.sent.length, 0);
  a = appWith({ env: { STAFF_TEXT_ALERTS: '1' }, alerts: { enabled: true, to: [] } });
  await runCall(a.route); assert.equal(a.deps.staffSms.sent.length, 0);
  a = appWith({ env: { STAFF_TEXT_ALERTS: '1' }, alerts: { enabled: true, to: ['+15555550142'] } });
  await runCall(a.route, 'hangup', ''); assert.equal(a.deps.staffSms.sent.length, 0);
});

test('urgent calls are labelled and long bodies are capped', () => {
  const body = staffAlertBody({ name: 'Test Dental' }, { emergency_tier: 1, from_number: '+15555550123', caller_name: 'Sam', outcome: 'message_taken', summary: 'x'.repeat(2000) }, '');
  assert.match(body, /^Test Dental: URGENT call/);
  assert.match(body, /Caller: Sam, \(555\) 555-0123/);
  assert.ok(body.length <= 600);
});
