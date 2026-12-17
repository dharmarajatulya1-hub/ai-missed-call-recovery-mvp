const test = require('node:test');
const assert = require('node:assert');
const { buildSchedule, statusOf, _metaCache } = require('../src/dashboard/schedule');
const { createMemoryPhiStore } = require('../src/store/phi-store');
const { createDynamoPhiStore, DYNAMO_SCHEMA } = require('../src/store/dynamo-phi-store');
const { createMemoryKv } = require('../src/store/kv');

const loc = { subdomain: 'demo', location_id: 7 };
const office = { id: 'o1', name: 'Club Center Dental' };
function fakeNex() {
  const nex = {
    lookups: 0,
    async appointmentTypes() { return [{ id: 11, name: 'New Patient Appointment' }, { id: 12, name: 'Root Canal' }]; },
    async operatories() { return [{ id: 21, name: 'Op 1' }]; },
    async getPatient(l, id) { nex.lookups++; return { id: Number(id), first_name: 'Leo', last_name: `Alvarez${id}` }; }
  };
  return nex;
}
const rows = [
  { id: 1, patient_id: 501, provider_id: 9, provider_name: 'Dr. Lin', appointment_type_id: 11, operatory_id: 21, start_time: '2026-12-18T17:00:00Z', end_time: '2026-12-18T17:30:00Z', confirmed: true },
  { id: 2, patient_id: 502, provider_id: 9, appointment_type_id: 12, operatory_id: 21, start_time: '2026-12-18T15:00:00Z', end_time: '2026-12-18T16:00:00Z', cancelled: true },
  { id: 3, patient_id: 501, provider_id: 9, appointment_type_id: 12, operatory_id: 21, start_time: '2026-12-18T19:00:00Z', patient_missed: true, deleted: true }
];

test('schedule: names, visit types, chairs, status; deleted visits dropped; sorted', async () => {
  _metaCache.clear();
  const phi = createMemoryPhiStore(); const nex = fakeNex();
  const { appointments, names_pending } = await buildSchedule({ rows, nex, phi, loc, office, now: Date.parse('2026-12-17T00:00:00Z') });
  assert.equal(appointments.length, 2);
  assert.equal(names_pending, 0);
  const [cancelled, booked] = appointments;
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.patient_name, 'Leo Alvarez502');
  assert.equal(booked.kind, 'New Patient Appointment');
  assert.equal(booked.operatory_name, 'Op 1');
  assert.equal(booked.status, 'confirmed');
  assert.equal(booked.booked_by, 'office');
  assert.equal(booked.location_name, 'Club Center Dental');
});

test('patient names are cached: the second load makes no paid lookups', async () => {
  _metaCache.clear();
  const phi = createMemoryPhiStore(); const nex = fakeNex();
  await buildSchedule({ rows, nex, phi, loc, office, now: Date.parse('2026-12-17T00:00:00Z') });
  assert.equal(nex.lookups, 2, 'one lookup per patient, not per visit');
  await buildSchedule({ rows, nex, phi, loc, office, now: Date.parse('2026-12-17T00:00:00Z') });
  assert.equal(nex.lookups, 2);
});

test('the Dynamo store keeps patient names under the office partition', async () => {
  const phi = createDynamoPhiStore({ kv: createMemoryKv(DYNAMO_SCHEMA('svaraa-dental')) });
  await phi.putPatientName('o1', 501, { name: 'Leo Alvarez', is_new: true });
  assert.deepEqual(await phi.getPatientNames('o1', ['501', '999']), { 501: { name: 'Leo Alvarez', is_new: true } });
  assert.deepEqual(await phi.getPatientNames('o2', ['501']), {});
});

test('AI bookings say so and link to the call', async () => {
  _metaCache.clear();
  const phi = createMemoryPhiStore(); const nex = fakeNex();
  await phi.upsertCall('rc_1', { office_id: 'o1', intent: 'new_patient' });
  await phi.saveBooking({ office_id: 'o1', retell_call_id: 'rc_1', nexhealth_appointment_id: '1', nexhealth_patient_id: '501', status: 'confirmed' });
  const { appointments } = await buildSchedule({ rows: [rows[0]], nex, phi, loc, office, now: Date.parse('2026-12-17T00:00:00Z') });
  assert.equal(appointments[0].booked_by, 'ai');
  assert.ok(appointments[0].call_id);
});

test('status order', () => {
  assert.equal(statusOf({ cancelled: true, confirmed: true }), 'cancelled');
  assert.equal(statusOf({ patient_missed: true }), 'no_show');
  assert.equal(statusOf({ checked_out: true }), 'completed');
  assert.equal(statusOf({ checkin_at: 'x' }), 'checked_in');
  assert.equal(statusOf({}), 'scheduled');
  assert.equal(statusOf({ confirmed: true, end_time: '2026-12-01T10:00:00Z' }, Date.parse('2026-12-02T00:00:00Z')), 'completed');
});
