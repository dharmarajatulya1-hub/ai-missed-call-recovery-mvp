const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { makeApp, OFFICE, ES_OFFICE } = require('./helpers');
const { parse271 } = require('../src/eligibility/x12-271');
const { buildSheet } = require('../src/eligibility/sheet');
const { evaluate } = require('../src/eligibility/rules');
const { runVerification, normalizeCoverage } = require('../src/eligibility/job');
const { StediClient, buildRequest } = require('../src/eligibility/stedi');

const fx = (f) => fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'stedi', f), 'utf8');
const VISIT = { appointment_id: 1, office_id: OFFICE, visit_date: '2027-01-13', start_time: '2027-01-13T13:00:00Z', appointment_type: 'Hygiene recall', patient: { id: 1, name: 'Test' } };
const sheetFor = (f, visit = VISIT) => {
  const s = buildSheet({ parsed: parse271(fx(f)), visit, coverage: { payer_id: 'X' }, checkedAt: '2027-01-12T09:00:00Z', checkId: 'ec_1' });
  return { ...s, ...evaluate(s) };
};

const STAFF = [
  { id: '22222222-2222-4222-8222-222222222222', cognito_sub: 'owner', email: 'o@x.test', office_id: OFFICE, role: 'owner' },
  { id: '33333333-3333-4333-8333-333333333333', cognito_sub: 'desk-es', email: 'es@x.test', office_id: ES_OFFICE, role: 'front_desk' }
];
const verifyToken = async (t) => (['owner', 'desk-es'].includes(t) ? { sub: t } : null);
const req = (route, method, p, token, body) => route({ method, path: p, headers: { Authorization: `Bearer ${token}` }, rawBody: body ? JSON.stringify(body) : '' })
  .then((r) => ({ ...r, json: JSON.parse(r.body) }));

test('271 parser: delimiters from ISA, subscriber, dependent, EB rows with HSD, dates and messages', () => {
  const p = parse271(fx('full-ppo.x12'));
  assert.deepEqual(p.errors, []);
  assert.equal(p.payer.name, 'EXAMPLE DENTAL PPO');
  assert.equal(p.subscriber.memberId, 'SVTEST0001');
  assert.equal(p.subscriber.dateOfBirth, '1988-04-12');
  assert.equal(p.subscriber.groupNumber, '55501');
  const prophy = p.benefits.find((b) => b.procedure === 'D1110');
  assert.deepEqual(prophy.delivery[0], { qualifier: 'VS', quantity: 2, unit: null, unitCount: null, period: '23', periods: null });
  assert.equal(prophy.dates['304'], '2026-06-03');
  const dep = parse271(fx('dependent-cob.x12'));
  assert.equal(dep.dependent.firstName, 'AVERY');
  assert.equal(dep.subscriber.firstName, 'TAYLOR');
  assert.deepEqual(parse271(fx('error.x12')).errors, [{ code: '72', followUp: 'C', loop: 'subscriber' }]);
});

test('sheet: plan-pays percentages, maximums, frequencies, history, clauses; full PPO is green', () => {
  const s = sheetFor('full-ppo.x12');
  assert.equal(s.plan.status.value, 'active');
  assert.equal(s.coverage.preventive.value, 100);
  assert.equal(s.coverage.basic.value, 80);
  assert.equal(s.coverage.major.value, 50);
  assert.equal(s.money.annual_max.value, 1500);
  assert.equal(s.money.annual_max_remaining.value, 1120);
  assert.equal(s.money.deductible.value, 50);
  assert.equal(s.money.deductible_remaining.value, 0);
  assert.equal(s.money.ortho_lifetime_max.value, 1500);
  assert.deepEqual(s.frequencies.map((f) => `${f.code}: ${f.rule}`), [
    'D1110: 2 per calendar year', 'D0274: 1 per 12 months', 'D0210: 1 per 5 years', 'D1206: up to age 14', 'D2740: 1 per 5 years']);
  assert.deepEqual(s.history.map((h) => [h.code, h.last_date]), [['D1110', '2026-06-03'], ['D0210', '2023-02-10']]);
  assert.match(s.limits.missing_tooth_clause.value, /MISSING TOOTH/);
  assert.match(s.limits.downgrades.value[0], /AMALGAM/);
  assert.equal(s.coverage.basic.source, '271');
  assert.equal(s.status, 'green');
});

test('Stedi sandbox 271s (real mock-member responses): coverage per category, frequencies, history, limits', () => {
  // Cigna splits categories into several rows with different percentages; the row naming the anchor code wins.
  const cigna = sheetFor('sandbox-cigna.x12');
  assert.equal(cigna.coverage.major.value, 60); // crowns D2740 at .4, not the D2920/D2980 recement row at .1
  assert.deepEqual(cigna.coverage.major.range, [60, 90]);
  assert.equal(cigna.coverage.perio.value, 90); // SRP D4341, not the D4346 row
  assert.equal(cigna.coverage.basic.value, 90);
  assert.equal(cigna.coverage.ortho.value, 50);
  assert.equal(cigna.money.annual_max.value, 2000);
  assert.equal(cigna.money.family_deductible.value, 150);
  assert.equal(cigna.money.ortho_lifetime_max.value, 1500);
  // STC 4 (diagnostic x-ray) rows and HSD unit + count (HSD***MO*36) are read; code-list MSGs label the row.
  assert.ok(cigna.frequencies.some((f) => f.code === 'D0210 D0330' && f.rule === '1 per 36 months'));
  assert.ok(cigna.frequencies.some((f) => f.code === 'D7939' && f.rule === '2 per 12 months'));
  assert.ok(!cigna.notes.some((m) => /^D\d{4} D\d{4}/.test(m)), 'CDT code lists are not payer notes');
  assert.equal(cigna.plan.plan_name.value, 'Dental PPO');

  // MetLife puts frequencies (HSD) and last service dates (DTP*472) on procedure EB*A rows.
  const met = sheetFor('sandbox-metlife.x12');
  assert.ok(met.frequencies.some((f) => f.code === 'D1110' && f.rule === '2 per calendar year'));
  assert.ok(met.frequencies.some((f) => f.code === 'D2750' && f.rule === '1 per 60 months'));
  assert.equal(new Set(met.frequencies.map((f) => `${f.code}|${f.rule}`)).size, met.frequencies.length, 'in/out-of-network duplicates collapse');
  assert.deepEqual(met.history.find((h) => h.code === 'D4341'), { code: 'D4341', service: null, last_date: '2024-05-01', source: '271' });
  assert.match(met.limits.missing_tooth_clause.value, /PRIOR EXTRACTIONS/);
  assert.equal(met.money.annual_max_remaining.value, 968.5);
  assert.equal(met.coverage.basic.value, 80);
  assert.equal(met.status, 'green');

  // Ameritas: a 472 date after the check is the next date the procedure is allowed again; "no waiting periods" is not one.
  const am = sheetFor('sandbox-ameritas.x12');
  assert.deepEqual(am.history.find((h) => h.code === 'D0210'), { code: 'D0210', service: null, next_eligible: '2028-12-08', source: '271' });
  assert.equal(am.history.find((h) => h.code === 'D1110').last_date, '2024-06-13');
  assert.equal(am.limits.waiting_periods, null);
  assert.equal(am.money.annual_max.value, 2500); // not the $250 carry-over row
  assert.equal(am.coverage.ortho.value, 0);

  // Anthem: child/student age 26 is an age limit, not a frequency, so the sheet asks staff to check frequencies.
  const an = sheetFor('sandbox-anthem.x12');
  assert.equal(an.frequencies.length, 0);
  assert.ok(an.limits.age_limits.value.some((t) => /up to age 26 \(child age\)/.test(t)));
  assert.equal(an.coverage.basic.value, 80); // BASIC RESTORATIVE row, not MAJOR RESTORATIVE (same STC 25)
  assert.deepEqual(an.coverage.basic.range, [50, 80]);
  assert.equal(an.money.annual_max.value, 1500);
  assert.equal(an.money.annual_max_remaining.value, 1356);
  assert.equal(an.status, 'yellow');

  // UHC preventive-only Medicare plan: excluded categories read as not covered; COB names the other payer.
  const uhc = sheetFor('sandbox-uhc.x12');
  assert.deepEqual(uhc.coverage.major, { value: 0, source: '271', not_covered: true });
  assert.equal(uhc.coverage.preventive.value, 100);
  assert.equal(uhc.cob.other_payer, 'MEDICARE');
  assert.equal(uhc.money.annual_max, null);
  assert.equal(uhc.status, 'yellow');
  assert.ok(uhc.reasons.includes('No annual maximum in the response'));
});

test('rules: thin 271 and crown prep need a call; inactive and bad member ID are red without a call', () => {
  const thin = sheetFor('thin.x12', { ...VISIT, appointment_type: 'Crown prep #30' });
  assert.equal(thin.status, 'yellow');
  assert.ok(thin.needs_call);
  assert.ok(thin.call_for.some((c) => /Annual maximum/.test(c)));
  assert.ok(thin.call_for.some((c) => /History, frequency/.test(c)));
  const inactive = sheetFor('inactive.x12');
  assert.equal(inactive.status, 'red');
  assert.equal(inactive.needs_call, false);
  const bad = sheetFor('error.x12');
  assert.equal(bad.status, 'red');
  assert.ok(bad.reasons.includes('Member ID is invalid'));
  const cob = sheetFor('dependent-cob.x12');
  assert.equal(cob.status, 'yellow');
  assert.ok(cob.reasons.includes('Patient may have other insurance'));
  assert.match(cob.limits.waiting_periods.value[0], /WAITING PERIOD/);
  const np = sheetFor('full-ppo.x12', { ...VISIT, appointment_type: 'New patient exam' });
  assert.equal(np.status, 'yellow');
});

test('Stedi request body: STC 35, CDT codes, dependent, Key auth header; errors without x12 throw', async () => {
  const body = buildRequest({ payerId: '00143', provider: { npi: '1999999984', organizationName: 'X' }, subscriber: { memberId: 'M1', firstName: 'A', lastName: 'B', dateOfBirth: '1990-01-01' },
    dependent: { firstName: 'C', lastName: 'B', dateOfBirth: '2015-01-01' }, procedureCodes: ['D2740'], serviceDate: '2027-01-13' });
  assert.equal(body.payerId, '00143');
  assert.deepEqual(body.encounter.services, [{ system: 'STC', value: '35' }, { system: 'CDT', value: 'D2740' }]);
  assert.deepEqual(body.dependent.name, { person: { firstName: 'C', lastName: 'B' } });
  // Stedi 400s on a bare string here ("must be of type object"): the service date goes in as a range.
  assert.deepEqual(body.encounter.dates, { service: { start: '2027-01-13' } });
  assert.equal(buildRequest({ payerId: '1', provider: { npi: '1' }, subscriber: { memberId: 'M' } }).encounter.dates, undefined);
  let seen;
  const client = new StediClient({ apiKey: 'test_key', fetchImpl: async (url, init) => { seen = { url: String(url), init }; return { ok: true, status: 200, json: async () => ({ id: 'ec_9', x12: fx('thin.x12') }) }; } });
  const res = await client.check({ payerId: '62308', provider: { npi: '1999999984' }, subscriber: { memberId: 'M' } });
  assert.equal(seen.url, 'https://healthcare.us.stedi.com/2026-06-01/eligibility-check');
  assert.equal(seen.init.headers.Authorization, 'Key test_key');
  assert.equal(res.id, 'ec_9');
  const bad = new StediClient({ apiKey: 'k', fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({ code: 'unauthorized' }) }) });
  await assert.rejects(bad.check({ payerId: '1', provider: { npi: '1' }, subscriber: { memberId: 'M' } }), /unauthorized/);
  // No Stedi code: status plus the failing field path, never the message text (it may quote values).
  const v400 = new StediClient({ apiKey: 'k', fetchImpl: async () => ({ ok: false, status: 400, json: async () => ({ message: "1 validation error detected. Value at '/encounter/dates/service' failed to satisfy constraint: Member must be of type object", errors: [{}] }) }) });
  await assert.rejects(v400.check({ payerId: '1', provider: { npi: '1' }, subscriber: { memberId: 'M' } }), (e) => e.code === 'http_400:/encounter/dates/service' && e.status === 400);
  const empty = new StediClient({ apiKey: 'k', fetchImpl: async () => ({ ok: false, status: 503, json: async () => { throw new Error('not json'); } }) });
  await assert.rejects(empty.check({ payerId: '1', provider: { npi: '1' }, subscriber: { memberId: 'M' } }), (e) => e.code === 'http_503');
});

test('NexHealth coverage normalization and payer mapping', () => {
  const c = normalizeCoverage({ subscriber_num: 'M1', subscription_relation: 'Child', priority: 1, insurance_plan: { payer_id: 'CDCA1', name: 'Plan', group_num: 'G' } }, { CDCA1: '77777' });
  assert.deepEqual(c, { payer_id: '77777', payer_name: 'Plan', member_id: 'M1', group_number: 'G', relationship: 'child', subscriber: null, priority: 1 });
});

test('nightly job: next 3 days, one check per insured patient, no-insurance stub, re-use within 30 days, re-run skips', async () => {
  const { deps } = makeApp({ now: '2027-01-12T09:00:00Z' });
  const now = new Date('2027-01-12T09:00:00Z');
  const [s1] = await runVerification({ deps, now });
  assert.equal(s1.office_id, OFFICE);
  assert.equal(s1.visits, 6);
  assert.equal(s1.checked, 5, 'self-pay patient is not sent to the clearinghouse');
  assert.deepEqual({ green: s1.green, yellow: s1.yellow, red: s1.red, none: s1.none }, { green: 1, yellow: 2, red: 2, none: 1 });
  assert.equal(deps.stedi.calls.length, 5);
  const dep = deps.stedi.calls.find((c) => c.memberId === 'SVTEST0005');
  assert.equal(dep.payerId, '64246');

  const list = await deps.verifications.list(OFFICE, { from: '2027-01-13', to: '2027-01-20' });
  assert.equal(list.length, 6);
  const crown = list.find((x) => x.appointment_type === 'Crown prep #30');
  assert.equal(crown.status, 'yellow');
  assert.ok(crown.needs_call);
  const np = list.find((x) => x.appointment_type === 'New patient exam');
  assert.equal(np.status, 'red');
  assert.equal(list.find((x) => x.patient.name === 'Quinn Selfpay').status, 'none');

  const [s2] = await runVerification({ deps, now });
  assert.equal(s2.checked, 0);
  assert.equal(s2.skipped, 6, 'sheets checked in the last 7 days are kept');

  // Same patient, new visit next week: re-uses the active sheet instead of paying for another check.
  deps.nex.schedule.push({ id: 7101, patient_id: 901, start_time: '2027-01-15T20:00:00Z', appointment_type: { name: 'Fillings' }, cancelled: false });
  const [s3] = await runVerification({ deps, now });
  assert.equal(s3.reused, 1);
  assert.equal(s3.checked, 0);
  const reused = await deps.verifications.get(OFFICE, '2027-01-15#7101');
  assert.equal(reused.reused_from, '2027-01-13#7001');
});

test('dashboard API: list, detail, review, run; scoped to the user\'s offices and audited', async () => {
  const { route, deps } = makeApp({ now: '2027-01-12T09:00:00Z', staff: STAFF, verifyToken });
  const run = await req(route, 'POST', '/api/verifications/run', 'owner', { office_id: OFFICE });
  assert.equal(run.status, 200);
  assert.equal(run.json.summary[0].checked, 5);
  assert.equal((await req(route, 'POST', '/api/verifications/run', 'desk-es', { office_id: OFFICE })).status, 403);

  const list = await req(route, 'GET', `/api/verifications?office_id=${OFFICE}`, 'owner');
  assert.equal(list.status, 200);
  assert.equal(list.json.enabled, true);
  assert.equal(list.json.from, '2027-01-12');
  assert.equal(list.json.sheets.length, 6);
  assert.ok(!('subscriber' in list.json.sheets[0]), 'list carries no member IDs');
  assert.equal((await req(route, 'GET', `/api/verifications?office_id=${OFFICE}`, 'desk-es')).status, 403);

  const id = encodeURIComponent(list.json.sheets[0].id);
  const one = await req(route, 'GET', `/api/verifications/${OFFICE}/${id}`, 'owner');
  assert.equal(one.status, 200);
  assert.equal(one.json.sheet.subscriber.member_id.value, 'SVTEST0001');
  assert.equal((await req(route, 'GET', `/api/verifications/${OFFICE}/${id}`, 'desk-es')).status, 404);
  assert.equal((await req(route, 'GET', `/api/verifications/${OFFICE}/not-a-sheet`, 'owner')).status, 404);

  const rv = await req(route, 'POST', `/api/verifications/${OFFICE}/${id}/review`, 'owner', { status: 'verified', note: 'Checked portal' });
  assert.equal(rv.status, 200);
  assert.equal(rv.json.review.by, 'o@x.test');
  assert.equal((await req(route, 'POST', `/api/verifications/${OFFICE}/${id}/review`, 'owner', { status: 'nope' })).status, 400);
  const after = await req(route, 'GET', `/api/verifications?office_id=${OFFICE}`, 'owner');
  assert.equal(after.json.sheets[0].review_status, 'verified');

  // A re-check keeps the staff review.
  await runVerification({ deps, now: new Date('2027-01-12T09:00:00Z'), force: true });
  assert.equal((await deps.verifications.get(OFFICE, list.json.sheets[0].id)).review.status, 'verified');

  if (!deps.phi._dump) return; // DENTAL_PHI=dynamo-memory run: the access log lives in the table (covered by dashboard tests)
  const actions = deps.phi._dump().access.map((a) => a.action);
  for (const a of ['run_verification', 'list_verifications', 'view_verification', 'verification_verified']) assert.ok(actions.includes(a), a);
});

test('Lambda: {"job":"verify"} event runs the nightly job and returns counts only', async () => {
  const { MockNexHealth } = require('../src/nexhealth/mock');
  const { MockStedi } = require('../src/eligibility/stedi');
  const { createMemoryKv } = require('../src/store/kv');
  const { DYNAMO_SCHEMA } = require('../src/store/dynamo-phi-store');
  const { createMemoryOfficeStore } = require('../src/store/office-store');
  const seed = require('../fixtures/verification-seed.json');
  const kv = createMemoryKv(DYNAMO_SCHEMA('svaraa-dental'));
  globalThis.__svaraaOverrides = {
    kv, officeStore: createMemoryOfficeStore(require('../fixtures/offices.json')), stedi: new MockStedi(),
    nex: new MockNexHealth({ seed: { ...seed, timezone: 'America/New_York', now: '2027-01-12T09:00:00Z' } })
  };
  Object.assign(process.env, { PHI_BACKEND: 'dynamodb', RETELL_API_KEY: 'k', NODE_ENV: 'production', DENTAL_SILENT: '1' });
  delete require.cache[require.resolve('../src/lambda')];
  const { handler } = require('../src/lambda');
  const summary = await handler({ job: 'verify', time: '2027-01-12T09:00:00Z' });
  assert.equal(summary[0].checked, 5);
  assert.ok(!JSON.stringify(summary).includes('SVTEST'), 'summary has no member IDs');
  const stored = (await kv.query('svaraa-dental-items', { pk: ['pk', `VERIF#${OFFICE}`] })).items;
  assert.equal(stored.length, 6, 'sheets land in the items table');
  delete globalThis.__svaraaOverrides;
});

test('sandbox check: admin + test office + test key only; stores the 5 Stedi mock members as sheets; audited', async () => {
  const { createMemoryOfficeStore } = require('../src/store/office-store');
  const { MOCKS } = require('../src/eligibility/sandbox');
  // ES_OFFICE plays the test office (ai_config.test_office), OFFICE is a real one.
  const offices = require('../fixtures/offices.json').map((o) => (o.id === ES_OFFICE ? { ...o, ai_config: { test_office: true } } : o));
  const staff = [
    { id: '44444444-4444-4444-8444-444444444444', cognito_sub: 'admin', email: 'a@svaraa.test', office_id: ES_OFFICE, role: 'owner' },
    { id: '55555555-5555-4555-8555-555555555555', cognito_sub: 'admin', email: 'a@svaraa.test', office_id: OFFICE, role: 'owner' },
    { id: '66666666-6666-4666-8666-666666666666', cognito_sub: 'owner-es', email: 'oe@x.test', office_id: ES_OFFICE, role: 'owner' }
  ];
  const verify = async (t) => (['admin', 'owner-es'].includes(t) ? { sub: t } : null);
  const mk = (extra = {}) => makeApp({ now: '2027-01-12T15:00:00Z', staff, verifyToken: verify, officeStore: createMemoryOfficeStore(offices), env: { SVARAA_ADMIN_SUBS: 'admin' }, ...extra });
  const { route, deps } = mk();
  const sb = (token, office) => req(route, 'POST', '/api/verifications/sandbox', token, { office_id: office });

  const me = await req(route, 'GET', '/api/me', 'admin');
  assert.equal(me.json.offices.find((o) => o.id === ES_OFFICE).verify_sandbox, true);
  assert.equal(me.json.offices.find((o) => o.id === OFFICE).verify_sandbox, false, 'real office: no sandbox');
  assert.equal((await req(route, 'GET', '/api/me', 'owner-es')).json.offices[0].verify_sandbox, false, 'owners (non-admin) do not get it');

  assert.equal((await sb('owner-es', ES_OFFICE)).status, 403, 'non-admin refused');
  assert.equal((await sb('admin', OFFICE)).json.error, 'not_a_test_office');

  const run = await sb('admin', ES_OFFICE);
  assert.equal(run.status, 200);
  assert.equal(run.json.summary.checked, 5);
  assert.equal(run.json.summary.failed, 0);
  assert.deepEqual(deps.stedi.calls.map((c) => c.memberId), MOCKS.map((m) => m.subscriber.memberId), 'only the mock members are sent');
  assert.ok(!JSON.stringify(run.json).includes('007007007'), 'summary has no member IDs');

  const list = await req(route, 'GET', `/api/verifications?office_id=${ES_OFFICE}`, 'admin');
  assert.equal(list.json.sheets.length, 5);
  assert.deepEqual(list.json.sheets.map((s) => s.payer_name), MOCKS.map((m) => m.label), 'one sheet per payer, in order');
  assert.ok(list.json.sheets.every((s) => s.visit_date === '2027-01-12' && s.id.includes('#sandbox-')));
  const cigna = await req(route, 'GET', `/api/verifications/${ES_OFFICE}/${encodeURIComponent('2027-01-12#sandbox-cigna')}`, 'admin');
  assert.equal(cigna.json.sheet.plan.status.value, 'active');
  assert.equal(cigna.json.sheet.sandbox, true);
  assert.equal((await sb('admin', ES_OFFICE)).json.summary.checked, 5, 're-run replaces, does not duplicate');
  assert.equal((await req(route, 'GET', `/api/verifications?office_id=${ES_OFFICE}`, 'admin')).json.sheets.length, 5);

  // A Stedi key that is not marked as a test key never runs the mock members.
  const prod = mk({ stediMode: 'production' });
  assert.equal((await req(prod.route, 'POST', '/api/verifications/sandbox', 'admin', { office_id: ES_OFFICE })).json.error, 'stedi_key_not_test');
  assert.equal((await req(prod.route, 'GET', '/api/me', 'admin')).json.offices.find((o) => o.id === ES_OFFICE).verify_sandbox, false);

  if (!deps.phi._dump) return;
  assert.ok(deps.phi._dump().access.some((a) => a.action === 'run_verification_sandbox' && a.target_id === ES_OFFICE));
});

test('check a patient: admin or test-office owner, test office + test key only; validated; stores one sheet; AAA shows as an error', async () => {
  const { createMemoryOfficeStore } = require('../src/store/office-store');
  const { validateTry } = require('../src/eligibility/sandbox');
  const offices = require('../fixtures/offices.json').map((o) => (o.id === ES_OFFICE ? { ...o, ai_config: { test_office: true } } : o));
  const staff = [
    { id: '44444444-4444-4444-8444-444444444444', cognito_sub: 'admin', email: 'a@svaraa.test', office_id: ES_OFFICE, role: 'front_desk' },
    { id: '55555555-5555-4555-8555-555555555555', cognito_sub: 'admin', email: 'a@svaraa.test', office_id: OFFICE, role: 'owner' },
    { id: '66666666-6666-4666-8666-666666666666', cognito_sub: 'owner-es', email: 'oe@x.test', office_id: ES_OFFICE, role: 'owner' },
    { id: '77777777-7777-4777-8777-777777777777', cognito_sub: 'desk-es', email: 'de@x.test', office_id: ES_OFFICE, role: 'front_desk' }
  ];
  const verify = async (t) => (['admin', 'owner-es', 'desk-es'].includes(t) ? { sub: t } : null);
  const mk = (extra = {}) => makeApp({ now: '2027-01-12T15:00:00Z', staff, verifyToken: verify, officeStore: createMemoryOfficeStore(offices), env: { SVARAA_ADMIN_SUBS: 'admin' }, ...extra });
  const { route, deps } = mk();
  const FALCON = { first_name: 'Falcon', last_name: 'Dent', dob: '1985-06-07', payer_id: 'AMTAS00425', member_id: '007007007' };
  const go = (token, body) => req(route, 'POST', '/api/verifications/try', token, { office_id: ES_OFFICE, ...body });

  const me = await req(route, 'GET', '/api/me', 'owner-es');
  assert.equal(me.json.offices[0].verify_try, true, 'test-office owner gets the form');
  assert.ok(me.json.try_options.payers.some((p) => p.id === '62308'));
  assert.equal((await req(route, 'GET', '/api/me', 'desk-es')).json.offices[0].verify_try, false, 'front desk does not');
  assert.equal((await req(route, 'GET', '/api/me', 'desk-es')).json.try_options, undefined);
  assert.equal((await req(route, 'GET', '/api/me', 'admin')).json.offices.find((o) => o.id === OFFICE).verify_try, false, 'real office: no form');

  assert.equal((await go('desk-es', FALCON)).status, 403);
  assert.equal((await req(route, 'POST', '/api/verifications/try', 'admin', { ...FALCON, office_id: OFFICE })).json.error, 'not_a_test_office');

  const bad = await go('admin', { ...FALCON, dob: '1985-02-30', payer_id: '99999', member_id: 'x', first_name: '<b>', procedure: 'teeth' });
  assert.equal(bad.status, 400);
  assert.deepEqual(Object.keys(bad.json.errors).sort(), ['dob', 'first_name', 'member_id', 'payer_id', 'procedure']);
  assert.equal(deps.stedi.calls.length, 0, 'invalid input never reaches Stedi');

  const ok = await go('owner-es', { ...FALCON, procedure: 'd2740' });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.json.errors, []);
  assert.match(ok.json.sheet_id, /^2027-01-12#try-[\w-]+$/);
  const sheet = (await req(route, 'GET', `/api/verifications/${ES_OFFICE}/${encodeURIComponent(ok.json.sheet_id)}`, 'owner-es')).json.sheet;
  assert.equal(sheet.plan.status.value, 'active');
  assert.equal(sheet.patient.name, 'Falcon Dent');
  assert.equal(sheet.appointment_type, 'Manual check · D2740 crown');
  assert.equal(sheet.status, 'yellow', 'a crown triggers the history/limits reason');

  const miss = await go('admin', { ...FALCON, member_id: '123456789' });
  assert.equal(miss.status, 200);
  assert.equal(miss.json.status, 'red');
  assert.ok(miss.json.errors.length >= 1);
  assert.ok(miss.json.reasons.length >= 1);
  assert.equal((await req(route, 'GET', `/api/verifications?office_id=${ES_OFFICE}`, 'admin')).json.sheets.length, 2, 'each check is its own sheet');

  // Category procedure maps to an X12 service type; validator trims and upper-cases member IDs.
  const v = validateTry({ ...FALCON, member_id: ' afk987654321 ', procedure: 'preventive' });
  assert.equal(v.value.subscriber.memberId, 'AFK987654321');
  assert.equal(v.value.procedure.stc, '41');

  const prod = mk({ stediMode: 'production' });
  assert.equal((await req(prod.route, 'POST', '/api/verifications/try', 'admin', { office_id: ES_OFFICE, ...FALCON })).json.error, 'stedi_key_not_test');
  assert.equal((await req(prod.route, 'GET', '/api/me', 'owner-es')).json.offices[0].verify_try, false);

  if (!deps.phi._dump) return;
  assert.equal(deps.phi._dump().access.filter((a) => a.action === 'run_verification_try').length, 2);
});

test('app: STEDI_KEY_MODE decides the sandbox gate in production', () => {
  const { createApp } = require('../src/app');
  const base = { PHI_BACKEND: 'dynamodb', RETELL_API_KEY: 'k', NODE_ENV: 'production', DENTAL_SILENT: '1' };
  const mode = (env) => createApp({ ...base, ...env }, { kv: require('../src/store/kv').createMemoryKv(require('../src/store/dynamo-phi-store').DYNAMO_SCHEMA('svaraa-dental')) }).deps.stediMode;
  assert.equal(mode({ STEDI_API_KEY: 'x', STEDI_KEY_MODE: 'test' }), 'test');
  assert.equal(mode({ STEDI_API_KEY: 'x' }), 'production');
  assert.equal(mode({}), null);
});
