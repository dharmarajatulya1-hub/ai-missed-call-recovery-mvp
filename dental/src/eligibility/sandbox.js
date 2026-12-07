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

module.exports = { runSandbox, MOCKS, SANDBOX_NPI };
