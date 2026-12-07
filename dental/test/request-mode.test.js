const test = require('node:test');
const assert = require('node:assert');
const { makeApp, tool, ES_OFFICE } = require('./helpers');
const { resolveBookingMode } = require('../src/lib/booking-mode');
const { normalizeOffice } = require('../src/store/office-store');

const NEX = { nexhealth: { location_id: 1 } };

test('booking mode follows the businesses flags (live needs the switch on, live mode and a PMS)', () => {
  assert.equal(resolveBookingMode({ appointment_handling_enabled: true, booking_mode: 'live' }, NEX), 'live');
  assert.equal(resolveBookingMode({ appointment_handling_enabled: false, booking_mode: 'live' }, NEX), 'request');
  assert.equal(resolveBookingMode({ appointment_handling_enabled: true, booking_mode: 'capture' }, NEX), 'request');
  assert.equal(resolveBookingMode({ appointment_handling_enabled: true, booking_mode: 'live' }, {}), 'request', 'no PMS connected');
  assert.equal(resolveBookingMode({ appointment_handling_enabled: true, booking_mode: 'callback' }, NEX), 'request');
  assert.equal(resolveBookingMode({ appointment_handling_enabled: false, booking_mode: 'none' }, NEX), 'request', 'dental never refuses: it notes it down');
});

test('Supabase row -> office: flags resolved, alert email from businesses.email', () => {
  const o = normalizeOffice({ id: 'b1', name: 'Dr. X', email: 'desk@x.test', appointment_handling_enabled: true, booking_mode: 'live',
    call_summary_email_enabled: false, ai_config: { dental: NEX } }, '+15555550100');
  assert.equal(o.booking_mode, 'live');
  assert.equal(o.alert_email, 'desk@x.test');
  assert.equal(o.alerts_enabled, false);
});

test('request mode: schedule tools refuse, book_appointment stores a full request and opens follow-up', async () => {
  const { route, deps } = makeApp();
  const opts = { officeId: ES_OFFICE, callId: 'req_1' };
  for (const name of ['lookup_patient', 'find_open_slots', 'get_upcoming_appointments']) {
    const r = await tool(route, name, { first_name: 'A', last_name: 'B', date_of_birth: '1990-01-01', appointment_kind: 'hygiene_recall', patient_ref: 'pt_x' }, opts);
    assert.equal(r.mode, 'request', name);
  }
  assert.equal(deps.nex.appointments.length, 0, 'no PMS writes');

  const missing = await tool(route, 'book_appointment', { appointment_kind: 'hygiene_recall' }, { ...opts, from: null });
  assert.equal(missing.ok, false, 'needs a name and a number');

  const r = await tool(route, 'book_appointment', {
    appointment_kind: 'hygiene_recall', patient_name: 'Rosa Diaz', is_new_patient: false,
    reason: 'cleaning', preferred_times: ['Tuesday morning', 'Thursday after 3'], slot_id: 'slot_fake'
  }, opts);
  assert.equal(r.status, 'requested');
  const call = await deps.phi.getCall('req_1');
  assert.equal(call.follow_up_status, 'open');
  assert.equal(call.caller_name, 'Rosa Diaz');
  assert.equal(call.reason, 'Existing patient: Cleaning / checkup (cleaning)');
  const { requests } = await deps.phi.callDetail('req_1');
  assert.equal(requests[0].callback_number, '+15555550123', 'falls back to caller ID');
  assert.deepEqual(requests[0].preferred_times, ['Tuesday morning', 'Thursday after 3']);
  assert.equal(deps.nex.appointments.length, 0, 'slot_id is ignored in request mode');
});

test('live office switched off in Supabase => request mode end to end', async () => {
  const { createMemoryOfficeStore } = require('../src/store/office-store');
  const offices = require('../fixtures/offices.json').map((o) => ({ ...o, appointment_handling_enabled: false }));
  const { route, deps } = makeApp({ officeStore: createMemoryOfficeStore(offices) });
  const s = await tool(route, 'find_open_slots', { appointment_kind: 'new_patient_exam' });
  assert.equal(s.mode, 'request');
  const r = await tool(route, 'book_appointment', { appointment_kind: 'new_patient_exam',
    new_patient: { first_name: 'Ana', last_name: 'Nguyen', date_of_birth: '1992-02-02', phone: '555-555-0177', insurance_carrier: 'Delta Dental' } });
  assert.equal(r.status, 'requested');
  const { requests } = await deps.phi.callDetail('call_1');
  assert.equal(requests[0].is_new_patient, true);
  assert.equal(requests[0].callback_number, '+15555550177');
  assert.equal(requests[0].insurance_carrier, 'Delta Dental');
  assert.equal(deps.nex.appointments.length, 0);
});
