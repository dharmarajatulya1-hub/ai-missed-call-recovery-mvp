const test = require('node:test');
const assert = require('node:assert');
const { makeApp, tool, signed, OFFICE } = require('./helpers');
const { toolDefinitions, buildPrompt } = require('../src/prompts/receptionist');
const { validateSettings } = require('../src/dashboard/settings');

const OPEN = '2027-01-12T15:00:00Z';   // Tue 10:00 ET
const CLOSED = '2027-01-16T03:00:00Z'; // Fri 22:00 ET

async function enable(deps, staff_transfer = { enabled: true, number: '+15555550102' }) {
  await deps.officeStore.updateSettings(OFFICE, { dental: { staff_transfer } });
}

test('transfer_to_staff: off by default, so the agent takes a message', async () => {
  const { route } = makeApp({ now: OPEN });
  const r = await tool(route, 'transfer_to_staff', { summary: 'question about a bill' });
  assert.equal(r.action, 'take_message');
  assert.equal(r.transfer_number, undefined);
});

test('transfer_to_staff: open + enabled => transfer to the desk number, once per call', async () => {
  const { route, deps } = makeApp({ now: OPEN });
  await enable(deps);
  const r = await tool(route, 'transfer_to_staff', { summary: 'wants to talk about her bill', caller_name: 'Maria' });
  assert.equal(r.action, 'transfer');
  assert.equal(r.transfer_number, '+15555550102');
  const call = await deps.phi.getCall('call_1');
  assert.match(call.reason, /Asked for a person/);
  assert.equal(call.caller_name, 'Maria');
  // A transfer that didn't connect comes back here: no second ring-out.
  const again = await tool(route, 'transfer_to_staff', { summary: 'wants to talk about her bill' });
  assert.equal(again.action, 'take_message');
  assert.match(again.say, /did not connect/);
});

test('transfer_to_staff: closed => message, even when enabled', async () => {
  const { route, deps } = makeApp({ now: CLOSED });
  await enable(deps);
  const r = await tool(route, 'transfer_to_staff', { summary: 'wants a person' });
  assert.equal(r.action, 'take_message');
  assert.match(r.say, /closed/);
});

test('transfer_to_staff: enabled with no own number falls back to the office transfer line', async () => {
  const { route, deps } = makeApp({ now: OPEN });
  await enable(deps, { enabled: true });
  const r = await tool(route, 'transfer_to_staff', { summary: 'wants a person' });
  assert.equal(r.transfer_number, '+15555550101');
});

test('transfer_call is a warm transfer with a private briefing and no PHI', () => {
  for (const live of [true, false]) {
    const defs = toolDefinitions('https://x.test', { live });
    const t = defs.find((d) => d.name === 'transfer_call');
    assert.equal(t.transfer_option.type, 'warm_transfer');
    assert.equal(t.transfer_option.private_handoff_option.type, 'prompt');
    assert.match(t.transfer_option.private_handoff_option.prompt, /No date of birth/);
    assert.ok(t.transfer_option.transfer_ring_duration_ms <= 30000);
    assert.match(t.transfer_destination.prompt, /transfer_to_staff/);
    assert.ok(defs.some((d) => d.name === 'transfer_to_staff'), 'available in request mode too');
  }
  assert.match(buildPrompt(), /call transfer_to_staff/);
});

test('call_ended with call_transfer marks the call transferred, no follow-up', async () => {
  const { route, deps } = makeApp({ now: OPEN });
  await enable(deps);
  await tool(route, 'transfer_to_staff', { summary: 'wants a person' });
  await signed(route, '/retell/events', { event: 'call_ended', call: { call_id: 'call_1', direction: 'inbound', from_number: '+15555550123', to_number: '+15555550100',
    start_timestamp: 1, end_timestamp: 60001, disconnection_reason: 'call_transfer', transcript: 'Agent: Let me connect you with the team. User: thanks', metadata: { office_id: OFFICE } } });
  const call = await deps.phi.getCall('call_1');
  assert.equal(call.outcome, 'transferred');
  assert.equal(call.follow_up_status, 'none');
});

test('settings: staff transfer needs a valid number when switched on', () => {
  assert.equal(validateSettings({ dental: { staff_transfer: { enabled: true } } }).ok, false);
  assert.equal(validateSettings({ dental: { staff_transfer: { enabled: false, number: 'abc' } } }).ok, false);
  const ok = validateSettings({ dental: { staff_transfer: { enabled: true, number: '(555) 555-0102' } } });
  assert.deepEqual(ok.value.dental.staff_transfer, { enabled: true, number: '+15555550102' });
});
