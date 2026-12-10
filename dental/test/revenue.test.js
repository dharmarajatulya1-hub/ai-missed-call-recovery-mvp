const test = require('node:test');
const assert = require('node:assert');
const { makeApp, OFFICE, ES_OFFICE } = require('./helpers');
const { computeRevenue, kindOf, visitValues } = require('../src/dashboard/revenue');
const { validateSettings } = require('../src/dashboard/settings');

const HOURS = { mon: { start: '08:00', end: '17:00' }, tue: { start: '08:00', end: '17:00' }, wed: { start: '08:00', end: '17:00' },
  thu: { start: '08:00', end: '17:00' }, fri: { start: '08:00', end: '17:00' }, sat: { closed: true }, sun: { closed: true } };
const office = { id: 'o1', timezone: 'America/New_York', business_hours: HOURS, dental: {} };
const NOW = new Date('2027-01-12T15:00:00Z');
const at = (iso) => ({ office_id: 'o1', direction: 'inbound', started_at: iso });

test('kindOf reads the booking label; falls back on intent', () => {
  assert.equal(kindOf({ reason: 'New patient: New patient exam' }), 'new_patient_exam');
  assert.equal(kindOf({ reason: 'Existing patient: Cleaning / checkup (sensitive tooth)' }), 'hygiene_recall');
  assert.equal(kindOf({ intent: 'emergency' }), 'emergency_exam');
  assert.equal(kindOf({ reason: 'Message: billing' }), 'follow_up');
});

test('computeRevenue: AI bookings, team-confirmed requests, open pipeline, after hours, window', () => {
  const calls = [
    { ...at('2027-01-11T15:00:00Z'), outcome: 'booked', follow_up_status: 'booked', reason: 'New patient: New patient exam', intent: 'new_patient' },
    { ...at('2027-01-11T02:00:00Z'), outcome: 'requested', follow_up_status: 'booked', reason: 'Existing patient: Cleaning / checkup' }, // 9 PM Sun: after hours
    { ...at('2027-01-07T16:00:00Z'), outcome: 'requested', follow_up_status: 'open', reason: 'New patient: New patient exam', intent: 'new_patient' },
    { ...at('2027-01-06T16:00:00Z'), outcome: 'rescheduled', follow_up_status: 'none', reason: 'Moved appointment' },
    { ...at('2027-01-06T17:00:00Z'), outcome: 'abandoned' },
    { ...at('2026-11-01T15:00:00Z'), outcome: 'booked', reason: 'New patient: New patient exam' }, // outside 30 days
    { ...at('2027-01-08T15:00:00Z'), direction: 'outbound', outcome: 'requested', follow_up_status: 'booked', reason: 'Existing patient: Cleaning / checkup' },
    { ...at('2027-01-08T15:00:00Z'), office_id: 'other', outcome: 'booked' } // office the user can't see
  ];
  const { totals: t, by_kind } = computeRevenue(calls, { o1: office }, { now: NOW, days: 30 });
  assert.equal(t.won, 3);
  assert.equal(t.won_by_ai, 1);
  assert.equal(t.won_by_team, 2);
  assert.equal(t.won_from_outreach, 1);
  assert.equal(t.new_patients, 1);
  assert.equal(t.estimated_value, 300 + 200 + 200);
  assert.equal(t.pipeline, 1);
  assert.equal(t.pipeline_value, 300);
  assert.equal(t.kept, 1);
  assert.equal(t.calls, 4, 'inbound, not abandoned, in window');
  assert.equal(t.after_hours, 1);
  assert.equal(by_kind.hygiene_recall.won, 2);
});

test('office visit values override the defaults', () => {
  const o = { ...office, dental: { visit_values: { new_patient_exam: 500 } } };
  assert.equal(visitValues(o).new_patient_exam, 500);
  assert.equal(visitValues(o).hygiene_recall, 200);
  const r = computeRevenue([{ ...at('2027-01-11T15:00:00Z'), outcome: 'booked', reason: 'New patient: New patient exam' }], { o1: o }, { now: NOW });
  assert.equal(r.totals.estimated_value, 500);
});

const STAFF = [{ id: '22222222-2222-4222-8222-222222222222', cognito_sub: 'owner', email: 'o@x.test', office_id: OFFICE, role: 'owner' }];
const verifyToken = async (t) => (t === 'owner' ? { sub: 'owner' } : null);
const get = (route, path) => route({ method: 'GET', path, headers: { Authorization: 'Bearer owner' }, rawBody: '' }).then((r) => ({ ...r, json: JSON.parse(r.body) }));

test('GET /api/revenue: own offices only, PHI-free totals', async () => {
  const { route, deps } = makeApp({ staff: STAFF, verifyToken });
  await deps.phi.upsertCall('r1', { office_id: OFFICE, direction: 'inbound', started_at: '2027-01-11T15:00:00Z', outcome: 'booked',
    reason: 'New patient: New patient exam', intent: 'new_patient', caller_name: 'Ana Nguyen', from_number: '+15555550177' });
  await deps.phi.upsertCall('r2', { office_id: ES_OFFICE, direction: 'inbound', started_at: '2027-01-11T15:00:00Z', outcome: 'booked' });
  const r = await get(route, '/api/revenue?days=30');
  assert.equal(r.status, 200);
  assert.equal(r.json.totals.won, 1);
  assert.equal(r.json.totals.new_patients, 1);
  assert.equal(r.json.estimate, true);
  assert.ok(!JSON.stringify(r.json).includes('Nguyen') && !JSON.stringify(r.json).includes('0177'), 'no names or numbers');
  assert.equal((await get(route, `/api/revenue?office_id=${ES_OFFICE}`)).status, 403);
});

test('settings: visit values are whole dollars', () => {
  assert.equal(validateSettings({ dental: { visit_values: { hygiene_recall: -5 } } }).ok, false);
  assert.equal(validateSettings({ dental: { visit_values: { hygiene_recall: 12.5 } } }).ok, false);
  assert.deepEqual(validateSettings({ dental: { visit_values: { hygiene_recall: '180', consult: '' } } }).value.dental.visit_values, { hygiene_recall: 180 });
});
