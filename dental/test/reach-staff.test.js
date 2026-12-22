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
  for (const [o, code] of [[{ staffSms: bad }, /text_failed/], [{ staffSms: slow }, /text_failed/], [{ on_call: { enabled: false }, numbers: [] }, /nobody_set_up/]]) {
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
  const real = deps.opsStore.claimPage; deps.opsStore.claimPage = () => new Promise(() => {});
  assert.equal((await urgent(route)).action, 'callback_promised'); assert.equal(texts.length, 1);
  deps.opsStore.claimPage = real;
  await runHousekeeping({ deps, now: later(CLOSED, 6) }); assert.equal(texts.length, 2, 'saved after sending, so still chased');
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

test('after hours in connect mode: the cell is texted too and chased, since its voicemail looks like an answer', async () => {
  const { route, deps, texts } = await office({ on_call: { enabled: true, transfer_number: CELL, mode: 'transfer' } });
  const r = await urgent(route);
  assert.equal(r.action, 'transfer'); assert.equal(r.transfer_number, CELL);
  await ended(route, 'call_transfer');
  assert.equal(texts.length, 1); assert.match(texts[0].body, /being connected to you now/);
  assert.equal((await deps.phi.getCall('call_1')).outcome, 'transferred');
  await runHousekeeping({ deps, now: later(CLOSED, 6) }); assert.equal(texts.length, 2);
});

test('open hours: a front desk transfer that connects pages nobody; a page already out stays, as voicemail connects too', async () => {
  const a = await office({ now: OPEN, staff_transfer: { enabled: true, number: DESK } });
  await urgent(a.route); await ended(a.route, 'call_transfer');
  assert.equal(a.texts.length, 0); assert.equal((await a.deps.phi.getCall('call_1')).outcome, 'transferred');
  const b = await office({ now: OPEN, staff_transfer: { enabled: true, number: DESK } });
  await urgent(b.route); await urgent(b.route); await tool(b.route, 'transfer_to_staff', { summary: 'x' }); await ended(b.route, 'call_transfer');
  await runHousekeeping({ deps: b.deps, now: later(OPEN, 6) });
  assert.equal(b.texts.length, 2);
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
  assert.equal(rings().length, 1); assert.equal(rings()[0][1], CELL); assert.match(rings()[0][3], /5 5 5, 5 5 5, 0 1 2 3/); assert.ok(!/Maria/.test(rings()[0][3]));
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
  await textIn(route, ' 1 ', CELL); assert.match(texts.at(-1).body, /You have \(555\) 555-0123/);
  const c = await deps.phi.getCall('call_1'); assert.ok(c.page_acked_at); assert.equal(c.follow_up_status, 'open', 'still on the list until worked');
  assert.equal(await deps.phi.getCall(`sms_${OFFICE}_15555550199`) || null, null);
  assert.ok(await deps.phi.getCall(`sms_${OFFICE}_15555550155`));
  await runHousekeeping({ deps, now: later(CLOSED, 20) }); assert.equal(texts.filter((t) => t.to === CELL && /STILL/.test(t.body)).length, 0);
});

test('working the call in the dashboard stops the page too', async () => {
  const { route, deps, texts } = await office();
  await urgent(route);
  const real = deps.phi.getCall; // the dashboard writes follow_up_at on the real clock; this test's calls are in 2027
  deps.phi.getCall = async (id) => ({ ...(await real.call(deps.phi, id)), follow_up_status: 'called_back', follow_up_at: later(CLOSED, 2).toISOString() });
  await runHousekeeping({ deps, now: later(CLOSED, 20) });
  assert.equal(texts.length, 1);
});

test('urgent patient text at night: on-call paged once per thread, others alerted, whatever auto replies are set to', async () => {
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

const RID = `sms_${OFFICE}_15555550123`;
/** An office whose clock the test can move. */
async function moving(o) { const a = await office(o); let t = Date.parse(o?.now || CLOSED); a.deps.now = () => new Date(t);
  const { createRouter } = require('../src/router'); a.route = createRouter(a.deps); a.plus = (m) => { t += m * 60000; }; a.sweep = () => runHousekeeping({ deps: a.deps, now: new Date(t) }); return a; }

test('a text that turns life-threatening pages again, even after the dentist took the first one', async () => {
  const { route, deps, texts, plus } = await moving();
  await textIn(route, 'my gum is swollen'); plus(2); await textIn(route, '1', CELL);
  const n = texts.length; plus(1); await textIn(route, "now I can't breathe");
  assert.equal(texts.length, n + 1); assert.equal(texts.at(-1).to, CELL);
  const c = await deps.phi.getCall(RID); assert.equal(c.emergency_tier, 1); assert.equal(c.page_acked_at, null, 'the old answer does not count for the new page');
});

test('the same urgency again: quiet for 15 minutes after someone took it, then paged; no double chase across the hour', async () => {
  const { route, texts, plus, sweep } = await moving({ now: '2027-01-16T03:58:00Z' });
  await textIn(route, 'my gum is swollen'); plus(4); await textIn(route, 'still swollen');
  assert.equal(texts.length, 1); for (let i = 0; i < 6; i++) { plus(5); await sweep(); }
  assert.equal(texts.length, 3); await textIn(route, '1', CELL);
  plus(6); const n = texts.length; await textIn(route, 'more swelling'); assert.equal(texts.length, n + 1); assert.match(texts.at(-1).body, /texted again/);
  await textIn(route, 'still swelling'); assert.equal(texts.length, n + 1); plus(20);
  await textIn(route, 'swollen again'); assert.match(texts.at(-1).body, /urgent text/);
});

test('two patients at once: 1 takes the one texted about last, says which, and names who still waits', async () => {
  const { route, deps, texts, plus, sweep } = await moving();
  await tool(route, 'escalate_emergency', { tier: 2 }, { callId: 'A', from: '+15555550141' }); plus(4);
  await tool(route, 'escalate_emergency', { tier: 2 }, { callId: 'B', from: '+15555550142' }); plus(2); await sweep();
  assert.match(texts.at(-1).body, /STILL WAITING.*0141/);
  await textIn(route, '1', CELL);
  assert.ok((await deps.phi.getCall('A')).page_acked_at); assert.ok(!(await deps.phi.getCall('B')).page_acked_at);
  assert.match(texts.at(-1).body, /You have \(555\) 555-0141\. Still waiting: \(555\) 555-0142/);
  await textIn(route, '1', CELL); assert.ok((await deps.phi.getCall('B')).page_acked_at);
});

test('only a person stops the chase: not Ava, not assigning it, not "no answer"', async () => {
  for (const patch of [{ follow_up_status: 'none' }, { assigned_to: 'a@x.test', assigned_at: later(CLOSED, 2).toISOString() }, { last_callback_at: later(CLOSED, 2).toISOString(), last_callback_result: 'no_answer' }]) {
    const { route, deps, texts } = await office(); await urgent(route); await deps.phi.upsertCall('call_1', patch);
    await runHousekeeping({ deps, now: later(CLOSED, 6) }); assert.equal(texts.length, 2);
  }
  const { route, deps, texts } = await office(); await urgent(route);
  await deps.phi.upsertCall('call_1', { last_callback_at: later(CLOSED, 2).toISOString(), last_callback_result: 'reached' });
  await runHousekeeping({ deps, now: later(CLOSED, 6) }); assert.equal(texts.length, 1);
});

test('patient records failing never stops the page; we are told', async () => {
  for (const f of ['getCall', 'getRef', 'addMessage', 'upsertCall', 'addEvent']) {
    const { route, deps, texts } = await office(); const real = deps.phi[f];
    deps.phi[f] = async () => { throw Object.assign(new Error('x'), { code: 'ThrottlingException' }); };
    const r = await urgent(route); deps.phi[f] = real;
    assert.equal(r.action, 'callback_promised', f); assert.equal(texts.length, 1, f); assert.match(texts[0].body, /0123/);
    if (['addMessage', 'upsertCall'].includes(f)) { await deps.ops.flush(); assert.ok(ops(deps).length >= 1, f); }
  }
});

test('everything slow: still answers inside the 7 seconds Retell waits', async () => {
  const { route, deps, texts } = await office();
  const drag = (o, k, ms) => { const f = o[k].bind(o); o[k] = async (...a) => { await new Promise((r) => setTimeout(r, ms)); return f(...a); }; };
  for (const k of ['listPages', 'claimPage', 'setPage']) drag(deps.opsStore, k, 1400);
  for (const k of ['getCall', 'getRef', 'addMessage', 'upsertCall', 'addEvent']) drag(deps.phi, k, 700);
  drag(deps.staffSms, 'send', 2600);
  const t = Date.now(); assert.equal((await urgent(route)).action, 'callback_promised');
  assert.ok(Date.now() - t < 6300, `${Date.now() - t} ms`); assert.equal(texts.length, 1);
});

test('staff phones are not patients: a second "1" and an auto-reply open no alert, and nothing is lost', async () => {
  const { route, deps, texts } = await office({ now: OPEN, on_call: { enabled: false }, numbers: [{ number: DESK, events: ['emergency_call', 'patient_text'] }, { number: CELL, events: ['emergency_call'] }] });
  await urgent(route); await textIn(route, '1', DESK); const n = texts.length;
  await textIn(route, '1', CELL); await textIn(route, '1', CELL);
  assert.equal(texts.length, n + 1); assert.match(texts.at(-1).body, /Someone else already has/); assert.ok(!(await deps.phi.getCall(`sms_${OFFICE}_15555550199`)));
  await textIn(route, "I'm driving, call me if it is urgent", DESK); await runHousekeeping({ deps, now: later(OPEN, 20) });
  assert.equal(texts.length, n + 1); assert.ok((await deps.phi.listMessages(OFFICE)).some((m) => /driving/.test(m.note)));
});

test('nothing saved in Notifications: the people Settings shows as texted for emergencies are texted', async () => {
  const { route, texts } = await office({ on_call: { enabled: false }, staff: [{ id: 's1', cognito_sub: 'o', email: 'o@x.test', phone: DESK, office_id: OFFICE, role: 'practice_owner' }, { id: 's2', cognito_sub: 'b', email: 'b@x.test', phone: CELL, office_id: OFFICE, role: 'billing_staff' }] });
  await urgent(route); assert.deepEqual(texts.map((t) => t.to), [DESK]);
});

test('one bad row does not hold up the other held alerts', async () => {
  const { route, deps, texts } = await office({ now: OPEN, numbers: [{ number: DESK, events: ['patient_text'] }] });
  for (const p of ['+15555550131', '+15555550132']) { await textIn(route, 'Is parking free?', p); await textIn(route, 'Hello?', p); }
  const n = texts.length; const real = deps.phi.getCall;
  deps.phi.getCall = async (id) => { if (/0131$/.test(id)) throw new Error('x'); return real.call(deps.phi, id); };
  await runHousekeeping({ deps, now: later(OPEN, 20) }); assert.equal(texts.length, n + 1);
});

test('tier 1 stays tier 1; a message taken after a transfer rang out pages; ER after a failed transfer is one page', async () => {
  const a = await office(); await urgent(a.route, { tier: 1 }); await urgent(a.route);
  const c = await a.deps.phi.getCall('call_1'); assert.equal(c.emergency_tier, 1); assert.equal(c.outcome, 'advised_er'); assert.equal(a.texts.length, 1);
  const b = await office({ now: OPEN, staff_transfer: { enabled: true, number: DESK } });
  await urgent(b.route); const m = await tool(b.route, 'take_message', { name: 'Maria', reason: 'callback', note: 'x' });
  assert.equal(b.texts.length, 1); assert.match(m.say, /has been alerted/);
  const d = await office({ now: OPEN, staff_transfer: { enabled: true, number: DESK } });
  await urgent(d.route); await urgent(d.route, { tier: 1 }); await ended(d.route, 'user_hangup'); assert.equal(d.texts.length, 1);
});

test('logs never carry the number inside a text thread id', () => {
  const log = require('../src/lib/log'); const was = process.env.DENTAL_SILENT; const out = []; const real = console.log;
  process.env.DENTAL_SILENT = ''; console.log = (x) => out.push(x);
  try { log.info('page', { call_id: RID }); log.info('page', { call_id: 'call_abc123456789' }); } finally { console.log = real; process.env.DENTAL_SILENT = was; }
  assert.ok(!/5550123/.test(out[0])); assert.match(out[0], /\*\*\*0123/); assert.match(out[1], /call_abc123456789/);
});

test('words: urgent in English and Spanish, and calm ones that only sound urgent', () => {
  const { classify } = require('../src/sms/auto-reply'); const is = (want, list) => { for (const t of list) assert.equal(classify(t).intent, want, t); };
  is('emergency', ["I can't breathe", 'no puedo respirar, tengo la cara hinchada', 'Tengo hinchado el cuello', 'No para de sangrar', 'reacción alérgica', 'should I call 911?', 'mi hijo se desmayó', 'Me cuesta tragar']);
  is('urgent', ['my tooth is killing me, pain is 10 out of 10', 'really bad toothache please help', 'it hurts so bad', "tooth pain, can't sleep", 'I knocked my tooth out', 'need to be seen asap, tooth pain',
    'me sangra mucho', 'me duele muchísimo la muela', 'Tengo mucho dolor', 'se me rompió un diente', 'Es una emergencia', 'Not an emergency but my face is swollen', 'cara hinchada']);
  for (const t of ['Not urgent, can I move my cleaning?', 'No emergency, just checking my appt', 'Please send me the invoice asap', 'My address is 911 Oak St', 'My number is 919-911-2222', 'No es urgente, quiero cambiar mi cita', 'No swelling, all good'])
    assert.ok(!['urgent', 'emergency'].includes(classify(t).intent), t);
  is('emergency', ["I can't breath", 'cant breath my throat is closing', 'unable to breathe', 'not able to swallow', 'having a hard time breathing', 'swelling went down but I cannot breathe', 'no fever but trouble swallowing']);
  is('urgent', ['my tooth broke in half and it hurts', 'tooth just broke', 'he fell and his front tooth is loose and bloody', 'se le cayó un diente y sangra', 'tengo la cara inflamada', "no urgent care is open and I'm in pain",
    "there's no emergency dentist open, my crown fell out", 'pain level 10/10', 'pain level is a 10', 'There is blood everywhere', 'my face is puffed up', 'no puedo abrir la boca', 'se me salió un diente', "swelling hasn't gone down", 'bleeding stopped but started again', 'no pain but my face is swollen']);
  for (const t of ['Swelling has gone down, thanks!', 'the bleeding stopped, thank you', 'Please update my emergency contact', 'I had an emergency at work, need to reschedule', 'Something urgent came up, can I cancel tomorrow?',
    'tooth pain started 10/10', 'no trouble breathing, just checking in', "I'm not in severe pain", 'no tengo mucho dolor'])
    assert.ok(!['urgent', 'emergency'].includes(classify(t).intent), t);
});

test('Twilio down for the first page: a later text starts a fresh page that is chased and can be answered', async () => {
  for (const gap of [30, 180]) {
    const { route, deps, texts, plus, sweep } = await moving(); const send = deps.staffSms.send;
    deps.staffSms.send = async () => { throw new Error('x'); };
    await textIn(route, 'my gum is swollen'); for (let m = 0; m < gap; m += 5) { plus(5); await sweep(); }
    deps.staffSms.send = send; await textIn(route, 'the swelling is worse'); assert.equal(texts.length, 1);
    plus(6); await sweep(); assert.equal(texts.length, 2, 'chased');
    await textIn(route, '1', CELL); assert.match(texts.at(-1).body, /You have/); assert.ok((await deps.phi.getCall(RID)).page_acked_at);
  }
});

test('the server stops between saving the page and sending it: the 5-minute job sends it, and chases it', async () => {
  const { deps, texts, plus, sweep } = await moving();
  await deps.phi.upsertCall('call_9', { office_id: OFFICE, follow_up_status: 'open', emergency_tier: 2 });
  await deps.opsStore.claimPage('call_9#1', { office_id: OFFICE, retell_call_id: 'call_9', kind: 'urgent_dental', tier: 2, on_call: true, at: deps.now().toISOString(), phone: PATIENT });
  plus(3); await Promise.all([sweep(), sweep()]); assert.equal(texts.length, 1); assert.match(texts[0].body, /0123/);
  plus(5); await sweep(); assert.equal(texts.length, 2);
});

test('a page saved late, after its text went out, is not sent a second time', async () => {
  const { route, deps, texts, plus, sweep } = await moving(); const real = deps.opsStore.claimPage;
  deps.opsStore.claimPage = async (...a) => { await new Promise((r) => setTimeout(r, 1200)); return real(...a); };
  await urgent(route); await new Promise((r) => setTimeout(r, 500));
  await textIn(route, '1', CELL); const n = texts.length; plus(6); await sweep(); plus(10); await sweep(); assert.equal(texts.length, n);
});

test('a number left in switched-off settings or a former employee is a patient again', async () => {
  const staff = [{ id: 's1', cognito_sub: 'x', email: 'x@x.test', phone: PATIENT, office_id: OFFICE, role: 'receptionist', active: false }];
  const { route, texts } = await office({ staff, numbers: [{ number: DESK, events: ['emergency_call'] }], on_call: { enabled: false, transfer_number: PATIENT } });
  await textIn(route, "I can't breathe"); assert.equal(texts.filter((t) => t.to === DESK && /urgent text/.test(t.body)).length, 1);
});

test('nobody answered and the reminders ran out: a new urgent text starts over', async () => {
  const { route, texts, plus, sweep } = await moving();
  await textIn(route, 'my gum is swollen'); for (let i = 0; i < 5; i++) { plus(5); await sweep(); }
  assert.equal(texts.length, 3); await textIn(route, 'please someone, I am bleeding a lot'); assert.equal(texts.length, 4);
  plus(6); await sweep(); assert.equal(texts.length, 5);
});

test('the database hangs: Ava still answers in time, in both on-call modes', async () => {
  for (const mode of ['callback', 'transfer']) {
    const { route, deps, texts } = await office({ on_call: { enabled: true, transfer_number: CELL, mode } }); const hang = () => new Promise(() => {});
    for (const k of ['getCall', 'getRef', 'putRef', 'addMessage', 'upsertCall', 'addEvent']) deps.phi[k] = hang;
    for (const k of ['listPages', 'claimPage', 'setPage', 'claimAlert']) deps.opsStore[k] = hang;
    const t = Date.now(); const r = await urgent(route);
    assert.ok(Date.now() - t < 5500, `${Date.now() - t} ms`); assert.equal(texts.length, 1); assert.equal(r.action, mode === 'transfer' ? 'transfer' : 'callback_promised');
  }
});

test('connect mode reminders ask for a call back; a message is not promised a call when the page failed', async () => {
  const a = await office({ on_call: { enabled: true, transfer_number: CELL, mode: 'transfer' } });
  await urgent(a.route); await runHousekeeping({ deps: a.deps, now: later(CLOSED, 6) });
  assert.match(a.texts[1].body, /STILL WAITING\. A patient needs an urgent call back/);
  const b = await office({ now: OPEN, staff_transfer: { enabled: true, number: DESK }, staffSms: { sent: [], async send() { throw new Error('x'); } } });
  await urgent(b.route); assert.match((await tool(b.route, 'take_message', { reason: 'callback', note: 'x' })).say, /Do not promise/);
});
