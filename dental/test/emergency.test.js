const test = require('node:test');
const assert = require('node:assert');
const { makeApp, tool, OFFICE } = require('./helpers');

test('tier 1 => advise ER, page on-call, emergency message', async () => {
  const { route, deps } = makeApp();
  const r = await tool(route, 'escalate_emergency', { tier: 1, summary: 'swelling spreading to the eye, hard to swallow', callback_number: '5555550123' });
  assert.equal(r.action, 'advised_er');
  assert.equal(deps.notifier.pages.length, 1);
  assert.equal(deps.notifier.pages[0].kind, 'emergency_er_advised');
  assert.ok(!JSON.stringify(deps.notifier.pages[0]).includes('swelling'), 'page carries no PHI');
  const msgs = await deps.phi.listMessages(OFFICE);
  assert.equal(msgs[0].urgency, 'emergency');
});

test('tier 2 during hours => warm transfer to the office line', async () => {
  const { route } = makeApp({ now: '2027-01-12T15:00:00Z' }); // Tue 10:00 ET
  const r = await tool(route, 'escalate_emergency', { tier: 2, summary: 'knocked out front tooth' });
  assert.equal(r.action, 'transfer');
  assert.equal(r.transfer_number, '+15555550101');
});

test('tier 2 after hours with on-call (callback mode) => callback promised + page', async () => {
  const { route, deps } = makeApp({ now: '2027-01-16T03:00:00Z' }); // Fri 22:00 ET
  const r = await tool(route, 'escalate_emergency', { tier: 2, summary: 'severe toothache', patient_name: 'Maria Lopez' });
  assert.equal(r.action, 'callback_promised');
  assert.equal(r.callback_within_minutes, 20);
  assert.equal(deps.notifier.pages.length, 1);
});
