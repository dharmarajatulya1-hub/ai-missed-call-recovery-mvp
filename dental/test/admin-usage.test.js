const test = require('node:test');
const assert = require('node:assert');
const { makeApp, signed, OFFICE, ES_OFFICE } = require('./helpers');

const STAFF = [{ id: '11111111-1111-4111-8111-111111111111', cognito_sub: 'desk-a', email: 'a@x.test', office_id: OFFICE, role: 'front_desk' }];
const verifyToken = async (t) => ({ 'desk-a': { sub: 'desk-a' }, admin: { sub: 'admin', username: 'ops', 'cognito:groups': ['svaraa-admins'] } }[t] || null);
const get = (route, path, token) => route({ method: 'GET', path, headers: { Authorization: `Bearer ${token}` }, rawBody: '' })
  .then((r) => ({ ...r, json: JSON.parse(r.body) }));

const retellCall = (id, office, start, secs, extra = {}) => ({
  call_id: id, from_number: '+15135551234', to_number: '+15555550100', direction: 'inbound', metadata: { office_id: office },
  start_timestamp: start, end_timestamp: start + secs * 1000, disconnection_reason: 'user_hangup',
  transcript: 'Agent: Thanks for calling. User: I need a cleaning next week please.', ...extra
});

test('admin usage: Svaraa admins only, totals across offices, no PHI in the response', async () => {
  const fetched = [];
  const { route } = makeApp({ staff: STAFF, verifyToken, fetchRetellCall: async (id) => { fetched.push(id); return { call_cost: { combined_cost: 9.5, product_costs: [{ product: 'retell_platform', cost: 9.5 }] } }; } });
  const t0 = Date.parse('2027-01-12T15:00:00Z');
  const usage = { call_cost: { combined_cost: 21.4, product_costs: [{ product: 'elevenlabs_tts', cost: 11.2 }, { product: 'gpt_4_1', cost: 10.2 }] },
    llm_token_usage: { values: [1800, 2100, 2400], average: 2100, num_requests: 3 }, latency: { e2e: { p50: 925.5, p90: 1190 } } };
  await signed(route, '/retell/events', { event: 'call_started', call: retellCall('u1', OFFICE, t0, 120) });
  await signed(route, '/retell/events', { event: 'call_ended', call: retellCall('u1', OFFICE, t0, 120, usage) });
  await signed(route, '/retell/events', { event: 'call_started', call: retellCall('u2', ES_OFFICE, t0 + 60000, 60) });
  await signed(route, '/retell/events', { event: 'call_ended', call: retellCall('u2', ES_OFFICE, t0 + 60000, 60) }); // no usage -> backfilled

  assert.equal((await get(route, '/api/admin/usage', 'desk-a')).status, 403, 'office staff are not Svaraa admins');
  const me = await get(route, '/api/me', 'admin');
  assert.equal(me.status, 200);
  assert.equal(me.json.is_admin, true);

  const r = await get(route, '/api/admin/usage?days=7', 'admin');
  assert.equal(r.status, 200);
  const u = r.json;
  assert.equal(u.totals.calls, 2);
  assert.equal(u.totals.minutes, 3);
  assert.equal(u.totals.cost_usd, 0.31, '21.4c + 9.5c backfilled from Retell');
  assert.equal(u.totals.llm_tokens, 6300);
  assert.equal(u.totals.latency_p50_ms, 926);
  assert.deepEqual(fetched, ['u2'], 'only the call missing usage is fetched');
  assert.equal(u.by_office.length, 2);
  assert.ok(u.by_product.find((p) => p.product === 'elevenlabs_tts'));
  const body = JSON.stringify(u);
  for (const phi of ['5135551234', 'cleaning', 'transcript', 'summary', 'from_number']) assert.ok(!body.includes(phi), `no ${phi} in admin payload`);

  // Second load doesn't refetch: the backfill was saved.
  await get(route, '/api/admin/usage?days=7', 'admin');
  assert.deepEqual(fetched, ['u2']);
});

test('admin usage: a token issued before the user joined the admin group still counts via SVARAA_ADMIN_SUBS', async () => {
  const verify = async (t) => ({ stale: { sub: 'phani-sub', username: 'phani' }, other: { sub: 'someone-else' } }[t] || null);
  const { route } = makeApp({ staff: STAFF, verifyToken: verify, env: { SVARAA_ADMIN_SUBS: 'x-sub, phani-sub' } });
  const me = await get(route, '/api/me', 'stale');
  assert.equal(me.status, 200);
  assert.equal(me.json.is_admin, true);
  assert.equal((await get(route, '/api/admin/usage', 'stale')).status, 200);
  assert.notEqual((await get(route, '/api/admin/usage', 'other')).status, 200, 'a non-admin with no offices gets no usage');
});
