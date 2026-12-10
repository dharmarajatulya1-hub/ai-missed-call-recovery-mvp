const test = require('node:test');
const assert = require('node:assert');
const { makeApp, tool, OFFICE } = require('./helpers');
const { validateSettings } = require('../src/dashboard/settings');
const { handleNexHealthEvent } = require('../src/router');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Books Maria an appointment two days out (2027-01-14), then lists it on a fresh call.
async function setup(rules) {
  const app = makeApp();
  if (rules) await app.deps.officeStore.updateSettings(OFFICE, { dental: { booking_rules: rules } });
  const { route } = app;
  const p = await tool(route, 'lookup_patient', { first_name: 'Maria', last_name: 'Lopez', date_of_birth: '1986-04-12' }, { callId: 'book' });
  const s = await tool(route, 'find_open_slots', { appointment_kind: 'hygiene_recall', preferred_date: '2027-01-14' }, { callId: 'book' });
  await tool(route, 'book_appointment', { appointment_kind: 'hygiene_recall', slot_id: s.slots[0].slot_id, patient_ref: p.patient_ref }, { callId: 'book' });
  const me = await tool(route, 'lookup_patient', { first_name: 'Maria', last_name: 'Lopez', date_of_birth: '1986-04-12' });
  const up = await tool(route, 'get_upcoming_appointments', { patient_ref: me.patient_ref });
  return { ...app, appt: up.appointments[0], nexAppt: app.deps.nex.appointments[0] };
}

test('changes default to a request for the team (rules off)', async () => {
  const { route, deps, appt, nexAppt } = await setup();
  const r = await tool(route, 'change_appointment', { appointment_ref: appt.appointment_ref, action: 'cancel' });
  assert.equal(r.mode, 'request');
  assert.equal(nexAppt.cancelled, false, 'nothing written to the PMS');
  assert.match((await deps.phi.listMessages(OFFICE)).at(-1).note, /Cancel request/);
});

test('self-cancel on: cancels in NexHealth, call marked cancelled, confirm webhook settles it', async () => {
  const { route, deps, appt, nexAppt } = await setup({ self_cancel: true });
  const r = await tool(route, 'change_appointment', { appointment_ref: appt.appointment_ref, action: 'cancel' });
  assert.equal(r.status, 'cancelled');
  assert.equal(nexAppt.cancelled, true);
  const call = await deps.phi.getCall('call_1');
  assert.equal(call.outcome, 'cancelled');
  assert.equal(call.follow_up_status, 'none');
  await sleep(150);
  assert.equal((await deps.phi.getBookingByAppointment(`change:${nexAppt.id}`)).status, 'confirmed');
});

test('too close to the visit: request, not a PMS write', async () => {
  const { route, appt, nexAppt } = await setup({ self_cancel: true, change_min_hours: 96 });
  const r = await tool(route, 'change_appointment', { appointment_ref: appt.appointment_ref, action: 'cancel' });
  assert.equal(r.mode, 'request');
  assert.equal(nexAppt.cancelled, false);
});

test('self-reschedule: slots with the same dentist, then the appointment moves', async () => {
  const { route, deps, appt, nexAppt } = await setup({ self_reschedule: true });
  const before = nexAppt.start_time;
  const s = await tool(route, 'find_open_slots', { appointment_kind: 'hygiene_recall', preferred_date: '2027-01-18', appointment_ref: appt.appointment_ref });
  assert.ok(s.slots.length);
  const r = await tool(route, 'change_appointment', { appointment_ref: appt.appointment_ref, action: 'reschedule', slot_id: s.slots[0].slot_id });
  assert.equal(r.status, 'rescheduled');
  assert.notEqual(nexAppt.start_time, before);
  assert.equal(deps.nex.appointments.length, 1, 'moved, not re-booked');
  assert.equal((await deps.phi.getCall('call_1')).outcome, 'rescheduled');
});

test('PMS refuses the move (unsupported system): falls back to a request with the chosen time', async () => {
  const { route, deps, appt } = await setup({ self_reschedule: true });
  deps.nex.failUpdate = true;
  const s = await tool(route, 'find_open_slots', { appointment_kind: 'hygiene_recall', preferred_date: '2027-01-18', appointment_ref: appt.appointment_ref });
  const r = await tool(route, 'change_appointment', { appointment_ref: appt.appointment_ref, action: 'reschedule', slot_id: s.slots[0].slot_id });
  assert.equal(r.mode, 'request');
  assert.match((await deps.phi.listMessages(OFFICE)).at(-1).note, /Reschedule request.*prefers/);
});

test('change that fails in the PMS later: desk gets a high-priority message, call reopens', async () => {
  const { route, deps, appt, nexAppt } = await setup({ self_cancel: true });
  deps.nex.onWebhook = () => {}; // hold the mock's success webhook
  await tool(route, 'change_appointment', { appointment_ref: appt.appointment_ref, action: 'cancel' });
  await handleNexHealthEvent({ event_name: 'appointment_updated.failed', data: { appointment: { id: nexAppt.id } } }, deps);
  const m = (await deps.phi.listMessages(OFFICE)).at(-1);
  assert.equal(m.urgency, 'high');
  assert.match(m.note, /cancellation did not reach the schedule/);
  assert.equal((await deps.phi.getCall('call_1')).follow_up_status, 'open');
});

test('visit types the office keeps for the team become requests', async () => {
  const { route, deps } = makeApp();
  await deps.officeStore.updateSettings(OFFICE, { dental: { booking_rules: { bookable_kinds: ['hygiene_recall'] } } });
  assert.equal((await tool(route, 'find_open_slots', { appointment_kind: 'new_patient_exam' })).mode, 'request');
  assert.ok((await tool(route, 'find_open_slots', { appointment_kind: 'hygiene_recall' })).slots.length);
});

test('settings: booking rules validated', () => {
  assert.equal(validateSettings({ dental: { booking_rules: { bookable_kinds: ['root_canal'] } } }).ok, false);
  assert.equal(validateSettings({ dental: { booking_rules: { change_min_hours: 500 } } }).ok, false);
  const ok = validateSettings({ dental: { booking_rules: { bookable_kinds: ['hygiene_recall', 'hygiene_recall'], self_cancel: true, change_min_hours: '48' } } });
  assert.deepEqual(ok.value.dental.booking_rules, { self_cancel: true, self_reschedule: false, bookable_kinds: ['hygiene_recall'], change_min_hours: 48 });
});
