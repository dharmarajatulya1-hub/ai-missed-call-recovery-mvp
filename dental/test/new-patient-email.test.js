const test = require('node:test');
const assert = require('node:assert');
const { makeApp, tool } = require('./helpers');

// Dec 16 call on the 707 line: NexHealth refused the new patient (no valid email), and the
// caller heard "I couldn't complete the booking". These cover the fix.
async function pick(route) {
  const slots = await tool(route, 'find_open_slots', { appointment_kind: 'new_patient_exam', time_of_day: 'morning' });
  return slots.slots[0].slot_id;
}
const np = (extra) => ({ first_name: 'Pat', last_name: 'Rivera', date_of_birth: '1991-12-14', phone: 'caller ID', ...extra });

test('no email: asks for one instead of failing, and nothing is written to the schedule', async () => {
  const { route, deps } = makeApp();
  const slot_id = await pick(route);
  for (const email of [undefined, 'not provided', 'none']) {
    const r = await tool(route, 'book_appointment', { appointment_kind: 'new_patient_exam', slot_id, new_patient: np({ email }) });
    assert.equal(r.status, 'needs_email');
    assert.match(r.say, /email/);
  }
  assert.equal(deps.nex.patients.filter((p) => p.last_name === 'Rivera').length, 0);
  assert.equal(deps.nex.appointments.length, 0);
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
