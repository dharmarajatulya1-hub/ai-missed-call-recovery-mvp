const test = require('node:test');
const assert = require('node:assert');
const { makeApp, signed, OFFICE, ES_OFFICE } = require('./helpers');
const { createSupabaseOfficeStore } = require('../src/store/office-store');
const { validateSettings } = require('../src/dashboard/settings');

const STAFF = [
  { id: '11111111-1111-4111-8111-111111111111', cognito_sub: 'desk', email: 'd@x.test', office_id: OFFICE, role: 'front_desk' },
  { id: '22222222-2222-4222-8222-222222222222', cognito_sub: 'owner', email: 'o@x.test', office_id: OFFICE, role: 'owner' }
];
const verifyToken = async (t) => ({ desk: { sub: 'desk' }, owner: { sub: 'owner' }, admin: { sub: 'admin', 'cognito:groups': ['svaraa-admins'] } }[t] || null);
const req = (route, method, path, token, body) => route({ method, path, headers: { Authorization: `Bearer ${token}` }, rawBody: body ? JSON.stringify(body) : '' })
  .then((r) => ({ ...r, json: JSON.parse(r.body) }));

test('office settings: owner edits own office, front desk cannot, admin edits any; next inbound call uses it', async () => {
  const { route } = makeApp({ staff: STAFF, verifyToken });
  assert.equal((await req(route, 'GET', `/api/offices/${OFFICE}/settings`, 'desk')).status, 403);
  assert.equal((await req(route, 'GET', `/api/offices/${ES_OFFICE}/settings`, 'owner')).status, 403, 'owner only of their own office');
  assert.deepEqual((await req(route, 'GET', '/api/me', 'owner')).json.editable_offices.map((o) => o.id), [OFFICE]);
  assert.equal((await req(route, 'GET', '/api/me', 'admin')).json.editable_offices.length, 2);

  const cur = await req(route, 'GET', `/api/offices/${OFFICE}/settings`, 'owner');
  assert.equal(cur.status, 200);
  const next = { ...cur.json.dental, new_patient_offer: 'Exam and X-rays for $79.', accepted_insurance: ['Delta Dental PPO', ' ', 'Cigna'] };
  const hours = { ...cur.json.business_hours, sun: { closed: true }, sat: { start: '09:00', end: '13:00' } };
  const saved = await req(route, 'PUT', `/api/offices/${OFFICE}/settings`, 'owner', { timezone: 'America/Los_Angeles', business_hours: hours, dental: next });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.json.dental.accepted_insurance, ['Delta Dental PPO', 'Cigna'], 'blank lines dropped');
  assert.equal(saved.json.timezone, 'America/Los_Angeles');

  const inbound = await signed(route, '/retell/inbound', { event: 'call_inbound', call_inbound: { from_number: '+15555550123', to_number: '+15555550100' } });
  const vars = inbound.json.call_inbound.dynamic_variables;
  assert.equal(vars.new_patient_offer, 'Exam and X-rays for $79.');
  assert.equal(vars.accepted_insurance, 'Delta Dental PPO, Cigna');
  assert.match(vars.hours_weekly, /Saturday 9(:00)? ?AM–1(:00)? ?PM|Saturday 9/);

  const bad = await req(route, 'PUT', `/api/offices/${ES_OFFICE}/settings`, 'admin', { business_hours: { mon: { start: '18:00', end: '09:00' } }, dental: { ai_name: '' } });
  assert.equal(bad.status, 400);
  assert.ok(bad.json.errors.some((e) => /Monday/.test(e)) && bad.json.errors.some((e) => /name callers hear/.test(e)));
});

test('validateSettings: on-call needs a valid number; lengths are capped', () => {
  assert.equal(validateSettings({ dental: { on_call: { enabled: true } } }).ok, false);
  assert.equal(validateSettings({ dental: { on_call: { enabled: true, transfer_number: '(916) 574-9300' } } }).value.dental.on_call.transfer_number, '+19165749300');
  assert.equal(validateSettings({ dental: { faq: 'x'.repeat(3001) } }).ok, false);
  assert.equal(validateSettings({ timezone: 'Mars/Olympus' }).ok, false);
});

test('Supabase updateSettings merges ai_config.dental and keeps other ai_config keys', async () => {
  const calls = [];
  const row = { ai_config: { vertical: 'dental', demo_for: 'x.com', dental: { faq: 'old', ai_name: 'Ava', on_call: { enabled: false } } } };
  const fetchImpl = async (url, opts = {}) => {
    calls.push({ url, method: opts.method || 'GET', body: opts.body && JSON.parse(opts.body) });
    return { ok: true, json: async () => (url.includes('select=ai_config') ? [row] : [{ id: 'b1', name: 'Club', ai_config: row.ai_config }]) };
  };
  const store = createSupabaseOfficeStore({ url: 'https://sb.test', serviceKey: 'k', fetchImpl });
  await store.updateSettings('b1', { timezone: 'America/Los_Angeles', dental: { faq: 'new' } });
  const patch = calls.find((c) => c.method === 'PATCH');
  assert.match(patch.url, /businesses\?id=eq\.b1$/);
  assert.deepEqual(patch.body.ai_config, { vertical: 'dental', demo_for: 'x.com', dental: { faq: 'new', ai_name: 'Ava', on_call: { enabled: false } } });
  assert.equal(patch.body.timezone, 'America/Los_Angeles');
  assert.ok(!('business_hours' in patch.body), 'untouched columns are not sent');
});

test('DynamoDB office store: number lookup, inactive numbers, list, merge-update keeps other ai_config keys', async () => {
  const { createMemoryKv } = require('../src/store/kv');
  const { DYNAMO_SCHEMA } = require('../src/store/dynamo-phi-store');
  const { createDynamoOfficeStore } = require('../src/store/office-store');
  const kv = createMemoryKv(DYNAMO_SCHEMA('svaraa-dental'));
  const store = createDynamoOfficeStore({ kv });
  const id = '33333333-3333-4333-8333-333333333333';
  await store.putOffice({ id, name: 'Club Center Dental', email: 'o@x.test', timezone: 'America/Los_Angeles', active: true,
    appointment_handling_enabled: true, booking_mode: 'capture', ai_config: { vertical: 'dental', test_office: true, dental: { faq: 'old', ai_name: 'Ava' } } }, ['+17077020520']);
  await kv.put('svaraa-dental-items', { pk: 'PHONE#+15550000000', sk: 'OFFICE', office_id: id, active: false });

  const o = await store.getByNumber('+17077020520');
  assert.equal(o.id, id); assert.equal(o.booking_mode, 'request'); assert.equal(o.alert_email, 'o@x.test'); assert.equal(o.dental.ai_name, 'Ava');
  assert.equal(await store.getByNumber('+15550000000'), null, 'inactive number');
  assert.equal(await store.getByNumber('+19999999999'), null);
  assert.deepEqual(await store.listDental(), [{ id, name: 'Club Center Dental' }]);

  const up = await store.updateSettings(id, { timezone: 'America/Chicago', dental: { faq: 'new' } });
  assert.equal(up.timezone, 'America/Chicago'); assert.equal(up.dental.faq, 'new'); assert.equal(up.dental.ai_name, 'Ava');
  const raw = await kv.get('svaraa-dental-items', { pk: `OFFICE#${id}`, sk: 'PROFILE' });
  assert.equal(raw.ai_config.test_office, true, 'other ai_config keys kept');
  assert.equal(await store.updateSettings('44444444-4444-4444-8444-444444444444', { dental: {} }), null);
});
