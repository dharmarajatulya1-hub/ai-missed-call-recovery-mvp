const test = require('node:test');
const assert = require('node:assert');
const { makeApp, tool, signed, OFFICE } = require('./helpers');
const { twilioSignature } = require('../src/sms/inbound');
const { runHousekeeping } = require('../src/jobs/housekeeping');
const { createTwilioVoice } = require('../src/voice/twilio');
const { notificationPrefs } = require('../src/notify/prefs');

const OPEN = '2027-01-12T15:00:00Z';   // Tue 10:00 ET
const CLOSED = '2027-01-16T03:00:00Z'; // Fri 22:00 ET
const CELL = '+15555550199'; const DESK = '+15555550102'; const PATIENT = '+15555550123'; const LINE = '+15555550100';
const ENV = { TWILIO_AUTH_TOKEN: 'tw', TWILIO_SMS_WEBHOOK_URL: 'https://s.test/twilio/sms', STAFF_TEXT_ALERTS: '1', STAFF_ALERT_FROM: LINE,
  STAFF_ALERT_LINK: 'https://app.example.test/app', OPS_ALERT_EMAIL: 'ops@example.com' };
const later = (iso, min) => new Date(Date.parse(iso) + min * 60000);
const ops = (deps) => deps.alerter.digests.filter((d) => d.office_id === 'svaraa-ops');
const mail = (deps) => deps.alerter.digests.filter((d) => d.office_id === OFFICE);

/** An office set up only through the dashboard: no hand-written transfer number, unless the test adds one. */
async function office({ now = CLOSED, on_call = { enabled: true, transfer_number: CELL }, staff_transfer, numbers, env, ...o } = {}) {
  const a = makeApp({ now, env: { ...ENV, ...env }, ...o });
  await a.deps.officeStore.updateSettings(OFFICE, { dental: { office_transfer_number: null, on_call, staff_transfer: staff_transfer || { enabled: false },
    staff_text_alerts: { enabled: false }, ...(numbers ? { notifications: { roles: {}, numbers } } : {}) } });
  return { ...a, texts: a.deps.staffSms.sent };
}
let n = 0;
const textIn = (route, Body, From = PATIENT) => {
  const p = { MessageSid: `SMr${++n}`, From, To: LINE, Body };
  return route({ method: 'POST', path: '/twilio/sms', headers: { 'x-twilio-signature': twilioSignature(ENV.TWILIO_SMS_WEBHOOK_URL, p, 'tw') }, rawBody: new URLSearchParams(p).toString() });
};
const urgent = (route, extra = {}) => tool(route, 'escalate_emergency', { tier: 2, summary: 'severe toothache since Friday', patient_name: 'Maria Lopez', ...extra });
const ended = (route, disconnection_reason) => signed(route, '/retell/events', { event: 'call_ended', call: { call_id: 'call_1', direction: 'inbound', from_number: PATIENT, to_number: LINE,
  start_timestamp: 1, end_timestamp: 60001, disconnection_reason, transcript: 'Agent: Let me connect you. User: thanks', metadata: { office_id: OFFICE } } });

test('after hours: the on-call phone is texted before Ava promises a call back', async () => {
  const { route, deps, texts } = await office();
  const r = await urgent(route);
  assert.equal(r.action, 'callback_promised'); assert.equal(r.callback_within_minutes, 30); assert.match(r.say, /30 minutes/);
  assert.equal(texts.length, 1); assert.equal(texts[0].to, CELL);
  assert.match(texts[0].body, /\(555\) 555-0123/);
  assert.ok(!/toothache|Maria|Lopez/.test(texts[0].body), 'no name or reason');
  assert.ok((await deps.phi.getCall('call_1')).paged_at);
  await urgent(route);
  assert.equal(texts.length, 1, 'one page per call');
});

test('after hours: no promise when the text fails, texting is off, or nobody is set up; we are told', async () => {
  const bad = { sent: [], async send() { const e = new Error('x'); e.code = 'sms_failed'; throw e; } };
  const slow = { sent: [], send: () => new Promise(() => {}) };
  for (const [o, code] of [[{ staffSms: bad }, /text_failed/], [{ staffSms: slow }, /text_failed/], [{ on_call: { enabled: false } }, /nobody_set_up/]]) {
    const { route, deps } = await office(o);
    const r = await urgent(route);
    assert.equal(r.action, 'flagged_for_team'); assert.match(r.say, /Do not promise/);
    assert.ok(!(await deps.phi.getCall('call_1')).paged_at);
    assert.equal(ops(deps).length, 0, 'not while the caller waits');
    await ended(route, 'agent_hangup');
    assert.match(ops(deps)[0].text, code);
  }
});

test('a page that reached nobody is tried again when Ava asks again', async () => {
  let down = true; const sent = [];
  const { route } = await office({ staffSms: { sent, async send(m) { if (down) throw new Error('x'); sent.push(m); } } });
  assert.equal((await urgent(route)).action, 'flagged_for_team');
  down = false;
  assert.equal((await urgent(route)).action, 'callback_promised'); assert.equal(sent.length, 1);
});

test('a slow database does not stop the page', async () => {
  const { route, deps, texts } = await office();
  deps.opsStore.claimPage = () => new Promise(() => {});
  assert.equal((await urgent(route)).action, 'callback_promised'); assert.equal(texts.length, 1);
});

test('open hours: an office set up in the dashboard gets the transfer; if it does not connect, someone is paged', async () => {
  const { route, deps, texts } = await office({ now: OPEN, staff_transfer: { enabled: true, number: DESK } });
  const r = await urgent(route, { callback_number: '555-555-0177' });
  assert.equal(r.action, 'transfer'); assert.equal(r.transfer_number, DESK); assert.equal(texts.length, 0);
  const again = await urgent(route);
  assert.equal(again.action, 'callback_promised', 'not rung twice'); assert.equal(texts.length, 1);
  await ended(route, 'agent_hangup');
  assert.equal(texts.length, 1);
  assert.equal((await deps.phi.getCall('call_1')).outcome, 'message_taken');
});

test('open hours: the caller hangs up while the desk rings: paged with the number they gave, not counted as transferred', async () => {
  const { route, deps, texts } = await office({ now: OPEN, staff_transfer: { enabled: true, number: DESK } });
  await urgent(route, { callback_number: '555-555-0177' });
  await ended(route, 'user_hangup'); await ended(route, 'user_hangup');
  assert.equal(texts.length, 1); assert.match(texts[0].body, /555-0177/);
  const c = await deps.phi.getCall('call_1');
  assert.equal(c.outcome, 'message_taken'); assert.equal(c.follow_up_status, 'open');
});

test('a transfer that connects pages nobody', async () => {
  const { route, deps, texts } = await office({ on_call: { enabled: true, transfer_number: CELL, mode: 'transfer' } });
  const r = await urgent(route);
  assert.equal(r.action, 'transfer'); assert.equal(r.transfer_number, CELL);
  await ended(route, 'call_transfer');
  assert.equal(texts.length, 0); assert.equal((await deps.phi.getCall('call_1')).outcome, 'transferred');
});

test('open hours with transfers off: the team is texted and Ava does not say "when the office opens"', async () => {
  const { route, texts } = await office({ now: OPEN, on_call: { enabled: false }, numbers: [{ number: DESK, events: ['emergency_call'] }] });
  const r = await urgent(route);
  assert.equal(r.action, 'flagged_for_team'); assert.match(r.say, /has been alerted/); assert.ok(!/opens/.test(r.say));
  assert.equal(texts[0].to, DESK);
});

test('nobody answers: text again and ring at 5 minutes, once more at 15, then the Svaraa team hears; two runs at once do it once', async () => {
  const { route, deps, texts } = await office();
  await urgent(route);
  await runHousekeeping({ deps, now: later(CLOSED, 4) }); assert.equal(texts.length, 1);
  await Promise.all([runHousekeeping({ deps, now: later(CLOSED, 6) }), runHousekeeping({ deps, now: later(CLOSED, 6) })]);
  assert.equal(texts.length, 2); assert.match(texts[1].body, /STILL WAITING/);
  const rings = () => deps.twilioVoice.calls.filter((c) => c[0] === 'ring');
  assert.equal(rings().length, 1); assert.equal(rings()[0][1], CELL); assert.ok(!/555-0123|Maria/.test(rings()[0][3]));
  await runHousekeeping({ deps, now: later(CLOSED, 11) }); assert.equal(texts.length, 2);
  for (const m of [16, 21, 60, 130, 200]) await runHousekeeping({ deps, now: later(CLOSED, m) });
  assert.equal(texts.length, 3); assert.equal(rings().length, 2);
  assert.equal(ops(deps).filter((m) => /picked up/.test(m.subject)).length, 1);
  assert.ok(!/555-0123/.test(ops(deps)[0].text));
});

test('a reply of 1 from the on-call phone stops it and is not a patient text; a stranger\'s 1 is', async () => {
  const { route, deps, texts } = await office();
  await urgent(route);
  await textIn(route, '1', '+15555550155');
  await textIn(route, ' 1 ', CELL);
  const c = await deps.phi.getCall('call_1'); assert.ok(c.page_acked_at); assert.equal(c.follow_up_status, 'open', 'still on the list until worked');
  assert.equal(await deps.phi.getCall(`sms_${OFFICE}_15555550199`) || null, null);
  assert.ok(await deps.phi.getCall(`sms_${OFFICE}_15555550155`));
  await runHousekeeping({ deps, now: later(CLOSED, 20) }); assert.equal(texts.filter((t) => t.to === CELL && /STILL/.test(t.body)).length, 0);
});

test('working the call in the dashboard stops the page too', async () => {
  const { route, deps, texts } = await office();
  await urgent(route);
  await deps.phi.upsertCall('call_1', { follow_up_status: 'called_back' });
  await runHousekeeping({ deps, now: later(CLOSED, 20) });
  assert.equal(texts.length, 1);
});

test('urgent patient text at night: on-call paged once an hour per thread, others alerted, whatever auto replies are set to', async () => {
  const { route, deps, texts } = await office({ numbers: [{ number: DESK, events: ['emergency_call'] }] });
  await textIn(route, 'my face is swelling and it hurts badly');
  assert.deepEqual(texts.map((t) => t.to).sort(), [CELL, DESK].sort());
  const page = texts.find((t) => t.to === CELL); assert.match(page.body, /urgent text/); assert.match(page.body, /555-0123/);
  assert.ok(texts.every((t) => !/swelling/.test(t.body)));
  await textIn(route, 'the swelling is worse');
  assert.equal(texts.length, 2);
  await runHousekeeping({ deps, now: later(CLOSED, 6) }); assert.equal(texts.length, 3, 'chased like a call');
});

test('ordinary patient text: staff told once, no details, then again only if more came in and nobody looked', async () => {
  const { route, deps, texts } = await office({ now: OPEN, numbers: [{ number: DESK, events: ['patient_text'] }] });
  await textIn(route, 'Can I move my cleaning to Tuesday?');
  assert.equal(texts.length, 1); assert.equal(texts[0].to, DESK); assert.match(texts[0].body, /New text from a patient/);
  assert.ok(!/cleaning|0123/.test(texts[0].body)); assert.match(texts[0].body, /app#calls\//);
  await runHousekeeping({ deps, now: later(OPEN, 16) }); assert.equal(texts.length, 1, 'nothing new, nothing sent');
  await textIn(route, 'or Wednesday works'); assert.equal(texts.length, 1);
  await runHousekeeping({ deps, now: later(OPEN, 5) }); assert.equal(texts.length, 1);
  await Promise.all([runHousekeeping({ deps, now: later(OPEN, 17) }), runHousekeeping({ deps, now: later(OPEN, 17) })]); assert.equal(texts.length, 2);
  await runHousekeeping({ deps, now: later(OPEN, 60) }); assert.equal(texts.length, 2);
});

test('ordinary text at night: email now, staff phones at 8 AM, and not at all if someone handled it', async () => {
  const staff = [{ id: 's1', cognito_sub: 'd', email: 'desk@x.test', phone: DESK, office_id: OFFICE, role: 'receptionist' }];
  for (const handled of [false, true]) {
    const { route, deps, texts } = await office({ staff, numbers: [] });
    await textIn(route, 'Do you have anything Monday?');
    assert.equal(texts.length, 0); assert.equal(mail(deps).length, 1); assert.ok(!/Monday|0123/.test(mail(deps)[0].text + mail(deps)[0].html));
    await runHousekeeping({ deps, now: later(CLOSED, 120) }); assert.equal(texts.length, 0);
    if (handled) await deps.phi.upsertCall(`sms_${OFFICE}_15555550123`, { follow_up_status: 'closed' });
    await runHousekeeping({ deps, now: later(CLOSED, 10 * 60 + 5) });
    assert.equal(texts.length, handled ? 0 : 1); assert.equal(mail(deps).length, 1);
  }
});

test('"ok thanks" and STOP alert nobody; a failing alert never loses the text', async () => {
  const { route, deps, texts } = await office({ now: OPEN, numbers: [{ number: DESK, events: ['patient_text'] }] });
  await textIn(route, 'ok thanks'); await textIn(route, 'STOP'); assert.equal(texts.length, 0);
  deps.staffSms.send = async () => { throw new Error('x'); };
  assert.equal((await textIn(route, 'Is parking free?')).status, 200);
  assert.ok((await deps.phi.listMessages(OFFICE)).some((m) => m.note === 'Is parking free?'));
  assert.equal(ops(deps).length, 1);
});

test('before notifications are saved, texts alert the after-call numbers; saved offices get the new default', async () => {
  const { route, deps, texts } = await office({ now: OPEN });
  await deps.officeStore.updateSettings(OFFICE, { dental: { staff_text_alerts: { enabled: true, to: [DESK] } } });
  await textIn(route, 'Is parking free?'); assert.equal(texts[0].to, DESK);
  const old = { dental: { notifications: { roles: { receptionist: { emergency_call: ['text'] } }, numbers: [] } } };
  assert.deepEqual(notificationPrefs(old).roles.receptionist.patient_text, ['in_app', 'text', 'email']);
  old.dental.notifications.roles.receptionist.patient_text = [];
  assert.deepEqual(notificationPrefs(old).roles.receptionist.patient_text, []);
});

test('settings: how on-call works is saved, checked, and kept when an older page leaves it out', async () => {
  const { route } = await office();
  const save = async (on_call) => { const r = await route({ method: 'PUT', path: `/api/offices/${OFFICE}/settings`, headers: { authorization: 'Bearer dev' }, rawBody: JSON.stringify({ dental: { on_call } }) }); return { status: r.status, json: JSON.parse(r.body) }; };
  assert.equal((await save({ enabled: true, transfer_number: CELL, mode: 'transfer', callback_minutes: 20 })).status, 200);
  const r = await save({ enabled: true, transfer_number: CELL });
  assert.deepEqual(r.json.dental.on_call, { enabled: true, transfer_number: CELL, mode: 'transfer', callback_minutes: 20 });
  assert.equal((await save({ enabled: true, transfer_number: CELL, mode: 'pager' })).status, 400);
});

test('ringing a phone sends Twilio one escaped, spoken line', async () => {
  let got; const tv = createTwilioVoice({ accountSid: 'AC1', authToken: 't', fetchImpl: async (u, o) => { got = { u, b: new URLSearchParams(o.body) }; return { ok: true, text: async () => '{}' }; } });
  await tv.ring({ to: CELL, from: LINE, say: 'Smith & Sons <Dental>' });
  assert.match(got.u, /\/Accounts\/AC1\/Calls\.json$/); assert.equal(got.b.get('To'), CELL); assert.match(got.b.get('Twiml'), /Smith &amp; Sons &lt;Dental&gt;/);
});
