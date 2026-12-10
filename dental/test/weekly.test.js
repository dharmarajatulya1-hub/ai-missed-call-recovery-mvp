const test = require('node:test');
const assert = require('node:assert');
const { buildWeekly, sendWeeklySummaries, weekKey } = require('../src/notify/weekly');
const { validateSettings, settingsView } = require('../src/dashboard/settings');

const office = { id: 'o1', name: 'Club Center Dental', timezone: 'America/New_York', active: true, alerts_enabled: true, alert_email: 'desk@x.test',
  dental: { ai_name: 'Ava', weekly_summary: true } };
const totals = { calls: 12, after_hours: 5, won: 3, won_by_ai: 2, won_by_team: 1, won_from_outreach: 0, new_patients: 2, pipeline: 1, kept: 0, estimated_value: 750, pipeline_value: 200 };

test('weekly: counts and estimates only, no PHI, unsubscribe hint', () => {
  const w = buildWeekly({ office, totals, prev: { ...totals, calls: 9 }, open: 4, appUrl: 'https://x.test/app' });
  assert.equal(w.subject, 'Your week with Ava · Club Center Dental');
  assert.ok(w.text.includes('Ava answered 12 calls this week, 5 after hours, and 3 visits got booked (about $750).'));
  assert.ok(w.text.includes('Calls answered: 12 (+3 vs last week)'));
  assert.ok(w.text.includes('Still waiting on your team: 4'));
  assert.ok(w.text.includes('https://x.test/app#today'));
  assert.ok(w.html.includes('turn off &ldquo;Weekly summary email&rdquo;'));
  assert.ok(!/<img|<script/i.test(w.html));
  assert.ok(!/#call=/.test(w.text + w.html), 'no per-call links');
  const quiet = buildWeekly({ office, totals: { ...totals, calls: 0, after_hours: 0, won: 0 }, prev: null, open: 0, appUrl: 'https://x' });
  assert.ok(quiet.text.includes('No calls came in this week.'));
});

test('weekly: week key is the office-local Monday', () => {
  assert.equal(weekKey(new Date('2027-01-13T15:00:00Z'), 'America/New_York'), '2027-01-11'); // Wednesday
  assert.equal(weekKey(new Date('2027-01-11T04:00:00Z'), 'America/New_York'), '2027-01-04'); // still Sunday night in NY
});

function deps({ env = { ENABLE_WEEKLY_SUMMARY: '1', DASHBOARD_URL: 'https://x.test' }, off = {} } = {}) {
  const sent = []; const state = new Map();
  const PHI_CALL = { id: 'c1', office_id: 'o1', caller_name: 'Maria Gonzalez', from_number: '+15555550142', summary: 'Root canal pain', reason: 'Root canal pain',
    started_at: '2027-01-12T15:00:00Z', direction: 'inbound', follow_up_status: 'open' };
  return {
    sent,
    deps: {
      env,
      officeStore: { listDental: async () => [{ id: 'o1' }], getById: async () => ({ ...office, ...off, dental: { ...office.dental, ...(off.dental || {}) } }) },
      phi: { listCalls: async () => [PHI_CALL], digestSentOn: async (k) => state.get(k) || null, markDigestSent: async (k, v) => { state.set(k, v); } },
      alerter: { sendDigest: async (o, d) => { sent.push({ to: o.alert_email, ...d }); return true; } }
    }
  };
}
const NOW = new Date('2027-01-13T15:00:00Z');

test('weekly: does nothing unless ENABLE_WEEKLY_SUMMARY=1', async () => {
  const d = deps({ env: {} });
  assert.deepEqual(await sendWeeklySummaries({ deps: d.deps, now: NOW }), { skipped: 'ENABLE_WEEKLY_SUMMARY is off' });
  assert.equal(d.sent.length, 0);
});

test('weekly: office switch off (the default) sends nothing', async () => {
  const d = deps({ off: { dental: { weekly_summary: undefined } } });
  const r = await sendWeeklySummaries({ deps: d.deps, now: NOW });
  assert.equal(r[0].sent, false); assert.equal(r[0].skipped, 'office switch off');
  assert.equal(d.sent.length, 0);
  const d2 = deps({ off: { alerts_enabled: false } });
  assert.equal((await sendWeeklySummaries({ deps: d2.deps, now: NOW }))[0].skipped, 'no alert email');
});

test('weekly: both switches on -> one email a week, with no patient details', async () => {
  const d = deps();
  assert.equal((await sendWeeklySummaries({ deps: d.deps, now: NOW }))[0].sent, true);
  assert.equal((await sendWeeklySummaries({ deps: d.deps, now: new Date('2027-01-15T15:00:00Z') }))[0].skipped, 'already sent this week');
  assert.equal(d.sent.length, 1);
  const m = d.sent[0];
  assert.equal(m.to, 'desk@x.test');
  for (const s of [m.subject, m.text, m.html]) {
    assert.ok(!s.includes('Maria') && !s.includes('Gonzalez') && !s.includes('0142') && !s.includes('Root canal'), 'PHI-free');
  }
  assert.ok(m.text.includes('Still waiting on your team: 1'));
});

test('settings: weekly_summary switch validates and defaults to off', () => {
  assert.equal(validateSettings({ dental: { weekly_summary: true } }).value.dental.weekly_summary, true);
  assert.equal(validateSettings({ dental: { weekly_summary: 'yes' } }).value.dental.weekly_summary, false);
  assert.equal('weekly_summary' in validateSettings({ dental: {} }).value.dental, false);
  assert.equal(settingsView({ id: 'o', name: 'n', dental: {} }).dental.weekly_summary, false);
});

test('lambda: {"job":"weekly_summary"} goes to the weekly job (not the daily digest), and is off without the env switch', async () => {
  const sent = [];
  globalThis.__svaraaOverrides = { alerter: { sendDigest: async () => { sent.push(1); return true; } } };
  process.env.DENTAL_MOCKS = '1'; delete process.env.ENABLE_WEEKLY_SUMMARY;
  delete require.cache[require.resolve('../src/lambda')];
  const { handler } = require('../src/lambda');
  assert.deepEqual(await handler({ job: 'weekly_summary', source: 'aws.events' }), { skipped: 'ENABLE_WEEKLY_SUMMARY is off' });
  assert.equal(sent.length, 0);
  delete globalThis.__svaraaOverrides;
});
