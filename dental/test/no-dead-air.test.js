const test = require('node:test');
const assert = require('node:assert');
const { makeApp, tool } = require('./helpers');
const { toolDefinitions, buildPrompt } = require('../src/prompts/receptionist');
const { NexHealthClient } = require('../src/nexhealth/client');

const never = () => new Promise(() => {});

test('slow schedule read: agent gets the callback fallback within the budget, not silence', async () => {
  const { route, deps } = makeApp({ env: { DENTAL_TOOL_BUDGET_MS: '150' } });
  deps.nex.availableSlots = never;
  const t0 = Date.now();
  const r = await tool(route, 'find_open_slots', { appointment_kind: 'hygiene_recall' });
  assert.ok(Date.now() - t0 < 1000);
  assert.equal(r.slow, true);
  assert.match(r.say, /book_appointment without slot_id/);
  assert.match(r.say, /still checking/, 'tells the agent not to stall');
  // The fallback request then goes through normally.
  const req = await tool(route, 'book_appointment', { appointment_kind: 'hygiene_recall', patient_name: 'Maria Lopez', preferred_times: ['Tuesday morning'] });
  assert.equal(req.status, 'requested');
});

test('third schedule read on one call is not run again', async () => {
  const { route, deps } = makeApp();
  let calls = 0; const orig = deps.nex.availableSlots.bind(deps.nex);
  deps.nex.availableSlots = (...a) => { calls++; return orig(...a); };
  for (let i = 0; i < 2; i++) assert.ok((await tool(route, 'find_open_slots', { appointment_kind: 'hygiene_recall' })).slots);
  const third = await tool(route, 'find_open_slots', { appointment_kind: 'hygiene_recall' });
  assert.equal(third.slow, true);
  assert.match(third.say, /checked twice/);
  assert.equal(calls, 2);
  // A different call starts fresh.
  assert.ok((await tool(route, 'find_open_slots', { appointment_kind: 'hygiene_recall' }, { callId: 'call_2' })).slots);
});

test('booking write that times out: never "booked", desk gets a high-priority check', async () => {
  const { route, deps } = makeApp();
  const slots = await tool(route, 'find_open_slots', { appointment_kind: 'new_patient_exam' });
  deps.nex.createAppointment = async () => { const e = new Error('t'); e.code = 'timeout'; throw e; };
  const r = await tool(route, 'book_appointment', { appointment_kind: 'new_patient_exam', slot_id: slots.slots[0].slot_id,
    new_patient: { first_name: 'Ana', last_name: 'Nguyen', date_of_birth: '1992-02-02', phone: '555-555-0177', email: 'ana@example.com' } });
  assert.equal(r.status, 'requested');
  assert.doesNotMatch(r.say, /booked/);
  const call = await deps.phi.getCall('call_1');
  assert.equal(call.outcome, 'pending_confirmation');
  assert.equal(call.follow_up_status, 'open');
});

test('NexHealth client gives up after its timeout with code "timeout"', async () => {
  const fetchImpl = async (url, opts) => {
    if (String(url).endsWith('/authenticates')) return { ok: true, json: async () => ({ data: { token: 't' } }) };
    return new Promise((_, rej) => opts.signal.addEventListener('abort', () => rej(opts.signal.reason)));
  };
  const c = new NexHealthClient({ apiKey: 'k', fetchImpl, timeoutMs: 50 });
  await assert.rejects(c.availableSlots({ subdomain: 's', location_id: 1 }, { startDate: '2027-01-12' }), (e) => e.code === 'timeout');
});

test('Retell tools: one fixed filler line, short timeouts, prompt bans "still checking"', () => {
  for (const t of toolDefinitions('https://x.test', { live: true }).filter((d) => d.type === 'custom')) {
    assert.ok(t.timeout_ms <= 12000, t.name);
    if (t.speak_during_execution) assert.equal(t.execution_message_type, 'static_text', t.name);
  }
  assert.match(buildPrompt({ live: true }), /never say "still checking"/);
});
