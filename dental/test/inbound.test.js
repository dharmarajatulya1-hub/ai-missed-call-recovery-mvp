const test = require('node:test');
const assert = require('node:assert');
const { makeApp, signed, OFFICE } = require('./helpers');

test('inbound call returns string dynamic variables and office metadata', async () => {
  const { route } = makeApp();
  const r = await signed(route, '/retell/inbound', { event: 'call_inbound', call_inbound: { from_number: '+15555550123', to_number: '+15555550100' } });
  assert.equal(r.status, 200);
  const v = r.json.call_inbound.dynamic_variables;
  assert.equal(r.json.call_inbound.metadata.office_id, OFFICE);
  assert.equal(v.office_name, 'Maple Grove Family Dental (demo)');
  assert.equal(v.booking_mode, 'live');
  assert.equal(v.on_call_available, 'yes');
  assert.match(v.recording_disclosure, /recorded/);
  for (const [k, val] of Object.entries(v)) assert.equal(typeof val, 'string', k);
  assert.ok(!JSON.stringify(v).includes('5555550123'), 'caller number must not be in prompt variables');
});

test('Spanish-default office is routed to the Spanish agent and request mode', async () => {
  const { route } = makeApp();
  const r = await signed(route, '/retell/inbound', { event: 'call_inbound', call_inbound: { from_number: '+15555550123', to_number: '+15555550200' } });
  assert.equal(r.json.call_inbound.override_agent_id, 'agent_es');
  assert.equal(r.json.call_inbound.dynamic_variables.booking_mode, 'request');
});

test('unknown number gets a generic answer, unsigned request is rejected', async () => {
  const { route } = makeApp();
  const r = await signed(route, '/retell/inbound', { event: 'call_inbound', call_inbound: { to_number: '+15555559999' } });
  assert.equal(r.json.call_inbound.dynamic_variables.office_name, 'our office');
  const bad = await route({ method: 'POST', path: '/retell/inbound', headers: {}, rawBody: '{}' });
  assert.equal(bad.status, 401);
});

test('caller_last4: last 4 of a real US caller ID, empty when blocked or unknown', async () => {
  const { callerLast4 } = require('../src/retell/inbound');
  assert.equal(callerLast4('+15135921240'), '1 2 4 0');
  assert.equal(callerLast4('5135921240'), '1 2 4 0');
  assert.equal(callerLast4('anonymous'), '');
  assert.equal(callerLast4(undefined), '');
  const { callbackQuestion } = require('../src/retell/inbound');
  assert.equal(callbackQuestion('3 5 2 4'), 'Is the number ending in 3, 5, 2, 4 the best one to reach you?');
  assert.equal(callbackQuestion(''), "What's the best number to reach you?");
  assert.equal(callerLast4('+442071838750'), '', 'non-US numbers are collected verbally');
});
