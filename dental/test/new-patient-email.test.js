const test = require('node:test');
const assert = require('node:assert');
const { makeApp, tool } = require('./helpers');

// Dec 16 call on the 707 line: NexHealth refused the new patient (email key missing, phone "caller ID"),
// and the caller heard "I couldn't complete the booking". Ava never asks for an email; these cover the fix.
async function pick(route, opts) {
  const slots = await tool(route, 'find_open_slots', { appointment_kind: 'new_patient_exam', time_of_day: 'morning' }, opts);
  return slots.slots[0].slot_id;
}
const np = (extra) => ({ first_name: 'Pat', last_name: 'Rivera', date_of_birth: '1991-12-14', phone: 'caller ID', ...extra });

test('no email: books with the phone number alone, email sent as null', async () => {
  const { route, deps } = makeApp();
  for (const [i, email] of [undefined, 'not provided', 'none'].entries()) {
    const opts = { callId: `call_np${i}` };
    const slot_id = await pick(route, opts);
    const r = await tool(route, 'book_appointment', { appointment_kind: 'new_patient_exam', slot_id, new_patient: np({ email, last_name: `Rivera${i}` }) }, opts);
    assert.equal(r.status, 'confirmed');
    const p = deps.nex.patients.find((x) => x.last_name === `Rivera${i}`);
    assert.equal(p.email, null);
    assert.ok(p.bio.phone_number, 'phone from the caller ID');
  }
});

test('with an email and "caller ID" as the phone: books, using the caller ID', async () => {
  const { route, deps } = makeApp();
  const slot_id = await pick(route);
  const r = await tool(route, 'book_appointment', { appointment_kind: 'new_patient_exam', slot_id, new_patient: np({ email: ' Pat.Rivera@Example.com ' }) });
  assert.equal(r.status, 'confirmed');
  const p = deps.nex.patients.find((x) => x.last_name === 'Rivera');
  assert.equal(p.email, 'pat.rivera@example.com');
  assert.ok(p.bio.phone_number, 'phone filled from the caller ID');
});

test('practice system refuses the new patient: a request, not a dead end', async () => {
  const { route, deps } = makeApp();
  const slot_id = await pick(route);
  deps.nex.createPatient = async () => { const e = new Error('bad'); e.code = 'request_failed'; e.status = 400; throw e; };
  const r = await tool(route, 'book_appointment', { appointment_kind: 'new_patient_exam', slot_id, new_patient: np({ email: 'pat@example.com' }) });
  assert.equal(r.status, 'request_instead');
  assert.match(r.say, /without slot_id/);
});

test('request without slot_id: "caller ID" as the phone uses the caller ID', async () => {
  const { route, deps } = makeApp();
  const r = await tool(route, 'book_appointment', { appointment_kind: 'new_patient_exam', preferred_times: ['Friday at noon'], new_patient: np({}) });
  assert.equal(r.status, 'requested');
  assert.equal((await deps.phi.getCall('call_1')).outcome, 'requested');
});
