const test = require('node:test');
const assert = require('node:assert');
const { makeApp, OFFICE, ES_OFFICE } = require('./helpers');

const STAFF = [
  { id: '11111111-1111-4111-8111-111111111111', cognito_sub: 'desk-a', email: 'a@x.test', office_id: OFFICE, role: 'front_desk' },
  { id: '11111111-1111-4111-8111-111111111111', cognito_sub: 'desk-a', email: 'a@x.test', office_id: ES_OFFICE, role: 'front_desk' }
];
const get = (route, p, tok = 'desk-a') => route({ method: 'GET', path: p, headers: tok ? { Authorization: `Bearer ${tok}` } : {}, rawBody: '' })
  .then((r) => ({ status: r.status, json: JSON.parse(r.body) }));

test('GET /api/schedule: reads the practice system for a linked office; says so when not linked', async () => {
  const { route, deps } = makeApp({ staff: STAFF, verifyToken: async (t) => (t === 'desk-a' ? { sub: t } : null) });
  assert.equal((await get(route, '/api/schedule', null)).status, 401);
  assert.equal((await get(route, '/api/schedule?office_id=00000000-0000-4000-8000-000000000999')).status, 403);

  const office = await deps.officeStore.getById(OFFICE);
  const linked = !!office.dental?.nexhealth?.location_id;
  const tomorrow = '2027-01-13'; // makeApp's clock is 2027-01-12
  const r = await get(route, `/api/schedule?office_id=${OFFICE}&from=${tomorrow}&days=7`);
  assert.equal(r.status, 200);
  assert.equal(r.json.connected, linked);
  if (linked) {
    assert.ok(r.json.appointments.length > 0, 'the fictional schedule comes through the NexHealth path');
    const a = r.json.appointments[0];
    assert.ok(a.start_time && a.end_time && a.id);
    assert.equal(typeof a.booked_by_ai, 'boolean');
    assert.ok(r.json.appointments.every((x, i, arr) => !i || arr[i - 1].start_time <= x.start_time), 'sorted by time');
  }
  const es = await deps.officeStore.getById(ES_OFFICE);
  if (!es.dental?.nexhealth?.location_id) {
    const n = await get(route, `/api/schedule?office_id=${ES_OFFICE}`);
    assert.deepEqual([n.status, n.json.connected, n.json.appointments.length], [200, false, 0]);
  }
});
