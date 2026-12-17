const test = require('node:test');
const assert = require('node:assert');
const { makeApp, tool, signed, OFFICE, ES_OFFICE } = require('./helpers');

const STAFF = [
  { id: '11111111-1111-4111-8111-111111111111', cognito_sub: 'desk-a', email: 'a@x.test', office_id: OFFICE, role: 'front_desk' },
  { id: '22222222-2222-4222-8222-222222222222', cognito_sub: 'owner', email: 'o@x.test', office_id: OFFICE, role: 'owner' },
  { id: '22222222-2222-4222-8222-222222222222', cognito_sub: 'owner', email: 'o@x.test', office_id: ES_OFFICE, role: 'owner' }
];
const verifyToken = async (t) => (['desk-a', 'owner'].includes(t) ? { sub: t } : null);
const get = (route, path, token) => route({ method: 'GET', path, headers: token ? { Authorization: `Bearer ${token}` } : {}, rawBody: '' })
  .then((r) => ({ ...r, json: r.headers['content-type'].includes('json') ? JSON.parse(r.body) : null }));
const post = (route, path, token, body) => route({ method: 'POST', path, headers: token ? { Authorization: `Bearer ${token}` } : {}, rawBody: JSON.stringify(body) })
  .then((r) => ({ ...r, json: JSON.parse(r.body) }));

async function seed(route) {
  await tool(route, 'book_appointment', { appointment_kind: 'hygiene_recall', patient_name: 'Rosa Diaz', reason: 'cleaning', preferred_times: ['Tue am'] },
    { officeId: ES_OFFICE, callId: 'c_es' });
  await signed(route, '/retell/events', { event: 'call_analyzed', call: { call_id: 'c_es', metadata: { office_id: ES_OFFICE }, call_analysis: { call_summary: 'Rosa.' } } });
  await tool(route, 'escalate_emergency', { tier: 2, summary: 'Knocked out tooth', patient_name: 'Sam Lee' }, { callId: 'c_em' });
  await signed(route, '/retell/events', { event: 'call_analyzed', call: { call_id: 'c_em', metadata: { office_id: OFFICE }, call_analysis: { call_summary: 'Urgent.' } } });
}

test('notes: validation, authorization, author + history, cap', async () => {
  const { route, deps } = makeApp({ staff: STAFF, verifyToken });
  await seed(route);
  const es = (await get(route, '/api/calls?status=open', 'owner')).json.calls.find((c) => c.retell_call_id === 'c_es');
  const em = (await get(route, '/api/calls', 'desk-a')).json.calls[0];
  const url = `/api/calls/${es.id}/notes`;

  assert.equal((await post(route, url, 'desk-a', { text: 'hi' })).status, 404, 'other office call is invisible');
  assert.equal((await post(route, url, null, { text: 'hi' })).status, 401);
  for (const bad of [{}, { text: '' }, { text: '   ' }, { text: 5 }, { text: 'x'.repeat(1001) }]) {
    assert.equal((await post(route, url, 'owner', bad)).status, 400, JSON.stringify(bad).slice(0, 30));
  }
  const ok = await post(route, url, 'owner', { text: '  Left a voicemail  ' });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.note.text, 'Left a voicemail', 'trimmed');
  assert.equal(ok.json.note.by, 'o@x.test');
  assert.equal((await post(route, url, 'owner', { text: 'x'.repeat(1000) })).status, 200, '1000 chars is allowed');

  await post(route, `/api/calls/${es.id}/follow-up`, 'owner', { status: 'booked' });
  const d = (await get(route, `/api/calls/${es.id}`, 'owner')).json;
  assert.deepEqual(d.notes.map((n) => n.text.slice(0, 5)), ['Left ', 'xxxxx']);
  assert.deepEqual(d.history.map((h) => [h.by, h.action]), [['o@x.test', 'note'], ['o@x.test', 'note'], ['o@x.test', 'status:booked']]);
  assert.ok(d.history.every((h) => h.at));
  assert.deepEqual((await get(route, `/api/calls/${em.id}`, 'desk-a')).json.notes, [], 'untouched call has empty lists');

  for (let i = 0; i < 205; i++) await deps.phi.addNote(es.id, { by: 'o@x.test', text: 'n' + i });
  const capped = (await get(route, `/api/calls/${es.id}`, 'owner')).json;
  assert.equal(capped.notes.length, 200);
  assert.equal(capped.history.length, 200);
  assert.equal(capped.notes.at(-1).text, 'n204', 'newest kept');
});

test('recording: 404 in mock mode, presigned URL for own office only, CSP allows the bucket', async () => {
  const env = { RECORDINGS_BUCKET: 'svaraa-test-rec', AWS_REGION: 'us-west-2', AWS_ACCESS_KEY_ID: 'AKTEST', AWS_SECRET_ACCESS_KEY: 'sk', AWS_SESSION_TOKEN: 'tok' };
  const mock = makeApp({ staff: STAFF, verifyToken });
  await seed(mock.route);
  const c = (await get(mock.route, '/api/calls', 'desk-a')).json.calls[0];
  const r0 = await get(mock.route, `/api/calls/${c.id}/recording`, 'owner');
  assert.equal(r0.status, 404);
  assert.deepEqual(r0.json, { error: 'no recording' });

  const { route, deps } = makeApp({ staff: STAFF, verifyToken, env });
  await seed(route);
  const calls = (await get(route, '/api/calls?status=open', 'owner')).json.calls;
  const em = calls.find((x) => x.retell_call_id === 'c_em'); const es = calls.find((x) => x.retell_call_id === 'c_es');
  assert.equal((await get(route, `/api/calls/${em.id}/recording`, 'owner')).status, 404, 'bucket set but no recording on this call');
  await deps.phi.upsertCall('c_em', { recording_s3_key: `recordings/${OFFICE}/c_em.wav` });
  assert.equal((await get(route, `/api/calls/${em.id}`, 'desk-a')).json.call.has_recording, true);
  assert.equal((await get(route, `/api/calls/${em.id}/recording`, 'desk-a')).status, 403, 'receptionists may not play recordings by default');
  const ok = await get(route, `/api/calls/${em.id}/recording`, 'owner');
  assert.equal(ok.status, 200);
  const u = new URL(ok.json.url);
  assert.equal(u.host, 'svaraa-test-rec.s3.us-west-2.amazonaws.com');
  assert.equal(u.pathname, `/recordings/${OFFICE}/c_em.wav`);
  assert.equal(u.searchParams.get('X-Amz-Expires'), '300');
  assert.equal(u.searchParams.get('X-Amz-Security-Token'), 'tok');
  assert.match(u.searchParams.get('X-Amz-Signature'), /^[0-9a-f]{64}$/);
  await deps.phi.upsertCall('c_es', { recording_s3_key: `recordings/${ES_OFFICE}/c_es.wav` });
  assert.equal((await get(route, `/api/calls/${es.id}/recording`, 'desk-a')).status, 404, "another office's recording is not reachable");
  assert.equal((await get(route, `/api/calls/${em.id}/recording`)).status, 401);

  const page = await get(route, '/app/classic');
  assert.match(page.headers['content-security-policy'], /media-src 'self' https:\/\/svaraa-test-rec\.s3\.us-west-2\.amazonaws\.com;/);
  assert.match((await get(mock.route, '/app/classic')).headers['content-security-policy'], /media-src 'self';/);
});
