// The new dashboard (/app, React build) and the call endpoints it added: assign + call-back tries.
// Uses a small stand-in build in a temp folder so the result does not depend on `npm run build:web`.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const DIST = fs.mkdtempSync(path.join(os.tmpdir(), 'svaraa-web-'));
fs.mkdirSync(path.join(DIST, 'assets'));
fs.writeFileSync(path.join(DIST, 'index.html'),
  '<!doctype html><html><head><meta name="svaraa-config" content="{}"><link rel="stylesheet" href="/app/assets/index-abc.css">' +
  '<script type="module" src="/app/assets/index-abc.js"></script></head><body><div id="root"></div></body></html>');
fs.writeFileSync(path.join(DIST, 'assets', 'index-abc.js'), 'console.log("app")');
fs.writeFileSync(path.join(DIST, 'assets', 'index-abc.css'), 'body{margin:0}');
const FONT = Buffer.from([0x77, 0x4f, 0x46, 0x32, 0x00, 0xff, 0xfe, 0x80, 0x0d, 0x0a]); // bytes that are not valid UTF-8
fs.writeFileSync(path.join(DIST, 'assets', 'font-abc.woff2'), FONT);
process.env.SVARAA_WEB_DIST = DIST;

const test = require('node:test');
const assert = require('node:assert');
const { makeApp, tool, signed, OFFICE, ES_OFFICE } = require('./helpers');

const STAFF = [
  { id: '11111111-1111-4111-8111-111111111111', cognito_sub: 'desk-a', email: 'a@x.test', office_id: OFFICE, role: 'front_desk' },
  { id: '22222222-2222-4222-8222-222222222222', cognito_sub: 'owner', email: 'o@x.test', office_id: ES_OFFICE, role: 'owner' }
];
const verifyToken = async (t) => (['desk-a', 'owner'].includes(t) ? { sub: t } : null);
const req = (route, method, p, token, body) => route({ method, path: p, headers: token ? { Authorization: `Bearer ${token}` } : {}, rawBody: body ? JSON.stringify(body) : '' })
  .then((r) => ({ ...r, json: (r.headers['content-type'] || '').includes('json') && r.body ? JSON.parse(r.body) : null }));
const ENV = { COGNITO_DOMAIN: 'https://auth.example.com', COGNITO_CLIENT_ID: 'abc', DASHBOARD_URL: 'https://api.example.com', RECORDINGS_BUCKET: 'rec-b', AWS_REGION: 'us-east-1' };

test('/app serves the new build: config + nonce injected, CSP with no unsafe-inline', async () => {
  const { route } = makeApp({ staff: STAFF, verifyToken, env: ENV });
  const a = await req(route, 'GET', '/app');
  const b = await req(route, 'GET', '/app/');
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  const csp = a.headers['content-security-policy'];
  assert.match(csp, /script-src 'self';/);
  assert.match(csp, /style-src 'self' 'nonce-[A-Za-z0-9+/=]{20,}';/);
  assert.ok(!csp.includes('unsafe-inline'), 'no unsafe-inline');
  assert.match(csp, /connect-src 'self' https:\/\/auth\.example\.com;/);
  assert.match(csp, /media-src 'self' https:\/\/rec-b\.s3\.us-east-1\.amazonaws\.com;/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.equal(a.headers['cache-control'], 'no-store');
  const meta = /<meta name="svaraa-config" content="([^"]+)">/.exec(a.body)[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&');
  const cfg = JSON.parse(meta);
  assert.equal(cfg.redirectUri, 'https://api.example.com/app');
  assert.equal(cfg.clientId, 'abc');
  assert.ok(csp.includes(`'nonce-${cfg.nonce}'`), 'the page gets the same nonce as the header');
  const again = await req(route, 'GET', '/app');
  assert.notEqual(JSON.parse(/content="([^"]+)"/.exec(again.body)[1].replace(/&quot;/g, '"')).nonce, cfg.nonce, 'fresh nonce per response');
  assert.ok(!/<script>/.test(a.body), 'no inline script');
});

test('/app/assets: hashed bundles with long cache; no path tricks', async () => {
  const { route } = makeApp({ staff: STAFF, verifyToken, env: ENV });
  const js = await req(route, 'GET', '/app/assets/index-abc.js');
  assert.equal(js.status, 200);
  assert.match(js.headers['content-type'], /text\/javascript/);
  assert.match(js.headers['cache-control'], /immutable/);
  assert.equal((await req(route, 'GET', '/app/assets/index-abc.css')).headers['content-type'], 'text/css; charset=utf-8');
  for (const bad of ['/app/assets/..%2Findex.html', '/app/assets/../index.html', '/app/assets/missing.js', '/app/assets/.hidden.js', '/app/assets/x.html']) {
    assert.equal((await req(route, 'GET', bad)).status, 404, bad);
  }
});

test('fonts arrive byte for byte, straight and through the Lambda handler', async (t) => {
  const { route } = makeApp({ staff: STAFF, verifyToken, env: ENV });
  const r = await req(route, 'GET', '/app/assets/font-abc.woff2');
  assert.equal(r.headers['content-type'], 'font/woff2');
  assert.ok(FONT.equals(r.body));
  const { createMemoryKv } = require('../src/store/kv');
  const { DYNAMO_SCHEMA } = require('../src/store/dynamo-phi-store');
  const { createMemoryOfficeStore } = require('../src/store/office-store');
  globalThis.__svaraaOverrides = { kv: createMemoryKv(DYNAMO_SCHEMA('svaraa-dental')), officeStore: createMemoryOfficeStore([]), verifyToken };
  t.after(() => { delete globalThis.__svaraaOverrides; delete process.env.PHI_BACKEND; });
  process.env.PHI_BACKEND = 'dynamodb';
  const { handler } = require('../src/lambda');
  const get = (p) => handler({ rawPath: p, requestContext: { http: { method: 'GET' } }, headers: {}, body: '' });
  const l = await get('/app/assets/font-abc.woff2');
  assert.equal(l.isBase64Encoded, true);
  assert.ok(FONT.equals(Buffer.from(l.body, 'base64')));
  assert.equal((await get('/app/assets/index-abc.js')).body, 'console.log("app")', 'text assets stay text');
});

test('/app/classic keeps the previous page with the same sign-in', async () => {
  const { route } = makeApp({ staff: STAFF, verifyToken, env: ENV });
  const r = await req(route, 'GET', '/app/classic');
  assert.equal(r.status, 200);
  assert.ok(r.body.includes('IDLE_MS'));
  assert.ok(r.body.includes('"redirectUri":"https://api.example.com/app"'));
  assert.ok(r.body.includes("'/app/classic'"), 'remembers to come back to /app/classic after sign-in');
});

test('assign + call-back tries: stored, listed, scoped, audited', async () => {
  const { route, deps } = makeApp({ staff: STAFF, verifyToken });
  await tool(route, 'escalate_emergency', { tier: 2, summary: 'Knocked out tooth', patient_name: 'Sam Lee' }, { callId: 'c_em' });
  await signed(route, '/retell/events', { event: 'call_analyzed', call: { call_id: 'c_em', metadata: { office_id: OFFICE }, call_analysis: { call_summary: 'Urgent.' } } });
  const list = (await req(route, 'GET', '/api/calls', 'desk-a')).json.calls;
  const id = list[0].id;
  assert.equal(list[0].assigned_to, null);
  assert.equal(list[0].callback_count, null);

  assert.equal((await req(route, 'POST', `/api/calls/${id}/assign`, null, { to: 'me' })).status, 401);
  assert.equal((await req(route, 'POST', `/api/calls/${id}/assign`, 'owner', { to: 'me' })).status, 404, "another office's call");
  assert.equal((await req(route, 'POST', `/api/calls/${id}/assign`, 'desk-a', { to: 'someone@else' })).status, 400);
  const a = await req(route, 'POST', `/api/calls/${id}/assign`, 'desk-a', { to: 'me' });
  assert.equal(a.status, 200);
  assert.equal(a.json.assigned_to, 'a@x.test');

  assert.equal((await req(route, 'POST', `/api/calls/${id}/callback`, 'desk-a', { result: 'maybe' })).status, 400);
  await req(route, 'POST', `/api/calls/${id}/callback`, 'desk-a', { result: 'no_answer' });
  const c = await req(route, 'POST', `/api/calls/${id}/callback`, 'desk-a', { result: 'voicemail' });
  assert.equal(c.json.callback_count, 2);
  assert.equal(c.json.last_callback_result, 'voicemail');

  const row = (await req(route, 'GET', '/api/calls', 'desk-a')).json.calls.find((x) => x.id === id);
  assert.equal(row.assigned_to, 'a@x.test');
  assert.equal(row.callback_count, 2);
  assert.equal(row.last_callback_result, 'voicemail');
  const detail = (await req(route, 'GET', `/api/calls/${id}`, 'desk-a')).json;
  assert.deepEqual(detail.history.map((h) => h.action), ['assign:a@x.test', 'callback:no_answer', 'callback:voicemail']);

  const un = await req(route, 'POST', `/api/calls/${id}/assign`, 'desk-a', { to: null });
  assert.equal(un.json.assigned_to, null);
  const actions = deps.phi._dump ? deps.phi._dump().access.map((x) => x.action) : [];
  if (deps.phi._dump) for (const x of ['assign_call', 'callback_no_answer', 'callback_voicemail', 'unassign_call']) assert.ok(actions.includes(x), x);
});
