const test = require('node:test');
const assert = require('node:assert');
const { makeApp, signed, OFFICE } = require('./helpers');
const { importCsv } = require('../src/outbound/csv-import');
const { runOutreach } = require('../src/outbound/runner');
const { buildOutboundCallRequest } = require('../src/prompts/reactivation');

// Made-up patients (555-01xx numbers are reserved for fiction).
const OD_RECALL = [
  'Due Date,Patient,Age,Type,Interval,#Remind,LastRemind,Contact,Status,Note,Billing Type,WebSched,Carrier Name',
  '10/31/2026,"Haddad, Hannah",50,Prophy,6m,0,,(952) 555-0164,,,Insurance,,United Concordia',
  '12/10/2023,"Turner, Grace",45,Prophy,6m,2,09/08/2026,(952) 555-0120,,,Insurance,,Delta Dental',
  '11/02/2026,"Nguyen, Bao",33,Prophy,6m,0,,,,,Insurance,,'
].join('\n');
const DENTRIX_TX = [
  'Patient Name,Chart #,Birthdate,Home Phone,Proc Code,Description,Tooth,Fee,TP Date,Provider,Appt Date',
  '"Romero, Caleb",RV5650,08/18/1987,(612) 555-0174,D2740,Crown porcelain,14,1200.00,05/01/2026,Dr. Priya Patel,',
  '"Romero, Caleb",RV5650,08/18/1987,(612) 555-0174,D2950,Core buildup,14,250.00,05/01/2026,Dr. Priya Patel,',
  '"Diaz, Ana",RV5651,02/02/1990,(612) 555-0175,D4341,SRP,UR,260.00,05/01/2026,DDS1,01/20/2027'
].join('\n');

const TUE_NOON_ET = '2027-01-12T17:00:00Z';
const TEST_PHONES = '+19525550164,+16125550174';

function app(opts = {}) {
  const placed = [];
  const retell = { async createPhoneCall(body) { placed.push(body); return { call_id: `call_out_${placed.length}`, call_status: 'registered' }; } };
  const a = makeApp({ now: opts.now || TUE_NOON_ET, retell, env: { OUTREACH_ENABLED: '1', OUTREACH_TEST_NUMBERS: TEST_PHONES, RETELL_OUTBOUND_AGENT_ID: 'agent_out', OUTREACH_FROM_NUMBER: '+15555550100', ...(opts.env || {}) } });
  const ready = opts.voiceOff ? Promise.resolve() : a.deps.officeStore.updateSettings(OFFICE, { dental: { outreach: { channels: { voice: true, sms: false } } } });
  return { ...a, placed, ready };
}

function apiCall(route, method, path, body) {
  return route({ method, path, headers: { authorization: 'Bearer dev' }, rawBody: body ? JSON.stringify(body) : '' })
    .then((r) => ({ status: r.status, json: r.body ? JSON.parse(r.body) : null }));
}

async function newCampaign(route, { attest = true, files, channel = 'voice' } = {}) {
  const res = await apiCall(route, 'POST', '/api/campaigns', {
    office_id: OFFICE, name: 'January recall', attest, channel,
    files: files || [{ name: 'opendental_recall.csv', text: OD_RECALL }, { name: 'dentrix_unscheduled.csv', text: DENTRIX_TX }]
  });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  return res.json.campaign;
}

test('CSV import keeps only what the call needs and skips scheduled, phoneless and duplicate rows', () => {
  const now = new Date(TUE_NOON_ET);
  const rec = importCsv(OD_RECALL, { fileName: 'recall.csv', now });
  assert.equal(rec.vendor, 'Open Dental');
  assert.equal(rec.targets.length, 2);
  assert.equal(rec.skipped.no_phone, 1);
  assert.deepEqual(rec.targets.map((t) => t.campaign), ['hygiene_recall', 'lapsed_patient']); // Grace is 3 years past due
  const tx = importCsv(DENTRIX_TX, { fileName: 'tx.csv', now });
  assert.equal(tx.kind, 'treatment');
  assert.equal(tx.targets.length, 1);           // Caleb once (two procedures), Ana already scheduled
  assert.equal(tx.skipped.already_scheduled, 1);
  const t = tx.targets[0];
  assert.deepEqual(Object.keys(t).sort(), ['campaign', 'dob', 'due_date', 'first_name', 'last_name', 'phone', 'pms_ref', 'provider_last_name', 'row']);
  assert.equal(t.dob, '1987-08-18');
  assert.equal(t.provider_last_name, 'Patel');
  assert.ok(!JSON.stringify(t).includes('Crown') && !JSON.stringify(t).includes('1200'), 'no procedure or fee kept');
});

test('call request sends Retell only the first name, never last name, birthdate or procedure', () => {
  const body = buildOutboundCallRequest({ office: { id: OFFICE, name: 'Maple Grove', phone: '555-555-0100', dental: {} },
    patient: { phone: '+16125550174', first_name: 'Caleb', last_name: 'Romero', dob: '1987-08-18', provider_last_name: 'Patel' },
    campaign: 'unscheduled_treatment', fromNumber: '+15555550100', agentId: 'agent_out', metadata: { campaign_id: 'c1', target_id: 'T00001' } });
  const s = JSON.stringify(body);
  assert.ok(!s.includes('Romero') && !s.includes('1987'));
  assert.equal(body.retell_llm_dynamic_variables.recommending_provider, 'Dr. Patel');
  assert.equal(body.metadata.target_id, 'T00001');
});

test('dashboard: import, list with counts, start; front-desk transitions are checked', async () => {
  const { route, ready } = app(); await ready;
  const c = await newCampaign(route);
  assert.equal(c.status, 'draft');
  assert.equal(c.target_count, 3);
  assert.equal(c.consent_attested, true);
  const list = await apiCall(route, 'GET', '/api/outreach');
  assert.equal(list.json.status.enabled, true);
  assert.equal(list.json.status.live, false);
  assert.equal(list.json.campaigns[0].summary.queued, 3);
  assert.equal((await apiCall(route, 'POST', `/api/campaigns/${c.id}/status`, { status: 'paused' })).status, 409); // draft can't pause
  assert.equal((await apiCall(route, 'POST', `/api/campaigns/${c.id}/status`, { status: 'running' })).json.campaign.status, 'running');
  const detail = await apiCall(route, 'GET', `/api/campaigns/${c.id}`);
  assert.equal(detail.json.targets.length, 3);
  assert.ok(!('dob' in detail.json.targets[0]));
  assert.equal((await apiCall(route, 'GET', '/api/campaigns/00000000-0000-4000-8000-000000000000')).status, 404);
  const bad = await apiCall(route, 'POST', '/api/campaigns', { office_id: OFFICE, files: [{ name: 'x.csv', text: 'a,b\n1,2' }] });
  assert.equal(bad.status, 400);
});

test('dialer: test mode dials only allowlisted numbers, inside calling hours, with the gate', async () => {
  const { route, deps, placed, ready } = app(); await ready;
  const c = await newCampaign(route);
  await apiCall(route, 'POST', `/api/campaigns/${c.id}/status`, { status: 'running' });

  // 8:30am ET: quiet hours, nothing dialed
  let r = await runOutreach({ deps, now: new Date('2027-01-12T13:30:00Z') });
  assert.equal(r.dialed, 0);
  r = await runOutreach({ deps, now: new Date(TUE_NOON_ET) });
  assert.equal(r.dialed, 2);
  assert.equal(r.held, 1); // Grace (+19525550120) isn't a test number
  assert.deepEqual(placed.map((p) => p.to_number).sort(), ['+16125550174', '+19525550164']);
  assert.equal(placed[0].override_agent_id, 'agent_out');
  assert.equal(placed[0].from_number, '+15555550100');
  assert.ok(placed[0].idempotency_key.endsWith('-1'));
  // The outbound call shows in Calls immediately, with the patient as the number.
  const calls = await deps.phi.listCalls([OFFICE], {});
  const out = calls.find((x) => x.direction === 'outbound');
  assert.ok(['+16125550174', '+19525550164'].includes(out.from_number));
  assert.equal(out.campaign_name, 'January recall');
  // Same day again: daily cap (1 touch per day) keeps them from a second call
  const targets = await deps.campaigns.listTargets(c.id);
  for (const t of targets.filter((x) => x.status === 'dialing')) await deps.campaigns.updateTarget(c.id, t.id, { status: 'queued' });
  r = await runOutreach({ deps, now: new Date('2027-01-12T18:00:00Z') });
  assert.equal(r.dialed, 0);
  assert.equal(r.waiting, 2);
});

test('dialer is inert unless switched on, and without consent confirmation patients are blocked', async () => {
  const off = app({ env: { OUTREACH_ENABLED: '' } }); await off.ready;
  const c0 = await newCampaign(off.route);
  await apiCall(off.route, 'POST', `/api/campaigns/${c0.id}/status`, { status: 'running' });
  assert.equal((await runOutreach({ deps: off.deps, now: new Date(TUE_NOON_ET) })).skipped, 'disabled');
  assert.equal(off.placed.length, 0);

  const { route, deps, placed, ready } = app(); await ready;
  const c = await newCampaign(route, { attest: false });
  await apiCall(route, 'POST', `/api/campaigns/${c.id}/status`, { status: 'running' });
  const r = await runOutreach({ deps, now: new Date(TUE_NOON_ET) });
  assert.equal(placed.length, 0);
  assert.equal(r.blocked, 2);
  const detail = await apiCall(route, 'GET', `/api/campaigns/${c.id}`);
  assert.equal(detail.json.summary.blocked_reasons.no_consent, 2);
});

async function dialOne() {
  const ctx = app({ env: { OUTREACH_TEST_NUMBERS: '+16125550174' } }); await ctx.ready;
  const c = await newCampaign(ctx.route);
  await apiCall(ctx.route, 'POST', `/api/campaigns/${c.id}/status`, { status: 'running' });
  await runOutreach({ deps: ctx.deps, now: new Date(TUE_NOON_ET) });
  assert.equal(ctx.placed.length, 1);
  const body = ctx.placed[0];
  const call = { call_id: 'call_out_1', direction: 'outbound', from_number: body.from_number, to_number: body.to_number, metadata: body.metadata };
  return { ...ctx, campaign: c, call, target: await ctx.deps.campaigns.getTarget(c.id, body.metadata.target_id) };
}

const ended = (call, extra) => ({ event: 'call_ended', call: { ...call, start_timestamp: Date.parse(TUE_NOON_ET), end_timestamp: Date.parse(TUE_NOON_ET) + 30000, ...extra } });

test('voicemail is retried once after 48 hours, then left as voicemail', async () => {
  const { route, deps, campaign, call, target } = await dialOne();
  await signed(route, '/retell/events', ended(call, { disconnection_reason: 'voicemail_reached', transcript: 'Agent: Hi, this is Ava…' }));
  let t = await deps.campaigns.getTarget(campaign.id, target.id);
  assert.equal(t.status, 'queued');
  assert.equal(t.last_result, 'voicemail');
  assert.equal(t.next_attempt_at, new Date(Date.parse(TUE_NOON_ET) + 48 * 3600000).toISOString());
  assert.equal((await deps.phi.getCall('call_out_1')).outcome, 'voicemail');
  // second attempt (attempts=2 = max) ends in voicemail too: final
  await deps.campaigns.updateTarget(campaign.id, target.id, { attempts: 2, status: 'dialing' });
  await signed(route, '/retell/events', ended({ ...call, call_id: 'call_out_2' }, { disconnection_reason: 'voicemail_reached' }));
  t = await deps.campaigns.getTarget(campaign.id, target.id);
  assert.equal(t.status, 'voicemail');
});

test('answered call: identity check by birthdate, booking request lands in Calls and on the campaign', async () => {
  const { route, deps, campaign, call, target } = await dialOne();
  const tool = (name, args) => signed(route, `/retell/tools/${name}`, { name, args, call }).then((r) => r.json);
  assert.equal((await tool('verify_identity', { date_of_birth: '1987-08-19' })).verified, false);
  assert.equal((await tool('verify_identity', { date_of_birth: '1987-08-18' })).verified, true);
  assert.match((await tool('verify_identity', { date_of_birth: '1987-08-18' })).say, /Do not try again/); // capped at 2 tries
  const b = await tool('book_appointment', { appointment_kind: 'follow_up', patient_name: 'Caleb Romero', preferred_times: ['Tuesday morning'] });
  assert.equal(b.status, 'requested');
  await signed(route, '/retell/events', ended(call, { disconnection_reason: 'agent_hangup', transcript: 'Agent: Hi… User: Yes, Tuesday morning works.' }));
  const t = await deps.campaigns.getTarget(campaign.id, target.id);
  assert.equal(t.status, 'requested');
  const row = await deps.phi.getCall('call_out_1');
  assert.equal(row.follow_up_status, 'open');
  assert.equal(row.from_number, '+16125550174'); // the patient, not the office line
  const detail = await deps.phi.callDetail('call_out_1');
  assert.equal(detail.requests[0].callback_number, '+16125550174');
});

test('no birthdate in the export: last name check; "stop calling" opts the number out everywhere', async () => {
  const ctx = app({ env: { OUTREACH_TEST_NUMBERS: '+19525550164' } }); await ctx.ready;
  const c = await newCampaign(ctx.route, { files: [{ name: 'opendental_recall.csv', text: OD_RECALL }] });
  await apiCall(ctx.route, 'POST', `/api/campaigns/${c.id}/status`, { status: 'running' });
  await runOutreach({ deps: ctx.deps, now: new Date(TUE_NOON_ET) });
  const body = ctx.placed[0];
  const call = { call_id: 'call_out_1', direction: 'outbound', from_number: body.from_number, to_number: body.to_number, metadata: body.metadata };
  const tool = (name, args) => signed(ctx.route, `/retell/tools/${name}`, { name, args, call }).then((r) => r.json);
  assert.equal((await tool('verify_identity', { date_of_birth: '1976-01-01' })).try_last_name, true);
  assert.equal((await tool('verify_identity', { last_name: 'haddad' })).verified, true);
  await tool('record_opt_out', { reason: 'verbal' });
  assert.equal(await ctx.deps.phi.isOptedOut(OFFICE, '+19525550164', 'sms'), true);
  await signed(ctx.route, '/retell/events', ended(call, { disconnection_reason: 'agent_hangup', transcript: 'User: please stop calling me' }));
  const t = await ctx.deps.campaigns.getTarget(c.id, body.metadata.target_id);
  assert.equal(t.status, 'opted_out');
  assert.equal((await ctx.deps.phi.getCall('call_out_1')).follow_up_status, 'none');
});

test('lambda routes the EventBridge outreach job to the dialer', async () => {
  globalThis.__svaraaOverrides = {};
  const { handler } = require('../src/lambda');
  const prev = process.env.PHI_BACKEND;
  process.env.DENTAL_MOCKS = '1';
  const out = await handler({ job: 'outreach' });
  assert.equal(out.skipped, 'disabled');
  delete process.env.DENTAL_MOCKS; if (prev !== undefined) process.env.PHI_BACKEND = prev;
  delete globalThis.__svaraaOverrides;
});

test('AI calls are off per office by default: no voice campaigns, SMS campaigns queue but are never dialed, owners cannot flip the switch', async () => {
  const { route, deps, placed } = app({ voiceOff: true });
  const v = await apiCall(route, 'POST', '/api/campaigns', { office_id: OFFICE, attest: true, channel: 'voice', files: [{ name: 'r.csv', text: OD_RECALL }] });
  assert.equal(v.status, 403);
  assert.equal(v.json.error, 'voice_disabled');
  const c = await newCampaign(route, { channel: 'sms' });
  assert.equal(c.channel, 'sms');
  await apiCall(route, 'POST', `/api/campaigns/${c.id}/status`, { status: 'running' });
  const r = await runOutreach({ deps, now: new Date(TUE_NOON_ET) });
  assert.equal(r.dialed, 0);
  assert.equal(placed.length, 0);
  const list = await apiCall(route, 'GET', '/api/outreach');
  assert.deepEqual(list.json.channels[OFFICE], { voice: false, sms: false, sms_sender_ready: false });
  // An owner (not a Svaraa admin) saving settings with voice on doesn't change the switch.
  const cur = (await apiCall(route, 'GET', `/api/offices/${OFFICE}/settings`)).json;
  const saved = await route({ method: 'PUT', path: `/api/offices/${OFFICE}/settings`, headers: { authorization: 'Bearer dev' },
    rawBody: JSON.stringify({ dental: { ...cur.dental, outreach: { ...cur.dental.outreach, channels: { voice: true } } } }) });
  assert.equal(saved.status, 200, saved.body);
  assert.equal(JSON.parse(saved.body).dental.outreach.channels.voice, false);
});
