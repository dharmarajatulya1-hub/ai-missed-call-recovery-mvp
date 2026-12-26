const test = require('node:test');
const assert = require('node:assert');
const { computeOverview, windows, resolution, topic } = require('../src/dashboard/overview');

const HOURS = { mon: { start: '08:00', end: '17:00' }, tue: { start: '08:00', end: '17:00' }, wed: { start: '08:00', end: '17:00' },
  thu: { start: '08:00', end: '17:00' }, fri: { start: '08:00', end: '17:00' }, sat: { closed: true }, sun: { closed: true } };
const office = { id: 'o1', timezone: 'America/New_York', business_hours: HOURS, dental: {} };
const NOW = new Date('2027-01-13T20:00:00Z'); // Wed 3 PM in New York
const c = (iso, x = {}) => ({ office_id: 'o1', direction: 'inbound', started_at: iso, follow_up_status: 'none', ...x });

test('windows: today runs from local midnight; 7d is the last 7 office days, against the 7 before', () => {
  const t = windows('today', NOW, 'America/New_York');
  assert.equal(new Date(t.start).toISOString(), '2027-01-13T05:00:00.000Z');
  assert.equal(t.prevEnd, NOW.getTime() - 86400000);
  const w = windows('7d', NOW, 'America/New_York');
  assert.equal(new Date(w.start).toISOString(), '2027-01-07T05:00:00.000Z');
  assert.equal(w.start - w.prevStart, 7 * 86400000);
  assert.equal(w.end - w.prevEnd, 7 * 86400000);
  assert.deepEqual([w.dates[0], w.dates[6], w.prevDates[0]], ['2027-01-07', '2027-01-13', '2026-12-31']);
  // The clocks go forward on 14 March 2027: still seven days, each starting at local midnight.
  const d = windows('7d', new Date('2027-03-16T03:30:00Z'), 'America/New_York'); // Mon 11:30 PM
  assert.deepEqual([d.dates[0], d.dates[6]], ['2027-03-09', '2027-03-15']);
  assert.equal(new Date(d.start).toISOString(), '2027-03-09T05:00:00.000Z');
});

test('calls per day sit under the office day they came in on; reasons and open hours count bookings', () => {
  const o = computeOverview([
    c('2027-01-13T04:30:00Z', { outcome: 'booked', reason: 'Existing patient: Cleaning / checkup' }), // Tue 11:30 PM, closed
    c('2027-01-13T15:00:00Z', { outcome: 'info_only', reason: 'Insurance question' }), // Wed 10 AM, open
    c('2027-01-05T15:00:00Z', { outcome: 'info_only', reason: 'Insurance question' }) // the period before
  ], office, { now: NOW, range: '7d' });
  assert.equal(o.series.calls[o.labels.indexOf('2027-01-12')], 1);
  assert.equal(o.series.calls[o.labels.indexOf('2027-01-13')], 1);
  assert.deepEqual(o.topic_detail.book_visit, { n: 1, booked: 1, prev: 0 });
  assert.deepEqual(o.topic_detail.insurance, { n: 1, booked: 0, prev: 1 });
  assert.deepEqual(o.hours, { open: { n: 1, booked: 0 }, closed: { n: 1, booked: 1 } });
});

test('resolution and topic put each call in one plain group', () => {
  assert.equal(resolution(c('x', { outcome: 'abandoned' })), 'hung_up');
  assert.equal(resolution(c('x', { outcome: 'transferred' })), 'team');
  assert.equal(resolution(c('x', { outcome: 'requested', follow_up_status: 'open' })), 'needs_call_back');
  assert.equal(resolution(c('x', { outcome: 'requested', follow_up_status: 'booked' })), 'team');
  assert.equal(resolution(c('x', { outcome: 'booked', follow_up_status: 'booked' })), 'ai');
  assert.equal(resolution(c('x', { outcome: 'info_only' })), 'ai');
  assert.equal(topic(c('x', { emergency_tier: 2 })), 'urgent');
  assert.equal(topic(c('x', { outcome: 'booked', reason: 'New patient: New patient exam', intent: 'new_patient' })), 'new_patient_visit');
  assert.equal(topic(c('x', { outcome: 'cancelled' })), 'change_visit');
  assert.equal(topic(c('x', { reason: 'Insurance question' })), 'insurance');
});

test('computeOverview: totals now vs before, value buckets, texts and other periods left out', () => {
  const calls = [
    c('2027-01-13T15:00:00Z', { outcome: 'booked', follow_up_status: 'booked', reason: 'New patient: New patient exam', intent: 'new_patient', duration_seconds: 200, sentiment: 'positive' }),
    c('2027-01-12T02:00:00Z', { outcome: 'booked', reason: 'Existing patient: Cleaning / checkup' }), // 9 PM Mon: after hours
    c('2027-01-11T16:00:00Z', { outcome: 'requested', follow_up_status: 'booked', reason: 'Existing patient: Cleaning / checkup' }), // team booked
    c('2027-01-10T16:00:00Z', { outcome: 'requested', follow_up_status: 'open', reason: 'New patient: New patient exam', intent: 'new_patient' }),
    c('2027-01-09T16:00:00Z', { outcome: 'transferred' }),
    c('2027-01-09T17:00:00Z', { outcome: 'abandoned' }),
    c('2027-01-08T17:00:00Z', { outcome: 'rescheduled' }),
    c('2027-01-08T18:00:00Z', { outcome: 'cancelled' }),
    c('2027-01-08T18:00:00Z', { direction: 'outbound', outcome: 'booked', reason: 'Existing patient: Cleaning / checkup' }),
    c('2027-01-08T18:00:00Z', { direction: 'sms' }), // a text thread: never a call
    c('2027-01-04T16:00:00Z', { outcome: 'booked', reason: 'New patient: New patient exam' }), // the period before
    c('2027-01-03T16:00:00Z', { outcome: 'abandoned' }), // the period before
    c('2026-12-01T16:00:00Z', { outcome: 'booked' }) // too old
  ];
  const o = computeOverview(calls, office, { now: NOW, range: '7d' });
  assert.equal(o.now.calls, 9);
  assert.equal(o.prev.calls, 2);
  assert.equal(o.now.hung_up, 1);
  assert.equal(o.now.to_team, 1);
  assert.equal(o.now.answered_by_ai, 6, 'inbound, not hung up, not transferred');
  assert.equal(o.now.booked, 4);
  assert.equal(o.now.moved, 1);
  assert.equal(o.now.cancelled, 1);
  assert.equal(o.now.value, 300 + 200 + 200 + 200);
  assert.equal(o.prev.booked, 1);
  assert.equal(o.value.after_hours.n, 1);
  assert.equal(o.value.by_team.n, 1);
  assert.equal(o.value.from_outreach.n, 1);
  assert.equal(o.value.by_ava_open_hours.n, 1);
  assert.equal(o.value.waiting.value, 300);
  assert.equal(o.visits.requested_open, 1);
  assert.equal(o.resolution.hung_up, 1);
  assert.equal(o.resolution.needs_call_back, 1);
  assert.equal(o.series.calls.length, 7);
  assert.equal(o.series.calls.reduce((s, x) => s + x, 0), 9);
  assert.equal(o.funnel.calls, 9);
  assert.equal(o.funnel.answered, 8);
  assert.equal(o.quality.avg_seconds, 200);
  assert.equal(o.quality.sentiment.positive, 1);
  assert.equal(o.heat.grid.flat().reduce((s, x) => s + x, 0), 9);
  assert.equal(o.estimate, true);
  for (const k of Object.keys(o)) assert.ok(!/name|phone|number/.test(JSON.stringify(o[k])) || k === 'labels', `no PHI in ${k}`);
});

test('computeOverview: today is bucketed by hour', () => {
  const o = computeOverview([c('2027-01-13T15:30:00Z', { outcome: 'info_only' })], office, { now: NOW, range: 'today' });
  assert.equal(o.bucket, 'hour');
  assert.equal(o.series.calls.length, 24);
  assert.equal(o.series.calls[10], 1, '10:30 AM New York');
});

test('GET /api/overview: signed-in staff, own office only', async () => {
  const { makeApp, tool, OFFICE, ES_OFFICE } = require('./helpers');
  const STAFF = [{ id: '11111111-1111-4111-8111-111111111111', cognito_sub: 'desk-a', email: 'a@x.test', office_id: OFFICE, role: 'office_manager' }]; // front desk can't see numbers (roles-users.test.js)
  const { route, deps } = makeApp({ staff: STAFF, verifyToken: async (t) => (t === 'desk-a' ? { sub: t } : null) });
  await tool(route, 'escalate_emergency', { tier: 2, summary: 'Knocked out tooth', patient_name: 'Sam Lee' }, { callId: 'c_em' });
  await deps.phi.upsertCall('c_em', { started_at: new Date(Date.now() - 3600000).toISOString() });
  const get = (p, tok) => route({ method: 'GET', path: p, headers: tok ? { Authorization: `Bearer ${tok}` } : {}, rawBody: '' });
  assert.equal((await get('/api/overview')).status, 401);
  assert.equal((await get(`/api/overview?office_id=${ES_OFFICE}`, 'desk-a')).status, 403);
  const r = await get(`/api/overview?office_id=${OFFICE}&range=30d`, 'desk-a');
  assert.equal(r.status, 200);
  const o = JSON.parse(r.body);
  assert.equal(o.range, '30d');
  assert.equal(o.now.calls, 1);
  assert.equal(o.quality.urgent, 1);
  assert.ok(!r.body.includes('Sam Lee'), 'no names in the overview');
});
