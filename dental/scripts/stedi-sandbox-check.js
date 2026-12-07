/**
 * Send Stedi's published dental mock requests to the Stedi sandbox and run each
 * answer through our 271 parser and sheet rules. Proves the API key, the request
 * shape and the parser against real Stedi output. Mock members are fictional.
 *
 *   STEDI_API_KEY=<TEST key> node scripts/stedi-sandbox-check.js          summary per payer
 *   STEDI_API_KEY=<TEST key> node scripts/stedi-sandbox-check.js --raw    also save each raw 271 to /tmp
 *
 * Mock members: https://www.stedi.com/docs/api-reference/healthcare/mock-requests-eligibility-checks
 * A test key refuses anything but these exact members, so no real patient data can be sent.
 */
const fs = require('node:fs');
const { StediClient } = require('../src/eligibility/stedi');
const { parse271 } = require('../src/eligibility/x12-271');
const { buildSheet } = require('../src/eligibility/sheet');
const { evaluate } = require('../src/eligibility/rules');

const NPI = '1999999984'; // Stedi's test NPI (passes the check digit)
const MOCKS = [
  { label: 'Ameritas', payerId: 'AMTAS00425', subscriber: { firstName: 'Falcon', lastName: 'Dent', memberId: '007007007', dateOfBirth: '1985-06-07' } },
  { label: 'Anthem BCBS CA', payerId: '84103', subscriber: { firstName: 'Aardvark', lastName: 'Dent', memberId: 'AFK987654321', dateOfBirth: '1970-12-12' } },
  { label: 'Cigna', payerId: '62308', subscriber: { firstName: 'Jaguar', lastName: 'Dent', memberId: 'U3141592653', dateOfBirth: '1996-05-05' } },
  { label: 'MetLife', payerId: '10134', subscriber: { firstName: 'Elephant', lastName: 'Dent', memberId: '88877788', dateOfBirth: '1984-02-29' } },
  { label: 'UnitedHealthcare', payerId: '52133', subscriber: { firstName: 'Beaver', lastName: 'Dent', memberId: '404404404', dateOfBirth: '1969-06-28' } }
];

async function main() {
  if (!process.env.STEDI_API_KEY) { console.error('Set STEDI_API_KEY to a Stedi TEST key (portal.stedi.com > API Keys > mode: Test).'); process.exit(1); }
  const client = new StediClient({ apiKey: process.env.STEDI_API_KEY, baseUrl: process.env.STEDI_BASE_URL });
  const raw = process.argv.includes('--raw');
  let failures = 0;
  for (const m of MOCKS) {
    try {
      const res = await client.check({ payerId: m.payerId, provider: { npi: NPI, organizationName: 'One' }, subscriber: m.subscriber, services: ['35'] });
      if (raw) fs.writeFileSync(`/tmp/stedi-${m.payerId}.x12`, res.x12);
      const parsed = parse271(res.x12);
      const visit = { appointment_id: 'mock', office_id: 'sandbox', visit_date: new Date().toISOString().slice(0, 10), start_time: new Date().toISOString(), appointment_type: 'Hygiene recall', patient: { id: null, name: `${m.subscriber.firstName} ${m.subscriber.lastName}` } };
      const sheet = buildSheet({ parsed, visit, coverage: { payer_id: m.payerId, payer_name: m.label }, checkedAt: new Date().toISOString(), checkId: res.id });
      const r = evaluate(sheet);
      const pct = Object.entries(sheet.coverage).filter(([, f]) => f).map(([k, f]) => `${k} ${f.value}%`).join(', ') || (sheet.general_coinsurance ? `all ${sheet.general_coinsurance.value}%` : 'none');
      console.log(`\n${m.label} (${m.payerId})  ${r.status.toUpperCase()}  check ${res.id}`);
      console.log(`  coverage: ${sheet.plan.status.value}   benefit rows: ${parsed.benefits.length}   errors: ${parsed.errors.map((e) => e.code).join(',') || 'none'}`);
      console.log(`  annual max: ${sheet.money.annual_max?.value ?? '-'}  remaining: ${sheet.money.annual_max_remaining?.value ?? '-'}  deductible: ${sheet.money.deductible?.value ?? '-'}`);
      console.log(`  plan pays: ${pct}`);
      console.log(`  frequencies: ${sheet.frequencies.length}  history: ${sheet.history.length}  notes: ${sheet.notes.length}`);
      if (r.reasons.length) console.log(`  reasons: ${r.reasons.join(' | ')}`);
    } catch (e) {
      failures++;
      console.log(`\n${m.label} (${m.payerId})  FAILED: ${e.message}`);
    }
  }
  process.exit(failures ? 1 : 0);
}

main();
