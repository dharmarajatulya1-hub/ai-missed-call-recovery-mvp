const test = require('node:test');
const assert = require('node:assert');
const { NexHealthClient } = require('../src/nexhealth/client');

test('authenticates once, sends version header, bearer token and array params', async () => {
  const seen = [];
  const fetchImpl = async (url, opts) => {
    seen.push({ url: String(url), opts });
    if (String(url).endsWith('/authenticates')) return { ok: true, status: 201, json: async () => ({ code: true, data: { token: 'tok' } }) };
    return { ok: true, status: 200, json: async () => ({ code: true, data: [{ slots: [] }] }) };
  };
  const c = new NexHealthClient({ apiKey: 'key', fetchImpl });
  const loc = { subdomain: 'demo', location_id: 1 };
  await c.availableSlots(loc, { startDate: '2027-01-12', appointmentTypeId: 101, providerIds: [83] });
  await c.availableSlots(loc, { startDate: '2027-01-13', appointmentTypeId: 101 });
  assert.equal(seen.filter((s) => s.url.endsWith('/authenticates')).length, 1);
  const q = new URL(seen[1].url);
  assert.equal(q.pathname, '/available_slots');
  assert.deepEqual(q.searchParams.getAll('lids[]'), ['1']);
  assert.deepEqual(q.searchParams.getAll('pids[]'), ['83']);
  assert.equal(seen[1].opts.headers['Nex-Api-Version'], 'v3.0.0');
  assert.equal(seen[1].opts.headers.Authorization, 'Bearer tok');
  assert.equal(seen[0].opts.headers.Authorization, 'key');
});
