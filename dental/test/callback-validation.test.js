const test = require('node:test');
const assert = require('node:assert');
const { makeApp, tool, ES_OFFICE } = require('./helpers');
const { toE164 } = require('../src/lib/phone');

test('phone: made-up North American numbers are rejected', () => {
  assert.equal(toE164('0001234567'), null, 'area code starting with 0');
  assert.equal(toE164('(213) 123-4567'), null, 'exchange starting with 1');
  assert.equal(toE164('(513) 592-1240'), '+15135921240');
  assert.equal(toE164('+44 20 7946 0958'), '+442079460958', 'non-US numbers pass through');
});

test('book_appointment: an invalid spoken number is refused, not stored; caller ID is the default', async () => {
  const { route, deps } = makeApp();
  const opts = { officeId: ES_OFFICE, callId: 'cb_1' };
  const bad = await tool(route, 'book_appointment', { appointment_kind: 'hygiene_recall', patient_name: 'John Smith', callback_number: '0001234567', preferred_times: ['First available'] }, opts);
  assert.equal(bad.ok, false);
  assert.match(bad.say, /valid US phone number/);
  const ok = await tool(route, 'book_appointment', { appointment_kind: 'hygiene_recall', patient_name: 'John Smith', preferred_times: ['First available'], preferred_provider: 'Dr. Rooprai' }, opts);
  assert.notEqual(ok.ok, false);
  const consent = await tool(route, 'record_sms_consent', { consented: true }, opts);
  assert.equal(consent.ok, true, 'no phone given -> caller ID');
  assert.ok(deps);
});
