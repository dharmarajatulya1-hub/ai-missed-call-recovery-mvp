const test = require('node:test');
const assert = require('node:assert');
const { makeApp, tool, signed, ES_OFFICE } = require('./helpers');

test('new patient: lookup none -> slots -> book -> confirmed after PMS write-back', async () => {
  const { route, deps } = makeApp();
  const look = await tool(route, 'lookup_patient', { first_name: 'Ana', last_name: 'Nguyen', date_of_birth: '1992-02-02' });
  assert.equal(look.match, 'none');
  const slots = await tool(route, 'find_open_slots', { appointment_kind: 'new_patient_exam', time_of_day: 'morning' });
  assert.equal(slots.slots.length, 3);
  assert.match(slots.slots[0].slot_id, /^slot_/);
  assert.ok(!('provider_id' in slots.slots[0]), 'raw PMS ids never reach the model');
  const booked = await tool(route, 'book_appointment', {
    appointment_kind: 'new_patient_exam', slot_id: slots.slots[0].slot_id,
    new_patient: { first_name: 'Ana', last_name: 'Nguyen', date_of_birth: '1992-02-02', phone: '555-555-0177', email: 'ana@example.com' }
  });
  assert.equal(booked.status, 'confirmed');
  assert.ok(booked.time);
  assert.equal(deps.nex.appointments.length, 1);
  assert.equal((await deps.phi.getCall('call_1')).outcome, 'booked');
});

test('existing patient: single match, upcoming appointments, duplicate names => multiple', async () => {
  const { route } = makeApp();
  const one = await tool(route, 'lookup_patient', { first_name: 'Maria', last_name: 'Lopez', date_of_birth: '1986-04-12' });
  assert.equal(one.match, 'single');
  assert.equal(one.first_name, 'Maria');
  // DOB is not echoed back: no birth-date field, and no value holds the date in any common format.
  // (Checked per field: a substring check on the whole JSON tripped when the random patient_ref contained "1986".)
  assert.ok(!Object.keys(one).some((k) => /dob|birth/i.test(k)), 'no birth-date field');
  const DOB_FORMS = ['1986-04-12', '04/12/1986', '4/12/1986', '19860412', '1986/04/12', 'April 12, 1986'];
  for (const [k, v] of Object.entries(one)) {
    const text = typeof v === 'string' ? v : JSON.stringify(v);
    assert.ok(!DOB_FORMS.some((f) => text.includes(f)), `DOB is not echoed back (field ${k})`);
    if (k !== 'patient_ref') assert.ok(!String(text).includes('1986'), `DOB year is not echoed back (field ${k})`);
  }
  const dup = await tool(route, 'lookup_patient', { first_name: 'James', last_name: 'Carter', date_of_birth: '1979-09-30' });
  assert.equal(dup.match, 'multiple');

  const slots = await tool(route, 'find_open_slots', { appointment_kind: 'hygiene_recall' });
  await tool(route, 'book_appointment', { appointment_kind: 'hygiene_recall', slot_id: slots.slots[0].slot_id, patient_ref: one.patient_ref });
  const up = await tool(route, 'get_upcoming_appointments', { patient_ref: one.patient_ref });
  assert.equal(up.appointments.length, 1);
  const change = await tool(route, 'request_change', { patient_ref: one.patient_ref, appointment_ref: up.appointments[0].appointment_ref, action: 'reschedule', preferred_times: ['next Tuesday morning'] });
  assert.equal(change.ok, true);
});

test('booked slot disappears from the next search; refs from another call do not resolve', async () => {
  const { route } = makeApp();
  const a = await tool(route, 'find_open_slots', { appointment_kind: 'hygiene_recall' });
  const p = await tool(route, 'lookup_patient', { first_name: 'Maria', last_name: 'Lopez', date_of_birth: '1986-04-12' });
  await tool(route, 'book_appointment', { appointment_kind: 'hygiene_recall', slot_id: a.slots[0].slot_id, patient_ref: p.patient_ref });
  const b = await tool(route, 'find_open_slots', { appointment_kind: 'hygiene_recall' });
  assert.notEqual(b.slots[0].time, a.slots[0].time);
  const other = await tool(route, 'book_appointment', { appointment_kind: 'hygiene_recall', slot_id: b.slots[0].slot_id, patient_ref: p.patient_ref }, { callId: 'call_2' });
  assert.equal(other.ok, false);
});

test('PMS write-back failure => failed + urgent message for the team', async () => {
  const { route, deps } = makeApp({ env: { MOCK_FAIL_INSERTION: '1' } });
  const p = await tool(route, 'lookup_patient', { first_name: 'Maria', last_name: 'Lopez', date_of_birth: '1986-04-12' });
  const s = await tool(route, 'find_open_slots', { appointment_kind: 'hygiene_recall' });
  const r = await tool(route, 'book_appointment', { appointment_kind: 'hygiene_recall', slot_id: s.slots[0].slot_id, patient_ref: p.patient_ref });
  assert.equal(r.status, 'failed');
  const msgs = await deps.phi.listMessages('6f1c2a7e-0000-4000-8000-000000000001');
  assert.ok(msgs.some((m) => m.urgency === 'high'));
});

test('slow write-back => pending (never claims booked)', async () => {
  const { route } = makeApp({ env: { MOCK_INSERTION_DELAY_MS: '1000' }, waitForInsertionMs: 200 });
  const p = await tool(route, 'lookup_patient', { first_name: 'Maria', last_name: 'Lopez', date_of_birth: '1986-04-12' });
  const s = await tool(route, 'find_open_slots', { appointment_kind: 'hygiene_recall' });
  const r = await tool(route, 'book_appointment', { appointment_kind: 'hygiene_recall', slot_id: s.slots[0].slot_id, patient_ref: p.patient_ref });
  assert.equal(r.status, 'pending');
});

test('request-mode office stores a request instead of writing to the PMS', async () => {
  const { route, deps } = makeApp();
  const r = await tool(route, 'book_appointment', {
    appointment_kind: 'new_patient_exam', preferred_times: ['martes por la mañana'],
    new_patient: { first_name: 'Rosa', last_name: 'Diaz', date_of_birth: '1990-01-01', phone: '5555550188' }
  }, { officeId: ES_OFFICE, callId: 'call_es' });
  assert.equal(r.status, 'requested');
  assert.equal(deps.nex.appointments.length, 0);
});

test('NexHealth webhook requires the token', async () => {
  const { route } = makeApp();
  const r = await route({ method: 'POST', path: '/nexhealth/webhook', headers: {}, rawBody: '{}' });
  assert.equal(r.status, 401);
});
