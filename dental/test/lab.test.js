const test = require('node:test');
const assert = require('node:assert');
const { makeApp, OFFICE, ES_OFFICE } = require('./helpers');
const { fileType } = require('../src/dashboard/lab-api');
const { roleMatrix } = require('../src/dashboard/rbac');
const { createLabFiles } = require('../src/store/lab-files');
const { createLabStore } = require('../src/store/lab-store');
const { runHousekeeping } = require('../src/jobs/housekeeping');

const staff = () => [
  { id: 'owner', cognito_sub: 'owner', email: 'o@x.test', name: 'Dr. Owner', office_id: OFFICE, role: 'owner' },
  { id: 'desk', cognito_sub: 'desk', email: 'd@x.test', office_id: OFFICE, role: 'front_desk' },
  { id: 'mgr', cognito_sub: 'mgr', email: 'm@x.test', office_id: OFFICE, role: 'office_manager' },
  { id: 'doc', cognito_sub: 'doc', email: 'doc@x.test', office_id: OFFICE, role: 'dentist' },
  { id: 'bill', cognito_sub: 'bill', email: 'b@x.test', office_id: OFFICE, role: 'billing_staff' },
  { id: 'other', cognito_sub: 'other', email: 'other@x.test', office_id: ES_OFFICE, role: 'owner' }
];
const verifyToken = async (t) => (['owner', 'desk', 'mgr', 'doc', 'bill', 'other'].includes(t) ? { sub: t } : null);
const PDF = Buffer.from('%PDF-1.4 sample').toString('base64');
const FIELDS = { sample: true, office_id: OFFICE, patient_name: 'Sample Patient', lab_name: 'Example Lab', lab_email: 'lab@x.test', item: 'Crown', teeth: '#14', due_date: '2027-01-20', instructions: 'Zirconia' };

/** An app on a clock that moves one second per reading, so times are in order; jump(ms) skips ahead. */
function setup(extra = {}) {
  let t = Date.parse('2027-01-12T15:00:00Z');
  const { route, deps } = makeApp({ staff: staff(), verifyToken, ...extra });
  deps.now = () => new Date(t += 1000);
  const call = async (method, path, token, body) => {
    const r = await route({ method, path, headers: token ? { Authorization: `Bearer ${token}` } : {}, rawBody: body === undefined ? '' : JSON.stringify(body) });
    return { status: r.status, json: r.body ? JSON.parse(r.body) : null };
  };
  const get = (p, token = 'owner') => call('GET', p, token);
  const post = (p, body = {}, token = 'owner') => call('POST', p, token, body);
  const open = async (f = {}) => { const r = await post('/api/lab/cases', { ...FIELDS, ...f }); assert.equal(r.status, 200, JSON.stringify(r.json)); return `/api/lab/cases/${OFFICE}/${r.json.case.id}`; };
  const share = async (base) => { const s = (await post(`${base}/share`)).json; const o = await post('/api/lab-share/open', { token: s.token, code: s.code }, null); return { ...s, session: o.json.session }; };
  return { deps, call, get, post, open, share, jump: (ms) => { t += ms; } };
}

test('lab: owner, manager and dentist by default; front desk, billing and other offices are refused everywhere', async () => {
  const { get, post, call, open } = setup();
  const base = await open();
  const fileId = (await post(`${base}/files`, { name: 'chart.pdf', data: PDF })).json.file.id;
  for (const t of ['owner', 'mgr', 'doc']) assert.equal((await get(base, t)).status, 200, t);
  for (const t of ['desk', 'bill', 'other']) {
    const tries = [get(`/api/lab/cases?office_id=${OFFICE}`, t), get(`/api/lab/summary?office_id=${OFFICE}`, t), get(base, t), get(`${base}/version`, t), get(`${base}/files/${fileId}`, t),
      post('/api/lab/cases', FIELDS, t), call('PUT', base, t, FIELDS), post(`${base}/files/${fileId}/remove`, {}, t), post(`${base}/share/stop`, {}, t),
      post(`${base}/status`, { status: 'done' }, t), post(`${base}/share`, {}, t), post(`${base}/messages`, { text: 'hi' }, t), post(`${base}/files`, { name: 'a.pdf', data: PDF }, t)];
    for (const r of await Promise.all(tries)) assert.equal(r.status, 403, t);
  }
  assert.equal((await get(base, null)).status, 401);
  // A case id from another office is not found through your own office.
  assert.equal((await get(base.replace(OFFICE, ES_OFFICE), 'other')).status, 404);
  assert.equal((await get(base)).json.files.length, 1, 'nothing was changed');
});

test('roles: an office that saved its roles before the Lab tab existed gets the defaults, then keeps its own choice', async () => {
  const old = { practice_owner: ['view_calls', 'manage_users'], dentist: ['view_calls'], receptionist: ['view_calls'] };
  const m = roleMatrix({ dental: { roles: { matrix: old } } });
  assert.ok(m.practice_owner.includes('manage_lab') && m.dentist.includes('manage_lab') && !m.receptionist.includes('manage_lab'));
  const { get, call } = setup();
  assert.equal((await call('PUT', `/api/offices/${OFFICE}/roles`, 'owner', { matrix: { dentist: ['view_calls'], receptionist: ['view_calls', 'manage_lab'] } })).status, 200);
  assert.equal((await get(`/api/lab/cases?office_id=${OFFICE}`, 'doc')).status, 403);
  assert.equal((await get(`/api/lab/cases?office_id=${OFFICE}`, 'desk')).status, 200);
});

test('lab: real patients are refused until LAB_REAL_PATIENTS=1', async () => {
  const a = setup();
  const { sample: _s, ...noMark } = FIELDS;
  assert.equal((await a.post('/api/lab/cases', noMark)).json.error, 'sample_only');
  assert.equal((await a.get(`/api/lab/cases?office_id=${OFFICE}`)).json.samples_only, true);
  const b = setup({ env: { LAB_REAL_PATIENTS: '1' } });
  assert.equal((await b.post('/api/lab/cases', noMark)).status, 200);
});

test('lab: fields are checked, and nothing extra is stored', async () => {
  const { post, get } = setup();
  const bad = await post('/api/lab/cases', { ...FIELDS, patient_name: ' ', due_date: '2027-02-31', lab_email: 'a@b.test?cc=x@y.test', shade: 'x'.repeat(31) });
  assert.equal(bad.status, 400); assert.equal(bad.json.errors.length, 4);
  const c = (await post('/api/lab/cases', { ...FIELDS, status: 'done', share_id: 'x', id: 'mine' })).json.case;
  assert.equal(c.status, 'to_send'); assert.notEqual(c.id, 'mine'); assert.equal(c.share.made, false);
  assert.equal((await get(`/api/lab/cases/${OFFICE}/not-a-case`)).status, 404);
});

test('files: judged by their bytes, size-limited, opened through a link, gone after removal', async () => {
  const { post, get, open, deps, share } = setup();
  const base = await open();
  const add = (name, buf) => post(`${base}/files`, { name, data: buf.toString('base64') });
  assert.equal((await add('x.pdf', Buffer.from('<html><script>1</script>'))).json.error, 'bad_file_type');
  assert.equal((await add('x.svg', Buffer.from('<svg onload="x"/>'))).json.error, 'bad_file_type');
  assert.equal((await add('big.pdf', Buffer.concat([Buffer.from('%PDF-'), Buffer.alloc(4 * 1024 * 1024)]))).status, 413);
  assert.equal((await post(`${base}/files`, { name: 'x.pdf', data: 'not base64!' })).json.error, 'bad_file');
  const f = (await add('../../chart\u202e.pdf', Buffer.from('%PDF-1.4'))).json.file;
  assert.equal(f.type, 'application/pdf'); assert.ok(!/[/\\\u202e]/.test(f.name));
  const key = [...deps.labFiles.objects.keys()][0];
  assert.match(key, new RegExp(`^recordings/${OFFICE}/lab/`)); assert.ok(!key.includes('chart'), 'no file name in the storage key');
  const lab = await share(base);
  assert.equal((await get(`${base}/files/${f.id}`)).status, 200);
  assert.equal((await get(`/api/lab-share/files/${f.id}`, lab.session)).status, 200);
  assert.equal((await post(`${base}/files/${f.id}/remove`)).status, 200);
  assert.deepEqual(deps.labFiles.expired, [key]);
  assert.equal((await get(`${base}/files/${f.id}`)).status, 404);
  assert.equal((await get(`/api/lab-share/files/${f.id}`, lab.session)).status, 404);
  assert.equal(fileType(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg');
});

test('storage: files get our own key like recordings do, and links last 5 minutes', async () => {
  const sent = [];
  const s = createLabFiles({ RECORDINGS_BUCKET: 'b', PHI_KMS_KEY_ARN: 'arn:key', AWS_ACCESS_KEY_ID: 'AK', AWS_SECRET_ACCESS_KEY: 'SK' }, { send: async (n, i) => { sent.push([n, i]); } });
  const key = await s.save({ officeId: 'o', caseId: 'c', fileId: 'f', body: Buffer.from('x'), type: 'image/png' });
  assert.equal(sent[0][1].ServerSideEncryption, 'aws:kms'); assert.equal(sent[0][1].SSEKMSKeyId, 'arn:key');
  assert.match(s.url(key), /X-Amz-Expires=300&/);
  await s.expire(key); assert.equal(sent[1][0], 'PutObjectTaggingCommand');
  assert.equal(createLabFiles({}), null);
});

test('files: a failed upload leaves no half-added file', async () => {
  const labFiles = { save: async () => { throw new Error('s3 down'); }, url: () => null, expire: async () => {} };
  const { post, get, open } = setup({ labFiles });
  const base = await open();
  assert.equal((await post(`${base}/files`, { name: 'x.pdf', data: PDF })).status, 502);
  assert.equal((await get(base)).json.files.length, 0);
});

test('sharing: the lab opens one case with link + code, sees no staff details, and both sides can message', async () => {
  const { post, get, open, share } = setup();
  const base = await open(); const second = await open({ patient_name: 'Someone Else' });
  await post(`${base}/files`, { name: 'chart.pdf', data: PDF });
  const other = (await post(`${second}/files`, { name: 'other.pdf', data: PDF })).json.file;
  await post(`${base}/messages`, { text: 'Is Friday ok?' });
  const lab = await share(base);
  assert.equal(lab.case.status, 'sent'); assert.equal(lab.code.length, 6);
  const seen = await get('/api/lab-share/case', lab.session);
  assert.equal(seen.json.case.patient_name, 'Sample Patient'); assert.equal(seen.json.files.length, 1); assert.equal(seen.json.messages[0].text, 'Is Friday ok?');
  assert.ok(!/@x\.test|share_id|created_by|office_id/.test(JSON.stringify(seen.json)), 'no staff emails or internal ids');
  assert.equal((await get(`/api/lab-share/files/${other.id}`, lab.session)).status, 404, 'a file from another case');
  // The lab's session is not a staff sign-in, and a staff token is not a lab session.
  assert.equal((await get(base, lab.session)).status, 401);
  assert.equal((await get('/api/lab-share/case', 'owner')).status, 401);

  await get(base); // the office is up to date
  assert.equal((await post('/api/lab-share/messages', { text: 'Yes' }, lab.session)).status, 200);
  assert.equal((await get(`/api/lab/summary?office_id=${OFFICE}`)).json.unread, 1);
  assert.deepEqual((await get(base)).json.messages.map((m) => [m.from, m.text]), [['office', 'Is Friday ok?'], ['lab', 'Yes']]);
  assert.equal((await get(`/api/lab/summary?office_id=${OFFICE}`)).json.unread, 0, 'read once opened');
  assert.equal((await post('/api/lab-share/messages', { text: '  ' }, lab.session)).status, 400);
});

test('sharing: the lab can only say working or shipped, and not after the office has it back', async () => {
  const { post, get, open, share } = setup();
  const base = await open(); const { session } = await share(base);
  assert.equal((await post('/api/lab-share/status', { status: 'done' }, session)).status, 400);
  assert.equal((await post('/api/lab-share/status', { status: 'shipped' }, session)).status, 200);
  assert.equal((await get(base)).json.case.status, 'shipped');
  await post(`${base}/status`, { status: 'received' });
  assert.equal((await post('/api/lab-share/status', { status: 'in_progress' }, session)).status, 409);
});

test('sharing: five wrong codes lock the link, also when sent at once', async () => {
  const { post, open } = setup();
  const base = await open(); const s = (await post(`${base}/share`)).json;
  const wrong = s.code === '000000' ? '111111' : '000000';
  const burst = await Promise.all(Array.from({ length: 30 }, () => post('/api/lab-share/open', { token: s.token, code: wrong }, null)));
  assert.ok(burst.filter((r) => r.json.error === 'wrong_code' || r.json.left === 0).length <= 5);
  for (let i = 0; i < 5; i++) await post('/api/lab-share/open', { token: s.token, code: wrong }, null);
  assert.equal((await post('/api/lab-share/open', { token: s.token, code: s.code }, null)).status, 423, 'even the right code');
  assert.equal((await post('/api/lab-share/open', { token: 'guess', code: s.code }, null)).status, 410);
});

test('sharing: stopping, replacing, finishing or expiring the link ends sessions that are already open', async () => {
  const { post, get, open, share, jump } = setup();
  const works = async (s) => (await get('/api/lab-share/case', s)).status;
  const a = await open(); let s = await share(a);
  assert.equal(await works(s.session), 200);
  await post(`${a}/share/stop`); assert.equal(await works(s.session), 410);
  s = await share(a); const s2 = await share(a);
  assert.equal(await works(s.session), 410, 'the older link'); assert.equal(await works(s2.session), 200);
  await post(`${a}/status`, { status: 'done' }); assert.equal(await works(s2.session), 410);
  assert.equal((await post(`${a}/share`)).status, 409);
  const b = await open(); s = await share(b);
  const [h, exp, sig] = s.session.split('.');
  assert.equal(await works(`${h}.${Number(exp) + 9e9}.${sig}`), 401, 'a stretched session');
  jump(9 * 3600000); assert.equal(await works(s.session), 401, 'after 8 hours');
  jump(31 * 86400000); assert.equal(await works(s.session), 410, 'after 30 days');
  assert.equal((await get(b)).json.case.share.on, false);
});

test('late cases are counted, and finished or returned ones are not', async () => {
  const { post, get, open } = setup();
  const base = await open({ due_date: '2027-01-11' }); await open({ due_date: '2027-01-12' });
  const late = async () => (await get(`/api/lab/summary?office_id=${OFFICE}`)).json.overdue;
  assert.equal(await late(), 1);
  await post(`${base}/status`, { status: 'received' }); assert.equal(await late(), 0);
});

test('audit: both sides are recorded, without names, file names or message text', async () => {
  const { post, get, open, share, deps } = setup();
  const base = await open(); const f = (await post(`${base}/files`, { name: 'chart.pdf', data: PDF })).json.file;
  const lab = await share(base);
  await get('/api/lab-share/case', lab.session); await get(`/api/lab-share/files/${f.id}`, lab.session); await post('/api/lab-share/messages', { text: 'hello there' }, lab.session);
  await get(`${base}/files/${f.id}`);
  const rows = (await deps.phi.listAccess({ days: 30, limit: 500 })).filter((r) => r.target_type === 'lab_case');
  const actions = rows.map((r) => r.action);
  for (const a of ['create_lab_case', 'add_lab_file', 'share_lab_case', 'lab_opened_case', 'lab_viewed_case', 'lab_viewed_file', 'lab_sent_message', 'view_lab_file']) assert.ok(actions.includes(a), a);
  assert.ok(rows.some((r) => r.action === 'lab_viewed_file' && r.target_id.endsWith(`/${f.id}`)), 'says which file');
  assert.ok(!/Sample Patient|chart\.pdf|hello there/.test(JSON.stringify(rows)) && !JSON.stringify(rows).includes(lab.token));
  const log = (await get(`/api/offices/${OFFICE}/audit?days=30`)).json.entries;
  assert.equal(log.find((e) => e.action === 'lab_viewed_file').who, 'Outside lab');
});

test('sharing: an ended link stays dead when the case is reopened', async () => {
  const { post, get, open, share } = setup();
  for (const end of ['done', 'cancelled']) {
    const base = await open(); const s = await share(base);
    await post(`${base}/status`, { status: end }); await post(`${base}/status`, { status: 'received' });
    assert.equal((await get('/api/lab-share/case', s.session)).status, 410, end);
    assert.equal((await post('/api/lab-share/open', { token: s.token, code: s.code }, null)).status, 410);
    assert.equal((await get(base)).json.case.share.on, false);
  }
});

test('sharing: changing the lab shuts the old one out, and its messages keep its name', async () => {
  const { call, post, get, open, share } = setup();
  const base = await open(); const a = await share(base);
  await post('/api/lab-share/messages', { text: 'From A' }, a.session);
  const same = await call('PUT', base, 'owner', { ...FIELDS, shade: 'A3' });
  assert.equal(same.json.link_ended, false); assert.equal((await get('/api/lab-share/case', a.session)).status, 200, 'other edits keep the link');
  const r = await call('PUT', base, 'owner', { ...FIELDS, lab_name: 'Lab B' });
  assert.equal(r.json.link_ended, true); assert.equal(r.json.case.share.on, false);
  assert.equal((await get('/api/lab-share/case', a.session)).status, 410);
  const b = await share(base);
  assert.equal((await get(base)).json.messages[0].by, 'Example Lab');
  assert.equal((await get('/api/lab-share/case', b.session)).json.messages[0].by, 'Example Lab');
});

test('lab: a new patient name needs the sample mark again', async () => {
  const { call, get, open } = setup();
  const base = await open(); const { sample: _s, ...noMark } = FIELDS;
  assert.equal((await call('PUT', base, 'owner', { ...noMark, patient_name: 'Real Person' })).json.error, 'sample_only');
  assert.equal((await get(base)).json.case.patient_name, 'Sample Patient');
  assert.equal((await call('PUT', base, 'owner', { ...noMark, shade: 'B1' })).status, 200, 'other fields do not');
  assert.equal((await call('PUT', base, 'owner', { ...FIELDS, patient_name: 'Sample Two' })).status, 200);
});

test('sharing: a late click by the lab does not undo what the office set', async () => {
  const { post, get, open, share, deps } = setup();
  const base = await open(); const { session } = await share(base);
  const real = deps.labStore.patchCaseIf; let raced = false;
  deps.labStore.patchCaseIf = async (...a) => { if (!raced) { raced = true; await post(`${base}/status`, { status: 'done' }); } return real(...a); };
  assert.equal((await post('/api/lab-share/status', { status: 'shipped' }, session)).json.error, 'changed');
  assert.ok(raced); assert.equal((await get(base)).json.case.status, 'done');
});

test('sharing: the office sees a locked link, and a new link clears it', async () => {
  const { post, get, open, share } = setup();
  const base = await open(); const s = (await post(`${base}/share`)).json;
  const wrong = s.code === '000000' ? '111111' : '000000';
  const before = (await get(`${base}/version`)).json.updated_at;
  for (let i = 0; i < 5; i++) await post('/api/lab-share/open', { token: s.token, code: wrong }, null);
  assert.equal((await get(base)).json.case.share.locked, true);
  assert.notEqual((await get(`${base}/version`)).json.updated_at, before, 'an open page notices');
  await share(base); assert.equal((await get(base)).json.case.share.locked, false);
});

test('files: one that could not be marked for deletion is tried again by housekeeping', async () => {
  let down = true; const marked = [];
  const labFiles = { save: async ({ fileId }) => `k/${fileId}`, url: () => '/x', expire: async (k) => { if (down) throw new Error('denied'); marked.push(k); } };
  const { post, open, deps } = setup({ labFiles });
  const base = await open(); const f = (await post(`${base}/files`, { name: 'x.pdf', data: PDF })).json.file;
  assert.equal((await post(`${base}/files/${f.id}/remove`)).status, 200);
  assert.deepEqual((await runHousekeeping({ deps })).lab_files, { marked: 0, waiting: 1 });
  down = false;
  assert.deepEqual((await runHousekeeping({ deps })).lab_files, { marked: 1, waiting: 0 });
  assert.deepEqual(marked, [`k/${f.id}`]);
  assert.deepEqual((await runHousekeeping({ deps })).lab_files, { marked: 0, waiting: 0 });
});

test('storage: lists of files and messages are read consistently', async () => {
  const seen = [];
  const store = createLabStore({ kv: { query: async (_t, q) => { seen.push(q.consistent); return { items: [] }; } } });
  await store.listFiles('c'); await store.listMessages('c'); await store.listCases('o');
  assert.deepEqual(seen, [true, true, true]);
});
