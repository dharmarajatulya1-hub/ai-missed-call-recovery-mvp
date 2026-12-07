/**
 * Stedi sandbox check for a TEST office: sends Stedi's five published dental mock members
 * (fictional people) and stores each answer as a verification sheet dated today, so the
 * Insurance verification tab shows real Stedi output without NexHealth or real patients.
 *
 * Only ever runs with a Stedi TEST key (STEDI_KEY_MODE=test) or the offline MockStedi, and only for
 * offices with ai_config.test_office = true. The dashboard route enforces both (src/dashboard/api.js).
 *
 * Mock members: https://www.stedi.com/docs/api-reference/healthcare/mock-requests-eligibility-checks
 */
const { localDate, zonedTimeToUtc } = require('../lib/time');
const { parse271 } = require('./x12-271');
const { buildSheet } = require('./sheet');
const { evaluate } = require('./rules');

const SANDBOX_NPI = '1999999984'; // Stedi's test NPI (passes the check digit)
const MOCKS = [
  { key: 'ameritas', label: 'Ameritas', payerId: 'AMTAS00425', subscriber: { firstName: 'Falcon', lastName: 'Dent', memberId: '007007007', dateOfBirth: '1985-06-07' } },
  { key: 'anthem', label: 'Anthem BCBS CA', payerId: '84103', subscriber: { firstName: 'Aardvark', lastName: 'Dent', memberId: 'AFK987654321', dateOfBirth: '1970-12-12' } },
  { key: 'cigna', label: 'Cigna', payerId: '62308', subscriber: { firstName: 'Jaguar', lastName: 'Dent', memberId: 'U3141592653', dateOfBirth: '1996-05-05' } },
  { key: 'metlife', label: 'MetLife', payerId: '10134', subscriber: { firstName: 'Elephant', lastName: 'Dent', memberId: '88877788', dateOfBirth: '1984-02-29' } },
  { key: 'uhc', label: 'UnitedHealthcare', payerId: '52133', subscriber: { firstName: 'Beaver', lastName: 'Dent', memberId: '404404404', dateOfBirth: '1969-06-28' } }
];

/** Runs the five checks in parallel (a Function URL request has ~20 s). Returns a PHI-free summary. */
async function runSandbox({ office, stedi, verifications, now = new Date() }) {
  const tz = office.timezone || 'America/New_York';
  const today = localDate(now, tz);
  const checkedAt = now.toISOString();
  const out = { office_id: office.id, sandbox: true, checked: 0, green: 0, yellow: 0, red: 0, failed: 0 };
  const results = await Promise.all(MOCKS.map(async (m, i) => {
    const visit = {
      appointment_id: `sandbox-${m.key}`, office_id: office.id, visit_date: today,
      start_time: zonedTimeToUtc(today, `${String(9 + i).padStart(2, '0')}:00`, tz).toISOString(),
      appointment_type: 'Sandbox check (Stedi test member)', note: null,
      patient: { id: null, name: `${m.subscriber.firstName} ${m.subscriber.lastName}`, dob: m.subscriber.dateOfBirth, is_new: false }
    };
    const coverage = { payer_id: m.payerId, payer_name: m.label, member_id: m.subscriber.memberId, relationship: 'self' };
    try {
      const res = await stedi.check({ payerId: m.payerId, provider: { npi: SANDBOX_NPI, organizationName: office.name || 'Sandbox office' },
        subscriber: m.subscriber, services: ['35'], serviceDate: today });
      const sheet = buildSheet({ parsed: parse271(res.x12), visit, coverage, checkedAt, checkId: res.id });
      return { ...sheet, ...evaluate(sheet), check_source: 'stedi_sandbox', sandbox: true };
    } catch (e) {
      const error = e.code || e.name || 'error';
      // PHI-free: mock payer label, error code and HTTP status only.
      console.warn(JSON.stringify({ msg: 'sandbox check failed', office_id: office.id, payer: m.label, error_code: error, status: e.status || null }));
      return { failed: true, error, label: m.label };
    }
  }));
  for (const s of results) {
    if (s.failed) { out.failed++; continue; }
    await verifications.put(s);
    out.checked++;
    out[s.status] = (out[s.status] || 0) + 1;
  }
  out.errors = results.filter((r) => r.failed).map((r) => `${r.label}: ${r.error}`);
  return out;
}

// ---------- "Check a patient": one manual check typed into the dashboard (test office, TEST key) ----------

// Payers the form offers: Stedi's dental mock payers. Anything else is refused before Stedi sees it.
const PAYERS = MOCKS.map((m) => ({ id: m.payerId, label: m.label }));
// Optional procedure: a CDT code (D0000-D9999) or a category, sent as the matching X12 service type.
const CATEGORY_STC = {
  preventive: ['41', 'Preventive (cleaning, exam)'], diagnostic: ['23', 'Diagnostic (x-rays)'], basic: ['25', 'Basic (fillings)'],
  endo: ['26', 'Root canal'], perio: ['24', 'Periodontics (SRP)'], oral_surgery: ['40', 'Oral surgery (extraction)'],
  major: ['36', 'Major (crown, bridge)'], ortho: ['38', 'Orthodontics']
};
// Short names for common codes, so the sheet reads well and the rules spot major work (rules.js MAJOR).
const CDT_NAMES = { D0120: 'periodic exam', D0150: 'comprehensive exam', D0210: 'full-mouth x-rays', D1110: 'adult cleaning', D1120: 'child cleaning',
  D2391: 'filling', D2740: 'crown', D2750: 'crown', D3310: 'root canal', D3330: 'root canal', D4341: 'scaling and root planing', D4342: 'scaling and root planing',
  D6010: 'implant', D7140: 'extraction', D7210: 'surgical extraction', D8080: 'ortho' };
const NAME = /^[A-Za-z][A-Za-z '.-]{0,34}$/;
const MEMBER = /^[A-Za-z0-9-]{2,30}$/;
const CDT = /^D\d{4}$/;

/** Server-side validation of the form. Returns { ok, value } or { ok: false, errors: { field: message } }. */
function validateTry(body) {
  const b = body && typeof body === 'object' ? body : {};
  const str = (x) => (typeof x === 'string' ? x.trim() : '');
  const errors = {};
  const firstName = str(b.first_name), lastName = str(b.last_name), memberId = str(b.member_id).toUpperCase(), dob = str(b.dob), payerId = str(b.payer_id);
  const proc = str(b.procedure);
  if (!NAME.test(firstName)) errors.first_name = 'Letters only, up to 35';
  if (!NAME.test(lastName)) errors.last_name = 'Letters only, up to 35';
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dob);
  const date = d && new Date(Date.UTC(+d[1], +d[2] - 1, +d[3]));
  if (!date || date.getUTCMonth() !== +d[2] - 1 || date.getUTCDate() !== +d[3] || +d[1] < 1900 || date > new Date()) errors.dob = 'A real date of birth (YYYY-MM-DD)';
  if (!MEMBER.test(memberId)) errors.member_id = '2 to 30 letters or digits';
  const payer = PAYERS.find((p) => p.id === payerId);
  if (!payer) errors.payer_id = 'Pick one of the listed insurers';
  let procedure = null;
  if (proc) {
    const code = proc.toUpperCase();
    if (CDT.test(code)) procedure = { cdt: code, label: CDT_NAMES[code] ? `${code} ${CDT_NAMES[code]}` : code };
    else if (CATEGORY_STC[proc]) procedure = { stc: CATEGORY_STC[proc][0], label: CATEGORY_STC[proc][1] };
    else errors.procedure = 'A CDT code like D2740, or a category';
  }
  if (Object.keys(errors).length) return { ok: false, errors };
  return { ok: true, value: { payer, subscriber: { firstName, lastName, memberId, dateOfBirth: dob }, procedure } };
}

/**
 * Runs one check and stores the sheet under the test office, dated today, so it lists with the others.
 * Returns { sheet_id, status, errors: [AAA codes], reasons }; a Stedi HTTP error throws (StediError).
 */
async function runOne({ office, stedi, verifications, input, now = new Date() }) {
  const tz = office.timezone || 'America/New_York';
  const today = localDate(now, tz);
  const checkedAt = now.toISOString();
  const { payer, subscriber, procedure } = input;
  const key = `try-${now.getTime().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const visit = {
    appointment_id: key, office_id: office.id, visit_date: today, start_time: checkedAt,
    appointment_type: procedure ? `Manual check · ${procedure.label}` : 'Manual check', note: null,
    patient: { id: null, name: `${subscriber.firstName} ${subscriber.lastName}`, dob: subscriber.dateOfBirth, is_new: false }
  };
  const coverage = { payer_id: payer.id, payer_name: payer.label, member_id: subscriber.memberId, relationship: 'self' };
  const res = await stedi.check({ payerId: payer.id, provider: { npi: SANDBOX_NPI, organizationName: office.name || 'Sandbox office' },
    subscriber, services: [procedure?.stc || '35'], procedureCodes: procedure?.cdt ? [procedure.cdt] : [], serviceDate: today });
  const sheet = buildSheet({ parsed: parse271(res.x12), visit, coverage, checkedAt, checkId: res.id });
  const full = { ...sheet, ...evaluate(sheet), check_source: 'stedi_sandbox_manual', sandbox: true };
  await verifications.put(full);
  return { sheet_id: full.id, status: full.status, errors: (full.errors || []).map((e) => String(e.code)), reasons: full.reasons || [] };
}

module.exports = { runSandbox, runOne, validateTry, MOCKS, PAYERS, CATEGORY_STC, SANDBOX_NPI };
