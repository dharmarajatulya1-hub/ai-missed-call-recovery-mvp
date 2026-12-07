const test = require('node:test');
const assert = require('node:assert');
const { sign } = require('../src/retell/verify');
const { createMemoryKv } = require('../src/store/kv');
const { DYNAMO_SCHEMA } = require('../src/store/dynamo-phi-store');
const { createMemoryOfficeStore } = require('../src/store/office-store');

test('Lambda handler with the production (DynamoDB) wiring: inbound, tool, events, dashboard query string', async () => {
  const kv = createMemoryKv(DYNAMO_SCHEMA('svaraa-dental'));
  const offices = require('../fixtures/offices.json');
  globalThis.__svaraaOverrides = { kv, officeStore: createMemoryOfficeStore(offices), verifyToken: async (t) => (t === 'tok' ? { sub: 's1' } : null) };
  Object.assign(process.env, { PHI_BACKEND: 'dynamodb', RETELL_API_KEY: 'k', NODE_ENV: 'production', DENTAL_SILENT: '1' });
  delete require.cache[require.resolve('../src/lambda')];
  const { handler } = require('../src/lambda');
  const call = (path, body, extra = {}) => {
    const raw = JSON.stringify(body);
    return handler({ rawPath: path, requestContext: { http: { method: 'POST' } }, headers: { 'x-retell-signature': sign(raw, 'k', Date.now()) }, body: raw, ...extra });
  };
  const inbound = await call('/retell/inbound', { event: 'call_inbound', call_inbound: { from_number: '+15555550123', to_number: '+15555550200' } });
  const vars = JSON.parse(inbound.body).call_inbound;
  assert.equal(vars.dynamic_variables.booking_mode, 'request');
  const c = { call_id: 'L1', from_number: '+15555550123', direction: 'inbound', metadata: vars.metadata };
  await call('/retell/events', { event: 'call_started', call: { ...c, start_timestamp: Date.now() } });
  const t = await call('/retell/tools/book_appointment', { name: 'book_appointment', args: { appointment_kind: 'hygiene_recall', patient_name: 'Test Person' }, call: c });
  assert.equal(JSON.parse(t.body).status, 'requested');
  await call('/retell/events', { event: 'call_analyzed', call: { ...c, call_analysis: { call_summary: 'Test.' } } });

  const officeId = vars.metadata.office_id;
  await kv.put('svaraa-dental-items', { pk: 'STAFF#s1', sk: `OFFICE#${officeId}`, id: 's1', cognito_sub: 's1', email: 'e@x.test', office_id: officeId, role: 'owner', active: true });
  const list = await handler({ rawPath: '/api/calls', rawQueryString: 'status=open', requestContext: { http: { method: 'GET' } }, headers: { authorization: 'Bearer tok' }, body: '' });
  const calls = JSON.parse(list.body).calls;
  assert.equal(calls.length, 1);
  assert.equal(calls[0].caller_name, 'Test Person');
  const none = await handler({ rawPath: '/api/calls', rawQueryString: 'status=booked', requestContext: { http: { method: 'GET' } }, headers: { authorization: 'Bearer tok' }, body: '' });
  assert.equal(JSON.parse(none.body).calls.length, 0, 'query string reaches the router');
  delete globalThis.__svaraaOverrides;
});
