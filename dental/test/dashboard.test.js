const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const { makeApp, tool, signed, OFFICE, ES_OFFICE } = require('./helpers');
const { createCognitoVerifier } = require('../src/dashboard/auth');
const { alertEmail } = require('../src/notify/email');

const STAFF = [
  { id: '11111111-1111-4111-8111-111111111111', cognito_sub: 'desk-a', email: 'a@x.test', office_id: OFFICE, role: 'front_desk' },
  { id: '22222222-2222-4222-8222-222222222222', cognito_sub: 'owner', email: 'o@x.test', office_id: OFFICE, role: 'owner' },
  { id: '22222222-2222-4222-8222-222222222222', cognito_sub: 'owner', email: 'o@x.test', office_id: ES_OFFICE, role: 'owner' }
];
const verifyToken = async (t) => (['desk-a', 'owner', 'stranger'].includes(t) ? { sub: t } : null);
const get = (route, path, token) => route({ method: 'GET', path, headers: token ? { Authorization: `Bearer ${token}` } : {}, rawBody: '' })
  .then((r) => ({ ...r, json: r.headers['content-type'].includes('json') ? JSON.parse(r.body) : null }));
const post = (route, path, token, body) => route({ method: 'POST', path, headers: { Authorization: `Bearer ${token}` }, rawBody: JSON.stringify(body) })
  .then((r) => ({ ...r, json: JSON.parse(r.body) }));

async function seed(route) {
  // Request-mode call at the Spanish office, and an emergency at the live office.
  await tool(route, 'book_appointment', { appointment_kind: 'hygiene_recall', patient_name: 'Rosa Diaz', reason: 'cleaning', preferred_times: ['Tue am'] },
    { officeId: ES_OFFICE, callId: 'c_es' });
  await signed(route, '/retell/events', { event: 'call_analyzed', call: { call_id: 'c_es', metadata: { office_id: ES_OFFICE },
    call_analysis: { call_summary: 'Rosa wants a cleaning next week.' } } });
  await tool(route, 'escalate_emergency', { tier: 2, summary: 'Knocked out tooth', patient_name: 'Sam Lee' }, { callId: 'c_em' });
  await signed(route, '/retell/events', { event: 'call_analyzed', call: { call_id: 'c_em', metadata: { office_id: OFFICE }, call_analysis: { call_summary: 'Urgent.' } } });
}

test('dashboard: auth required, per-office scoping, list + detail + follow-up, audit log', async () => {
  const { route, deps } = makeApp({ staff: STAFF, verifyToken });
  await seed(route);

  assert.equal((await get(route, '/api/calls')).status, 401);
  assert.equal((await get(route, '/api/calls', 'bogus')).status, 401);
  assert.equal((await get(route, '/api/calls', 'stranger')).status, 401, 'valid login but no office => no access');

  const desk = await get(route, '/api/calls', 'desk-a');
  assert.deepEqual(desk.json.calls.map((c) => c.retell_call_id), ['c_em'], 'front desk sees only their office');
  assert.equal((await get(route, `/api/calls?office_id=${ES_OFFICE}`, 'desk-a')).status, 403);

  const owner = await get(route, '/api/calls?status=open', 'owner');
  assert.equal(owner.json.calls.length, 2, 'owner of two locations sees both');
  const es = owner.json.calls.find((c) => c.retell_call_id === 'c_es');
  assert.equal(es.caller_name, 'Rosa Diaz');
  assert.equal(es.summary, 'Rosa wants a cleaning next week.');

  assert.equal((await get(route, `/api/calls/${es.id}`, 'desk-a')).status, 404, 'other office call is invisible');
  const detail = await get(route, `/api/calls/${es.id}`, 'owner');
  assert.equal(detail.json.requests[0].patient_name, 'Rosa Diaz');
  assert.ok(!('recording_s3_key' in detail.json.call));

  assert.equal((await post(route, `/api/calls/${es.id}/follow-up`, 'owner', { status: 'deleted' })).status, 400);
  const done = await post(route, `/api/calls/${es.id}/follow-up`, 'owner', { status: 'booked' });
  assert.equal(done.json.follow_up_status, 'booked');
  const open = await get(route, '/api/calls?status=open', 'owner');
  assert.equal(open.json.calls.length, 1);
  const exp = await get(route, '/api/calls?purpose=export', 'owner');
  assert.equal(exp.status, 200);
  assert.match(exp.headers['strict-transport-security'], /max-age=/);
  if (!deps.phi._dump) return; // dynamo store: access log covered in dynamo-store.test.js
  const msgs = deps.phi._dump().access;
  assert.ok(msgs.some((a) => a.action === 'view_call' && a.target_id === es.id));
  assert.ok(msgs.some((a) => a.action === 'follow_up_booked'));
  assert.ok(msgs.some((a) => a.action === 'export_calls'), 'CSV export is logged as its own action');
});

test('classic dashboard page (/app/classic) is served without PHI and with a strict CSP', async () => {
  const { route } = makeApp({ staff: STAFF, verifyToken, env: { COGNITO_DOMAIN: 'https://auth.example.com', COGNITO_CLIENT_ID: 'abc', DASHBOARD_URL: 'https://api.example.com' } });
  await seed(route);
  const r = await get(route, '/app/classic');
  assert.equal(r.status, 200);
  assert.match(r.headers['content-security-policy'], /frame-ancestors 'none'/);
  assert.match(r.headers['strict-transport-security'], /max-age=31536000/);
  assert.ok(r.body.includes('IDLE_MS'), 'automatic logoff after inactivity');
  assert.ok(!r.body.includes('Rosa'));
  assert.ok(r.body.includes('"redirectUri":"https://api.example.com/app"'));
});

test('email alert: once per call, no patient details, respects the office switch', async () => {
  const { route, deps } = makeApp({ staff: STAFF, verifyToken });
  await seed(route);
  await signed(route, '/retell/events', { event: 'call_analyzed', call: { call_id: 'c_es', metadata: { office_id: ES_OFFICE }, call_analysis: {} } });
  const alerts = deps.alerter.alerts;
  assert.equal(alerts.length, 2, 'retried webhook does not resend');
  assert.equal(alerts.find((a) => a.urgent).office_id, OFFICE);
  const call = await deps.phi.getCall('c_es');
  const mail = alertEmail({ name: 'Sonrisa Dental' }, { callLogId: call.id, urgent: false }, 'https://api.example.com');
  const all = mail.subject + mail.text + mail.html;
  for (const phi of ['Rosa', 'cleaning', '555']) assert.ok(!all.includes(phi), `email leaks ${phi}`);
  assert.ok(mail.text.includes(`/app#calls/${call.id}`));
});

test('Cognito verifier: accepts a valid access token, rejects wrong client, expiry, tampering', async () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' };
  const fetchImpl = async () => ({ ok: true, json: async () => ({ keys: [jwk] }) });
  const iss = 'https://cognito-idp.us-east-1.amazonaws.com/us-east-1_pool';
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const make = (claims, kid = 'k1') => {
    const h = enc({ alg: 'RS256', kid }); const p = enc(claims);
    return `${h}.${p}.${crypto.sign('RSA-SHA256', Buffer.from(`${h}.${p}`), privateKey).toString('base64url')}`;
  };
  const t = Math.floor(Date.now() / 1000);
  const good = { sub: 'u1', iss, token_use: 'access', client_id: 'client', exp: t + 600 };
  const verify = createCognitoVerifier({ region: 'us-east-1', userPoolId: 'us-east-1_pool', clientId: 'client', fetchImpl });
  assert.equal((await verify(make(good))).sub, 'u1');
  assert.equal(await verify(make({ ...good, client_id: 'other' })), null);
  assert.equal(await verify(make({ ...good, exp: t - 1 })), null);
  assert.equal(await verify(make({ ...good, token_use: 'id' })), null);
  assert.equal(await verify(make(good, 'unknown')), null);
  const parts = make(good).split('.');
  assert.equal(await verify(`${parts[0]}.${enc({ ...good, sub: 'admin' })}.${parts[2]}`), null);
  assert.equal(await verify('garbage'), null);
});

test('dashboard page: export button present and inner script parses', () => {
  const { dashboardPage } = require('../src/dashboard/page');
  const html = dashboardPage({});
  assert.match(html, /id="export-csv"/);
  assert.match(html, /id="alerts-btn"/);
  const body = /<script>([\s\S]*)<\/script>/.exec(html)[1];
  assert.doesNotThrow(() => new Function(body));
});
