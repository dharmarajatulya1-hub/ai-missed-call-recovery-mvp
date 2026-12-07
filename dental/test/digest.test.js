const test = require('node:test');
const assert = require('node:assert');
const { makeApp, OFFICE } = require('./helpers');
const { buildDigest, sendDigests } = require('../src/notify/digest');

const office = { id: OFFICE, name: 'Club Center Dental', timezone: 'America/New_York' };
const SECRET = 'Root canal pain on the lower left, insurance Delta';
const calls = [
  { id: 'c-old', caller_name: 'Maria Gonzalez', from_number: '+15555550142', started_at: '2027-01-10T15:00:00Z', intent: 'new_patient', summary: SECRET, reason: SECRET, follow_up_status: 'open' },
  { id: 'c-urgent', caller_name: 'Sam Lee', from_number: '+15555550199', started_at: '2027-01-11T20:00:00Z', emergency_tier: 'urgent', summary: SECRET, reason: SECRET, follow_up_status: 'open' },
  { id: 'c-new', caller_name: null, from_number: '+15555550177', started_at: '2027-01-12T09:00:00Z', intent: 'insurance', follow_up_status: 'open' },
  { id: 'c-done', caller_name: 'Done Person', from_number: '+15555550100', started_at: '2027-01-09T09:00:00Z', follow_up_status: 'closed' }
];

test('digest: urgent first, then oldest; first name + last 4 only; no summary leaks', () => {
  const d = buildDigest({ office, calls, appUrl: 'https://x.test/app' });
  assert.equal(d.subject, '3 calls need a follow-up · Club Center Dental');
  const order = ['Sam', 'Maria', 'Caller'].map((n) => d.text.indexOf(n));
  assert.ok(order.every((i) => i > 0));
  assert.deepEqual([...order].sort((a, b) => a - b), order, 'urgent, oldest, newest');
  assert.ok(d.text.includes('https://x.test/app#call=c-urgent'));
  assert.ok(d.html.includes('#call=c-old'));
  for (const out of [d.text, d.html, d.subject]) {
    assert.ok(!out.includes('Gonzalez') && !out.includes('Lee'), 'no last names');
    assert.ok(!out.includes('Root canal') && !out.includes('Delta'), 'no summary/reason');
    assert.ok(!out.includes('555550142') && !out.includes('+1555'), 'no full phone');
    assert.ok(!out.includes('Done'), 'closed call excluded');
  }
  assert.ok(d.text.includes('0142') && d.text.includes('Maria'));
  assert.ok(!/<img/i.test(d.html));
});

test('digest: null when nothing open', () => {
  assert.equal(buildDigest({ office, calls: [calls[3]], appUrl: 'https://x' }), null);
  assert.equal(buildDigest({ office, calls: [], appUrl: 'https://x' }), null);
});

async function seed(app) {
  for (const [i, c] of calls.entries()) {
    const { id, ...rest } = c;
    await app.deps.phi.upsertCall(`r${i}`, { ...rest, office_id: OFFICE, direction: 'inbound' });
  }
}

test('sendDigests: once per office per local day, to the office alert email', async () => {
  const app = makeApp({ env: { DASHBOARD_URL: 'https://svaraa.test' } });
  await seed(app);
  const first = await sendDigests({ deps: app.deps, now: new Date('2027-01-12T13:00:00Z') });
  assert.deepEqual(first.find((s) => s.office_id === OFFICE), { office_id: OFFICE, sent: true, open: 3 });
  const sent = app.deps.alerter.digests;
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].to, ['frontdesk@example.com']);
  assert.ok(sent[0].text.includes('https://svaraa.test/app#call='));
  assert.ok(first.every((s) => Object.keys(s).every((k) => ['office_id', 'sent', 'open', 'error'].includes(k))));

  const again = await sendDigests({ deps: app.deps, now: new Date('2027-01-12T17:00:00Z') });
  assert.equal(again.find((s) => s.office_id === OFFICE).sent, false);
  assert.equal(app.deps.alerter.digests.length, 1, 'second run same day sends nothing');

  const next = await sendDigests({ deps: app.deps, now: new Date('2027-01-13T13:00:00Z') });
  assert.equal(next.find((s) => s.office_id === OFFICE).sent, true, 'next local day sends again');
  assert.equal(app.deps.alerter.digests.length, 2);
});

test('sendDigests: nothing open means no email', async () => {
  const app = makeApp();
  const out = await sendDigests({ deps: app.deps, now: new Date('2027-01-12T13:00:00Z') });
  assert.ok(out.every((s) => !s.sent && s.open === 0));
  assert.equal(app.deps.alerter.digests.length, 0);
});

test('Lambda: scheduled EventBridge event runs the digest, not HTTP routing', async () => {
  const app = makeApp({ env: { DASHBOARD_URL: 'https://svaraa.test' } });
  await seed(app);
  const appMod = require('../src/app');
  const orig = appMod.createApp;
  appMod.createApp = () => app;
  delete require.cache[require.resolve('../src/lambda')];
  try {
    const { handler } = require('../src/lambda');
    for (const evt of [{ source: 'aws.events', time: '2027-01-12T13:00:00Z' }, { 'detail-type': 'Scheduled Event', time: '2027-01-12T13:00:00Z' }]) {
      const res = await handler(evt);
      assert.ok(Array.isArray(res));
      assert.ok(res.find((s) => s.office_id === OFFICE));
    }
    assert.equal(app.deps.alerter.digests.length, 1, 'idempotent across both invocations');
    const http = await handler({ rawPath: '/healthz', requestContext: { http: { method: 'GET' } }, headers: {}, body: '' });
    assert.equal(http.statusCode, 200, 'HTTP routing unchanged');
  } finally {
    appMod.createApp = orig;
    delete require.cache[require.resolve('../src/lambda')];
  }
});
