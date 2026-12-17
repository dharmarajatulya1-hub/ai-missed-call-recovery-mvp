const test = require('node:test');
const assert = require('node:assert');
const { makeApp, tool, signed, OFFICE } = require('./helpers');

const staff = () => [
  { id: 'owner', cognito_sub: 'owner', email: 'o@x.test', name: 'Dr. Owner', office_id: OFFICE, role: 'owner' },
  { id: 'desk', cognito_sub: 'desk', email: 'd@x.test', name: 'Rachel', office_id: OFFICE, role: 'front_desk' },
  { id: 'doc', cognito_sub: 'doc', email: 'doc@x.test', office_id: OFFICE, role: 'dentist' }
];
const verifyToken = async (t) => (['owner', 'desk', 'doc'].includes(t) ? { sub: t } : null);
const req = (route, method, path, token, body) => route({ method, path, headers: { Authorization: `Bearer ${token}` }, rawBody: body ? JSON.stringify(body) : '' })
  .then((r) => ({ ...r, json: r.body ? JSON.parse(r.body) : null }));

test('hub: people list, assign to a teammate, take over from the AI and hand back', async () => {
  const { route } = makeApp({ staff: staff(), verifyToken });
  await tool(route, 'take_message', { patient_name: 'Sam Lee', reason: 'new patient', message: 'Wants a cleaning' }, { callId: 'c_hub' });
  await signed(route, '/retell/events', { event: 'call_analyzed', call: { call_id: 'c_hub', metadata: { office_id: OFFICE }, call_analysis: { call_summary: 'New patient.' } } });
  const id = (await req(route, 'GET', '/api/calls', 'owner')).json.calls[0].id;

  const people = (await req(route, 'GET', `/api/offices/${OFFICE}/people`, 'desk')).json.people;
  assert.deepEqual(people.map((p) => p.email).sort(), ['d@x.test', 'doc@x.test', 'o@x.test']);
  assert.equal((await req(route, 'GET', '/api/offices/other/people', 'desk')).status, 403);

  assert.equal((await req(route, 'POST', `/api/calls/${id}/assign`, 'owner', { to: 'd@x.test' })).json.assigned_to, 'd@x.test');
  assert.equal((await req(route, 'POST', `/api/calls/${id}/assign`, 'owner', { to: 'stranger@x.test' })).status, 400);
  assert.equal((await req(route, 'POST', `/api/calls/${id}/assign`, 'doc', { to: 'me' })).status, 403, 'dentists cannot act on calls');

  assert.equal((await req(route, 'POST', `/api/calls/${id}/ai`, 'desk', { paused: 'yes' })).status, 400);
  assert.equal((await req(route, 'POST', `/api/calls/${id}/ai`, 'doc', { paused: true })).status, 403);
  assert.equal((await req(route, 'POST', `/api/calls/${id}/ai`, 'desk', { paused: true })).json.ai_paused, true);
  let d = (await req(route, 'GET', `/api/calls/${id}`, 'desk')).json;
  assert.equal(d.call.ai_paused, true);
  assert.ok(d.history.some((h) => h.action === 'ai:taken_over' && h.by === 'd@x.test'));
  await req(route, 'POST', `/api/calls/${id}/ai`, 'desk', { paused: false });
  d = (await req(route, 'GET', `/api/calls/${id}`, 'desk')).json;
  assert.equal(d.call.ai_paused, false);
});
