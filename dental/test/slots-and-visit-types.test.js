const test = require('node:test');
const assert = require('node:assert');
const { makeApp, tool } = require('./helpers');
const { checkVisitTypes } = require('../src/nexhealth/visit-types');

const T = (h, m = 0) => `2027-01-13T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00.000-05:00`;
const slot = (h, m) => ({ time: T(h, m), end_time: T(h, m + 30), operatory_id: 1 });

test('find_open_slots offers each time once when several providers are free then (sandbox 2026-12-15)', async () => {
  const { route, deps } = makeApp();
  // Two providers, both free at 9:00 and 9:30; only one at 10:00.
  deps.nex.availableSlots = async () => [
    { lid: 1, pid: 83, slots: [slot(9), slot(9, 30)] },
    { lid: 1, pid: 84, slots: [slot(9), slot(9, 30), slot(10)] }
  ];
  const r = await tool(route, 'find_open_slots', { appointment_kind: 'hygiene_recall' });
  assert.equal(r.slots.length, 3);
  assert.equal(new Set(r.slots.map((s) => s.time)).size, 3, `no repeated times: ${r.slots.map((s) => s.time).join(' | ')}`);
});

function fakeNex({ chairs, slotsByType }) {
  return {
    async request(method, path) { assert.equal(path, '/operatories'); return { data: chairs }; },
    async availableSlots(loc, { appointmentTypeId }) { return [{ pid: 1, slots: Array(slotsByType[appointmentTypeId] || 0).fill({ time: T(9) }) }]; }
  };
}

test('visit-type check flags a type with no chair, and one on a chair with no hours', async () => {
  const nex = fakeNex({
    chairs: [{ id: 1, name: 'OP1', appt_categories: [{ id: 10 }, { id: 30 }] }, { id: 2, name: 'OP2', appt_categories: [] }],
    slotsByType: { 10: 12 }
  });
  const rows = await checkVisitTypes(nex, { subdomain: 's', location_id: 1, provider_ids: [1],
    appointment_types: { new_patient_exam: { id: 10 }, hygiene_recall: { id: 20 }, consult: { id: 30 }, follow_up: { id: 30 } } });
  const by = Object.fromEntries(rows.map((r) => [r.kind, r]));
  assert.equal(rows.length, 3, 'a type shared by two kinds is checked once');
  assert.equal(by.new_patient_exam.ok, true);
  assert.deepEqual(by.new_patient_exam.chairs, ['OP1']);
  assert.equal(by.hygiene_recall.ok, false);
  assert.match(by.hygiene_recall.problem, /not linked to any chair/);
  assert.equal(by.consult.ok, false);
  assert.match(by.consult.problem, /linked to OP1 but no open times/);
});
