process.env.DENTAL_SILENT = '1';
const { createApp } = require('../src/app');
const { sign } = require('../src/retell/verify');

const KEY = 'test_retell_key';
const OFFICE = '6f1c2a7e-0000-4000-8000-000000000001';
const ES_OFFICE = '6f1c2a7e-0000-4000-8000-000000000002';

function makeApp({ now = '2027-01-12T15:00:00Z', env = {}, ...overrides } = {}) {
  const fixed = new Date(now);
  return createApp({ DENTAL_MOCKS: '1', RETELL_API_KEY: KEY, NEXHEALTH_WEBHOOK_TOKEN: 'nx_token', RETELL_AGENT_ID_ES: 'agent_es', DENTAL_PHI: process.env.DENTAL_PHI, ...env },
    { now: () => fixed, ...overrides });
}

function signed(route, path, body) {
  const raw = JSON.stringify(body);
  return route({ method: 'POST', path, headers: { 'X-Retell-Signature': sign(raw, KEY, Date.now()) }, rawBody: raw })
    .then((r) => ({ ...r, json: r.body ? JSON.parse(r.body) : null }));
}

function tool(route, name, args, { callId = 'call_1', officeId = OFFICE, from = '+15555550123', metadata = {} } = {}) {
  return signed(route, `/retell/tools/${name}`, {
    name, args, call: { call_id: callId, from_number: from, to_number: '+15555550100', direction: 'inbound', metadata: { office_id: officeId, ...metadata } }
  }).then((r) => r.json);
}

module.exports = { makeApp, signed, tool, KEY, OFFICE, ES_OFFICE };
