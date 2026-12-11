// Small dashboard fixes: /favicon.ico answers 204 (not 405), and the call detail says whether the office's
// "new call" email really went out, so the urgent banner never claims an alert that wasn't sent.
const test = require('node:test');
const assert = require('node:assert');
const { makeApp, signed, OFFICE } = require('./helpers');

const STAFF = [{ id: '11111111-1111-4111-8111-111111111111', cognito_sub: 'desk-a', email: 'a@x.test', office_id: OFFICE, role: 'front_desk' }];
const verifyToken = async (t) => (t === 'desk-a' ? { sub: t } : null);
const get = (route, p) => route({ method: 'GET', path: p, headers: { Authorization: 'Bearer desk-a' }, rawBody: '' }).then((r) => ({ ...r, json: r.body ? JSON.parse(r.body) : null }));
const NOW = '2027-01-12T15:00:00Z';

test('/favicon.ico: 204, cacheable, no body (GET and HEAD)', async () => {
  const { route } = makeApp();
  for (const method of ['GET', 'HEAD']) {
    const r = await route({ method, path: '/favicon.ico', headers: {}, rawBody: '' });
    assert.equal(r.status, 204, method);
    assert.equal(r.body, '');
    assert.match(r.headers['cache-control'], /max-age=86400/);
  }
});

test('call detail: office_emailed is true only once the office email was really claimed/sent', async () => {
  const { route, deps } = makeApp({ now: NOW, staff: STAFF, verifyToken });
  await signed(route, '/retell/events', { event: 'call_ended', call: { call_id: 'urg1', direction: 'inbound', from_number: '+15555550123', to_number: '+15555550100',
    start_timestamp: Date.parse(NOW) - 600000, end_timestamp: Date.parse(NOW) - 590000, transcript: 'Agent: Hi', metadata: { office_id: OFFICE } } });
  await deps.phi.upsertCall('urg1', { intent: 'emergency', emergency_tier: 1, outcome: 'advised_er', follow_up_status: 'open' });
  const list = await get(route, `/api/calls?office_id=${OFFICE}`);
  const row = list.json.calls.find((c) => c.retell_call_id === 'urg1');
  assert.ok(row, 'call listed');

  // Whatever the fixture's alert settings did on call_ended, reset the picture by reading the store's flag.
  const stored = await deps.phi.getCall('urg1');
  const first = await get(route, `/api/calls/${row.id}`);
  assert.equal(first.json.call.office_emailed, !!stored.alert_sent_at);
  assert.ok(!('alert_sent_at' in first.json.call), 'the raw timestamp stays server-side');

  await deps.phi.claimAlert('urg1');
  const after = await get(route, `/api/calls/${row.id}`);
  assert.equal(after.json.call.office_emailed, true);
});
