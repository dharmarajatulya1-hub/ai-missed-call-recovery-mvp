const test = require('node:test');
const assert = require('node:assert');
const { suggestedWindows } = require('../src/lib/time');
const { buildDynamicVariables } = require('../src/retell/inbound');
const { buildPrompt } = require('../src/prompts/receptionist');
const { OUTBOUND_PROMPT, buildOutboundCallRequest } = require('../src/prompts/reactivation');

const wk = { start: '08:00', end: '17:00' };
const HOURS = { mon: wk, tue: wk, wed: wk, thu: wk, fri: { start: '08:00', end: '12:00' }, sat: { closed: true }, sun: { closed: true } };
const TZ = 'America/Los_Angeles';
const SUNDAY = new Date('2026-12-06T18:00:00Z'); // Sunday 10 AM in LA

test('offers two concrete windows with a day between them', () => {
  const w = suggestedWindows(HOURS, TZ, SUNDAY);
  assert.equal(w.first, 'Monday morning or Wednesday morning');
  assert.equal(w.second, 'Tuesday afternoon or Thursday afternoon');
});

test('windows skip today, closed days, and afternoons the office is closed', () => {
  const thu = new Date('2026-12-10T18:00:00Z'); // Thursday
  const w = suggestedWindows(HOURS, TZ, thu);
  assert.equal(w.first, 'Friday morning or Monday morning');
  assert.ok(!/Saturday|Sunday|Thursday|Friday afternoon/.test(w.first + w.second), JSON.stringify(w));
});

test('afternoon-only office gets afternoon options; no hours gives none', () => {
  const pm = { tue: { start: '13:00', end: '19:00' }, thu: { start: '13:00', end: '19:00' } };
  assert.equal(suggestedWindows(pm, TZ, new Date('2026-12-07T18:00:00Z')).first, 'Tuesday afternoon or Thursday afternoon');
  assert.deepEqual(suggestedWindows(null, TZ, SUNDAY), { first: '', second: '' });
});

test('inbound and outbound calls carry the options as variables', () => {
  const office = { id: 'o1', name: 'Test Dental', timezone: TZ, business_hours: HOURS, dental: {} };
  const v = buildDynamicVariables(office, SUNDAY);
  assert.equal(v.suggested_times, 'Monday morning or Wednesday morning');
  assert.equal(v.other_times, 'Tuesday afternoon or Thursday afternoon');
  const out = buildOutboundCallRequest({ office, patient: { phone: '+15555550123', first_name: 'Sam' }, campaign: 'hygiene_recall', fromNumber: '+15555550100', now: SUNDAY });
  assert.equal(out.retell_llm_dynamic_variables.suggested_times, 'Monday morning or Wednesday morning');
  const none = buildDynamicVariables({ ...office, business_hours: null }, SUNDAY);
  assert.match(none.suggested_times, /ask which day/);
});

test('prompts offer two options instead of asking when the caller is free', () => {
  for (const p of [buildPrompt(), buildPrompt({ live: true }), OUTBOUND_PROMPT]) {
    assert.match(p, /\{\{suggested_times\}\}|offer two/i);
    assert.match(p, /never ask when they're free/i);
    assert.ok(!/which days and (what )?times? (of day )?work best/i.test(p), 'old open-ended question is gone');
  }
  assert.match(OUTBOUND_PROMPT, /\{\{suggested_times\}\}/);
  assert.match(buildPrompt(), /\{\{other_times\}\}/);
});
