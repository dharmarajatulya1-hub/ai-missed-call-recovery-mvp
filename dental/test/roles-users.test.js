const test = require('node:test');
const assert = require('node:assert');
const { makeApp, tool, signed, OFFICE, ES_OFFICE } = require('./helpers');
const { alertEmail } = require('../src/notify/email');
const { eventsForCall, recipientsFor } = require('../src/notify/prefs');
const { maybeBookingText } = require('../src/sms/booking-confirm');

const staff = () => [
  { id: 'owner', cognito_sub: 'owner', email: 'o@x.test', name: 'Dr. Owner', office_id: OFFICE, role: 'owner' },
  { id: 'desk', cognito_sub: 'desk', email: 'd@x.test', office_id: OFFICE, role: 'front_desk' },
  { id: 'mgr', cognito_sub: 'mgr', email: 'm@x.test', office_id: OFFICE, role: 'office_manager' },
  { id: 'doc', cognito_sub: 'doc', email: 'doc@x.test', office_id: OFFICE, role: 'dentist' },
  { id: 'bill', cognito_sub: 'bill', email: 'b@x.test', office_id: OFFICE, role: 'billing_staff' },
  { id: 'owner', cognito_sub: 'owner', email: 'o@x.test', office_id: ES_OFFICE, role: 'owner' }
];
const verifyToken = async (t) => (['owner', 'desk', 'mgr', 'doc', 'bill', 'admin'].includes(t) ? { sub: t, ...(t === 'admin' ? { 'cognito:groups': ['svaraa-admins'] } : {}) } : null);
const req = (route, method, path, token, body) => route({ method, path, headers: token ? { Authorization: `Bearer ${token}` } : {}, rawBody: body ? JSON.stringify(body) : '' })
  .then((r) => ({ ...r, json: r.body ? JSON.parse(r.body) : null }));
const get = (r, p, t) => req(r, 'GET', p, t);
const post = (r, p, t, b) => req(r, 'POST', p, t, b);
const put = (r, p, t, b) => req(r, 'PUT', p, t, b);

function app(extra = {}) { return makeApp({ staff: staff(), verifyToken, ...extra }); }

async function seed(route) {
  await tool(route, 'escalate_emergency', { tier: 2, summary: 'Knocked out tooth', patient_name: 'Sam Lee' }, { callId: 'c_em' });
  await signed(route, '/retell/events', { event: 'call_analyzed', call: { call_id: 'c_em', metadata: { office_id: OFFICE }, call_analysis: { call_summary: 'Urgent.' } } });
  await tool(route, 'take_message', { patient_name: 'Pat Bill', reason: 'billing', message: 'Question about my balance' }, { callId: 'c_bill' });
  await signed(route, '/retell/events', { event: 'call_analyzed', call: { call_id: 'c_bill', metadata: { office_id: OFFICE },
    call_analysis: { call_summary: 'Balance question.', custom_analysis_data: { intent: 'billing' } } } });
}

test('me: roles read with their new names and permissions; old owner/front_desk map across', async () => {
  const { route } = app();
  const o = (await get(route, '/api/me', 'owner')).json.offices.find((x) => x.id === OFFICE);
  assert.equal(o.role, 'practice_owner'); assert.equal(o.role_label, 'Owner');
  assert.ok(o.perms.includes('manage_users'));
  const d = (await get(route, '/api/me', 'desk')).json.offices[0];
  assert.equal(d.role, 'receptionist');
  assert.deepEqual(d.perms.sort(), ['manage_appointments', 'view_calls']);
  const a = await get(route, '/api/me', 'admin');
  assert.equal(a.status, 200, 'super admin with no membership still signs in');
});

test('server enforces the matrix: recordings, follow-ups, settings, billing-only calls', async () => {
  const { route } = app();
  await seed(route);
  const calls = (await get(route, '/api/calls', 'owner')).json.calls;
  const em = calls.find((c) => c.retell_call_id === 'c_em'); const bill = calls.find((c) => c.retell_call_id === 'c_bill');
  // Dentist: views calls, may not change follow-ups.
  assert.equal((await get(route, `/api/calls/${em.id}`, 'doc')).status, 200);
  assert.equal((await post(route, `/api/calls/${em.id}/follow-up`, 'doc', { status: 'closed' })).status, 403);
  assert.equal((await post(route, `/api/calls/${em.id}/follow-up`, 'desk', { status: 'called_back' })).status, 200);
  // Billing staff: only billing calls.
  const seen = (await get(route, '/api/calls', 'bill')).json.calls.map((c) => c.retell_call_id);
  assert.deepEqual(seen, ['c_bill']);
  assert.equal((await get(route, `/api/calls/${em.id}`, 'bill')).status, 403);
  assert.equal((await get(route, `/api/calls/${bill.id}`, 'bill')).status, 200);
  // Settings: change_ai. Office manager yes, receptionist no.
  assert.equal((await get(route, `/api/offices/${OFFICE}/settings`, 'mgr')).status, 200);
  assert.equal((await get(route, `/api/offices/${OFFICE}/settings`, 'desk')).status, 403);
  // Schedule: billing staff can't see it.
  assert.equal((await get(route, `/api/schedule?office_id=${OFFICE}`, 'bill')).status, 403);
  // People: manage_users. Owners, office managers and dentists have it by default; the front desk and billing do not.
  for (const w of ['mgr', 'doc']) assert.equal((await get(route, `/api/offices/${OFFICE}/team`, w)).status, 200, w);
  for (const w of ['desk', 'bill']) assert.equal((await get(route, `/api/offices/${OFFICE}/team`, w)).status, 403, w);
  assert.equal((await get(route, `/api/offices/${OFFICE}/team`, 'owner')).status, 200);
  assert.equal((await get(route, `/api/offices/${OFFICE}/team`, 'admin')).status, 200);
});

test('roles tab: an office can change what a role does; owner keeps user management', async () => {
  const { route } = app();
  await seed(route);
  const em = (await get(route, '/api/calls', 'owner')).json.calls.find((c) => c.retell_call_id === 'c_em');
  assert.equal((await post(route, `/api/calls/${em.id}/follow-up`, 'doc', { status: 'closed' })).status, 403);
  const r = await put(route, `/api/offices/${OFFICE}/roles`, 'owner', { matrix: { dentist: ['view_calls', 'manage_appointments'], practice_owner: [] } });
  assert.equal(r.status, 200);
  assert.ok(r.json.matrix.practice_owner.includes('manage_users'), 'owner cannot lose user management');
  assert.equal((await post(route, `/api/calls/${em.id}/follow-up`, 'doc', { status: 'closed' })).status, 200);
  assert.equal((await put(route, `/api/offices/${OFFICE}/roles`, 'owner', { matrix: { wizard: [] } })).status, 400);
  assert.equal((await put(route, `/api/offices/${OFFICE}/roles`, 'desk', { matrix: { dentist: [] } })).status, 403);
});

test('managers and dentists manage people, but never their own access or the owner', async () => {
  const { route, deps } = app();
  const roles = `/api/offices/${OFFICE}/roles`; const users = `/api/offices/${OFFICE}/users`;
  const team = (await get(route, `/api/offices/${OFFICE}/team`, 'doc')).json;
  assert.deepEqual(team.locked_roles, ['practice_owner', 'dentist']);
  // Own role and the owner role are out of reach; other roles are not.
  assert.equal((await put(route, roles, 'doc', { matrix: { ...team.matrix, dentist: [...team.matrix.dentist, 'change_ai'] } })).json.error, 'own_role');
  assert.equal((await put(route, roles, 'mgr', { matrix: { practice_owner: ['manage_users'] } })).json.error, 'own_role');
  assert.equal((await put(route, roles, 'doc', { matrix: { ...team.matrix, receptionist: ['view_calls'] } })).status, 200);
  // The owner can't be edited at all, not even the phone that gets urgent texts.
  for (const b of [{ active: false }, { role: 'receptionist' }, { phone: '7035550100' }, { name: 'X' }]) assert.equal((await post(route, `${users}/owner`, 'mgr', b)).json.error, 'owner_only');
  assert.equal((await post(route, `${users}/doc`, 'doc', { role: 'office_manager' })).json.error, 'not_yourself');
  assert.equal((await post(route, users, 'doc', { name: 'N', email: 'n@x.test', role: 'practice_owner' })).json.error, 'owner_only');
  assert.equal(deps.cognitoAdmin.invited.length, 0);
  // Deleting old recordings for good stays with the owner.
  assert.equal((await get(route, `/api/offices/${OFFICE}/retention`, 'doc')).status, 403);
});

test('activity log has its own permission, and older saved roles pick up the new defaults', async () => {
  const { route } = app();
  const audit = `/api/offices/${OFFICE}/audit`; const roles = `/api/offices/${OFFICE}/roles`;
  for (const w of ['owner', 'mgr', 'doc', 'admin']) assert.equal((await get(route, audit, w)).status, 200, w);
  for (const w of ['desk', 'bill']) assert.equal((await get(route, audit, w)).status, 403, w);
  await put(route, roles, 'owner', { matrix: { receptionist: ['view_calls', 'view_activity'], office_manager: ['view_calls'] } });
  assert.equal((await get(route, audit, 'desk')).status, 200);
  assert.equal((await get(route, `/api/offices/${OFFICE}/team`, 'desk')).status, 403, 'seeing activity is not managing people');
  assert.equal((await get(route, audit, 'mgr')).status, 403, 'an owner can take it away');
  const { roleMatrix } = require('../src/dashboard/rbac');
  const old = { dental: { roles: { matrix: { dentist: ['view_calls'], receptionist: ['view_calls'] }, known: ['view_calls', 'manage_users'] } } };
  assert.ok(roleMatrix(old).dentist.includes('manage_users') && roleMatrix(old).dentist.includes('view_activity'));
  assert.ok(!roleMatrix(old).receptionist.includes('manage_users'));
});

test('users tab: invite through Cognito, change role, disable and enable, guardrails', async () => {
  const { route, deps } = app();
  const inv = await post(route, `/api/offices/${OFFICE}/users`, 'owner', { name: 'Rachel', email: 'Rachel@X.test', role: 'receptionist' });
  assert.equal(inv.status, 200, JSON.stringify(inv.json));
  assert.deepEqual(deps.cognitoAdmin.invited, ['rachel@x.test']);
  assert.equal(inv.json.email_sent, true);
  assert.equal((await post(route, `/api/offices/${OFFICE}/users`, 'owner', { name: 'Rachel', email: 'rachel@x.test', role: 'receptionist' })).status, 409);
  assert.equal((await post(route, `/api/offices/${OFFICE}/users`, 'owner', { name: '', email: 'nope', role: 'x' })).json.errors.length, 3);
  const sub = inv.json.user.sub;
  const team = (await get(route, `/api/offices/${OFFICE}/team`, 'owner')).json;
  assert.ok(team.users.some((u) => u.sub === sub && u.role === 'receptionist' && u.active));
  assert.equal((await post(route, `/api/offices/${OFFICE}/users/${sub}`, 'owner', { role: 'dentist' })).json.user.role, 'dentist');
  assert.equal((await post(route, `/api/offices/${OFFICE}/users/${sub}`, 'owner', { active: false })).json.user.active, false);
  assert.equal((await post(route, `/api/offices/${OFFICE}/users/${sub}`, 'owner', { active: true })).json.user.active, true);
  // Guardrails
  assert.equal((await post(route, `/api/offices/${OFFICE}/users/owner`, 'owner', { active: false })).json.error, 'not_yourself');
  assert.equal((await post(route, `/api/offices/${OFFICE}/users/owner`, 'admin', { role: 'receptionist' })).json.error, 'last_owner');
  // A manager given user management still can't make owners.
  await put(route, `/api/offices/${OFFICE}/roles`, 'owner', { matrix: { office_manager: ['manage_users'] } });
  assert.equal((await post(route, `/api/offices/${OFFICE}/users/${sub}`, 'mgr', { role: 'practice_owner' })).json.error, 'owner_only');
  assert.equal((await post(route, `/api/offices/${OFFICE}/users/${sub}`, 'mgr', { role: 'billing_staff' })).status, 200);
  // A disabled membership can no longer sign in to that office.
  await post(route, `/api/offices/${OFFICE}/users/desk`, 'owner', { active: false });
  assert.equal((await get(route, '/api/me', 'desk')).status, 403);
  // Audit log shows these changes.
  const log = (await get(route, `/api/offices/${OFFICE}/audit`, 'owner')).json.entries.map((e) => e.action);
  for (const a of ['invite_user:receptionist', 'change_role:dentist', 'disable_user', 'enable_user', 'update_roles']) assert.ok(log.includes(a), a);
});

test('notifications: defaults, save, and who gets texts and emails for a call', async () => {
  const { route } = app();
  const n = (await get(route, `/api/offices/${OFFICE}/notifications`, 'owner')).json;
  assert.equal(n.saved, false);
  assert.deepEqual(n.roles.receptionist.emergency_call, ['in_app', 'text', 'email']);
  assert.deepEqual(n.roles.receptionist.failed_booking, ['in_app']);
  const bad = await put(route, `/api/offices/${OFFICE}/notifications`, 'owner', { roles: {}, numbers: [{ number: '12', events: [] }] });
  assert.equal(bad.status, 400);
  const ok = await put(route, `/api/offices/${OFFICE}/notifications`, 'owner', { roles: { dentist: { emergency_call: ['text'] } },
    numbers: [{ number: '(555) 555-0199', label: 'On-call cell', events: ['emergency_call', 'booking_made'] }] });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.json.numbers, [{ number: '+15555550199', label: 'On-call cell', events: ['emergency_call', 'booking_made'] }]);
  assert.equal((await put(route, `/api/offices/${OFFICE}/notifications`, 'desk', { roles: {} })).status, 403);

  const office = { dental: { notifications: { roles: { dentist: { emergency_call: ['text'] }, receptionist: { emergency_call: ['email'] } }, numbers: [{ number: '+15555550199', events: ['booking_made'] }] } } };
  const team = [{ role: 'dentist', phone: '+15555550111', email: 'doc@x' }, { role: 'front_desk', email: 'desk@x' }, { role: 'dentist', email: 'nophone@x' }];
  const em = recipientsFor(office, { emergency_tier: 2, follow_up_status: 'open' }, team);
  assert.deepEqual(em.texts, ['+15555550111']); assert.deepEqual(em.emails, ['desk@x']);
  assert.deepEqual(recipientsFor(office, { outcome: 'booked' }, team).texts, ['+15555550199']);
  assert.equal(recipientsFor({ dental: {} }, { outcome: 'booked' }, team), null, 'not saved: old setup applies');
  assert.deepEqual(eventsForCall({ outcome: 'abandoned', direction: 'inbound' }), ['missed_call_recovery']);
});

test('saved notifications text the chosen numbers once per call (staff texts on)', async () => {
  const { route, deps } = app({ env: { STAFF_TEXT_ALERTS: '1' } });
  await put(route, `/api/offices/${OFFICE}/notifications`, 'owner', { roles: {}, numbers: [{ number: '+15555550199', events: ['emergency_call'] }] });
  await post(route, `/api/offices/${OFFICE}/users/doc`, 'owner', { phone: '5555550111' });
  await seed(route);
  await signed(route, '/retell/events', { event: 'call_analyzed', call: { call_id: 'c_em', metadata: { office_id: OFFICE }, call_analysis: { call_summary: 'Urgent.' } } });
  const to = deps.staffSms.sent.map((m) => m.to).sort();
  assert.deepEqual(to, ['+15555550111', '+15555550199'], 'dentist default has text for emergencies; extra number; once');
  assert.equal(deps.sms.sent.length, 0, 'no patient texts');
});

test('alert email: informative subject and facts, still no patient details', () => {
  const call = { started_at: '2027-01-13T02:42:00Z', intent: 'new_patient', outcome: 'needs_review', follow_up_status: 'open', duration_seconds: 135,
    caller_name: 'Rosa Diaz', from_number: '+15555550123', summary: 'Rosa wants a cleaning', reason: 'cleaning' };
  const m = alertEmail({ name: 'Sonrisa Dental', timezone: 'America/New_York' }, { callLogId: 'abc', urgent: false, call, waiting: 3 }, 'https://app.example');
  assert.equal(m.subject, 'Needs call back: new patient booking, 9:42 PM');
  for (const s of ['New patient booking', 'Needs a call back', '2 min 15 sec', '3 calls', '/app#calls/abc']) assert.ok(m.text.includes(s), s);
  const all = m.subject + m.text + m.html;
  for (const phi of ['Rosa', 'Diaz', '555', 'cleaning']) assert.ok(!all.includes(phi), `leaks ${phi}`);
  assert.match(alertEmail({ name: 'X' }, { callLogId: 'a', urgent: true, call: { intent: 'emergency' } }, 'https://a').subject, /^Urgent: emergency/);
});

test('booking confirmation text: off by default, test numbers only, once', async () => {
  const office = { id: OFFICE, name: 'Test Dental', timezone: 'America/New_York', phone: '+15555550100', dental: { texting: { booking_confirmation: true } } };
  const call = { retell_call_id: 'c1', direction: 'inbound', outcome: 'booked', from_number: '+15555550123' };
  const sent = [];
  const phi = { callDetail: async () => ({ requests: [{ status: 'confirmed', start_time: '2027-01-14T15:00:00Z' }] }), isOptedOut: async () => false,
    addOutreach: async () => {}, claimBookingText: (() => { let done = false; return async () => (done ? false : (done = true)); })() };
  const sms = { send: async (m) => sent.push(m) };
  const now = new Date('2027-01-12T16:00:00Z');
  assert.deepEqual(await maybeBookingText({ office, call, deps: { phi, sms, env: {} }, now }), { skipped: 'sending_off' });
  assert.deepEqual(await maybeBookingText({ office: { ...office, dental: {} }, call, deps: { phi, sms, env: { SMS_SENDING: '1' } }, now }), { skipped: 'office_off' });
  assert.deepEqual(await maybeBookingText({ office, call, deps: { phi, sms, env: { SMS_SENDING: '1' } }, now }), { skipped: 'not_a_test_number' });
  const env = { SMS_SENDING: '1', SMS_TEST_NUMBERS: '+15555550123' };
  assert.deepEqual(await maybeBookingText({ office, call, deps: { phi, sms, env }, now }), { sent: true });
  assert.deepEqual(await maybeBookingText({ office, call, deps: { phi, sms, env }, now }), { skipped: 'already_sent' });
  assert.equal(sent.length, 1);
  assert.match(sent[0].body, /^Test Dental: You're booked for Thursday, Jan 14(,| at) 10:00 AM\. To change it, call \(555\) 555-0100\. Reply STOP/);
});

test('insights: owners, managers and dentists see numbers; front desk and billing do not; saved roles get the default', async () => {
  const { route, deps } = app();
  for (const t of ['owner', 'mgr', 'doc']) assert.equal((await get(route, `/api/overview?office_id=${OFFICE}`, t)).status, 200, t);
  for (const t of ['desk', 'bill']) {
    assert.equal((await get(route, `/api/overview?office_id=${OFFICE}`, t)).status, 403, t);
    assert.equal((await get(route, `/api/revenue?office_id=${OFFICE}`, t)).status, 403, t);
    assert.equal((await get(route, '/api/revenue', t)).status, 403, t);
  }
  assert.ok(!(await get(route, '/api/me', 'desk')).json.offices[0].perms.includes('view_insights'));
  // An office that saved its matrix before the permission existed: dentist keeps the new default, receptionist stays off.
  await deps.officeStore.updateSettings(OFFICE, { dental: { roles: { matrix: { dentist: ['view_calls'], receptionist: ['view_calls', 'manage_appointments'] } } } });
  assert.equal((await get(route, `/api/overview?office_id=${OFFICE}`, 'doc')).status, 200);
  assert.equal((await get(route, `/api/overview?office_id=${OFFICE}`, 'desk')).status, 403);
  // Turning it on for receptionists in Settings > Roles works, and the choice sticks after the save.
  const team = (await get(route, `/api/offices/${OFFICE}/team`, 'owner')).json;
  const m = { ...team.matrix, receptionist: [...team.matrix.receptionist, 'view_insights'], dentist: ['view_calls'] };
  assert.equal((await put(route, `/api/offices/${OFFICE}/roles`, 'owner', { matrix: m })).status, 200);
  assert.equal((await get(route, `/api/overview?office_id=${OFFICE}`, 'desk')).status, 200);
  assert.equal((await get(route, `/api/overview?office_id=${OFFICE}`, 'doc')).status, 403, 'unticked after the new permission was known');
});

test('the activity log stays inside one office, links calls, and /api/me carries the assistant name', async () => {
  const { route } = app();
  await seed(route);
  const call = (await get(route, `/api/calls?office_id=${OFFICE}`, 'owner')).json.calls[0];
  await post(route, `/api/calls/${call.id}/follow-up`, 'owner', { status: 'closed' });
  await put(route, `/api/offices/${ES_OFFICE}/settings`, 'owner', { dental: { faq: 'Only for the other office.' } });
  const here = (await get(route, `/api/offices/${OFFICE}/audit`, 'mgr')).json.entries;
  const there = (await get(route, `/api/offices/${ES_OFFICE}/audit`, 'owner')).json.entries;
  assert.equal(here.find((e) => e.action === 'follow_up_closed').call_id, call.id);
  assert.ok(!here.some((e) => e.action === 'update_office_settings'), "the owner's change in the other office does not show here");
  assert.ok(there.some((e) => e.action === 'update_office_settings') && !there.some((e) => e.action === 'follow_up_closed'));
  assert.ok((await get(route, '/api/me', 'owner')).json.offices.every((o) => typeof o.ai_name === 'string' && o.ai_name));
});

test('the activity log: changes are not pushed out by open tabs, and rows with no office need it in the target', async () => {
  const { route, deps: { phi } } = app();
  await put(route, `/api/offices/${OFFICE}/roles`, 'owner', { matrix: { receptionist: ['view_calls', 'manage_appointments', 'view_insights'] } });
  for (let i = 0; i < 350; i++) await phi.logAccess({ actor: 'desk', action: 'list_calls', target_type: 'office', target_id: OFFICE, office_id: OFFICE });
  await phi.logAccess({ actor: 'owner', action: 'view_campaign', target_type: 'campaign', target_id: 'c1', office_id: ES_OFFICE });
  await phi.logAccess({ actor: 'owner', action: 'run_verification_try', target_type: 'verification', target_id: `${ES_OFFICE}/s1` });
  await phi.logAccess({ actor: 'owner', action: 'admin_usage', target_type: 'all_offices', target_id: 'days=7' });
  const log = async (kind) => (await get(route, `/api/offices/${OFFICE}/audit?days=7&kind=${kind}`, 'mgr')).json.entries.map((e) => e.action);
  assert.deepEqual(await log('changes'), ['update_roles']);
  const all = await log('all');
  assert.ok(all.includes('update_roles') && all.filter((a) => a === 'list_calls').length <= 2, 'an open tab shows once an hour');
  for (const a of ['view_campaign', 'run_verification_try', 'admin_usage']) assert.ok(!all.includes(a), a);
  assert.ok((await log('views')).every((a) => /^(view|list)_/.test(a)));
});

test("only an owner changes the owner's alerts", async () => {
  const { route } = app(); const url = `/api/offices/${OFFICE}/notifications`;
  const p = (await get(route, url, 'doc')).json; const roles = structuredClone(p.roles);
  roles.receptionist.emergency_call = [];
  assert.equal((await put(route, url, 'doc', { roles, numbers: [] })).status, 200);
  roles.practice_owner.emergency_call = [];
  const no = await put(route, url, 'doc', { roles, numbers: [] });
  assert.equal(no.status, 403); assert.equal(no.json.error, 'owner_alerts');
  assert.equal((await put(route, url, 'owner', { roles, numbers: [] })).status, 200);
});

test('settings saves from two tabs: only what changed goes in, and stale role edits are refused', async () => {
  const { route } = await app();
  const url = `/api/offices/${OFFICE}`;
  const seen = (await get(route, `${url}/team`, 'owner')).json.matrix;
  assert.equal((await put(route, `${url}/roles`, 'owner', { matrix: { receptionist: ['view_calls'] }, seen })).status, 200);
  const stale = await put(route, `${url}/roles`, 'owner', { matrix: { receptionist: ['view_calls', 'play_recordings'] }, seen });
  assert.equal(stale.status, 409); assert.equal(stale.json.error, 'changed_elsewhere');
  assert.equal((await put(route, `${url}/roles`, 'owner', { matrix: { billing_staff: ['view_billing'] }, seen })).status, 200, 'another role is not affected');
  await put(route, `${url}/notifications`, 'owner', { roles: {}, numbers: [{ number: '+13125550111', label: 'Cell', events: ['emergency_call'] }] });
  const after = await put(route, `${url}/notifications`, 'owner', { roles: {} });
  assert.equal(after.json.numbers.length, 1, 'phones stay when a save does not send them');
});
