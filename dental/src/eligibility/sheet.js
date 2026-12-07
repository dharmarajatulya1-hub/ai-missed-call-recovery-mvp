/**
 * Verification sheet: one per patient per visit, built from a parsed 271
 * (src/eligibility/x12-271.js) plus the visit and coverage from the PMS.
 *
 * Every value carries where it came from, so staff know what to trust:
 *   '271'    the payer's electronic response
 *   'pms'    the practice management system (via NexHealth)
 *   'staff'  typed in by the front desk (dashboard review)
 *   'call'   an AI payer call (phase 2)
 *
 * Coinsurance in a 271 (EB*A, EB08) is the PATIENT's share as a decimal (0.2 = patient pays 20%).
 * The sheet shows what the PLAN pays (80%), which is how front desks talk about it.
 */

// Dental service type codes (X12 STC) grouped the way a front desk reads a breakdown.
const CATEGORIES = [
  { key: 'preventive', label: 'Preventive', stc: ['41'] },
  { key: 'diagnostic', label: 'Diagnostic', stc: ['23'] },
  { key: 'basic', label: 'Basic (fillings)', stc: ['25'] },
  { key: 'endo', label: 'Endodontics', stc: ['26'] },
  { key: 'perio', label: 'Periodontics', stc: ['24'] },
  { key: 'oral_surgery', label: 'Oral surgery', stc: ['40'] },
  { key: 'major', label: 'Major (crowns, bridges)', stc: ['36', '39'] },
  { key: 'ortho', label: 'Orthodontics', stc: ['38'] }
];
const DENTAL_STC = new Set(['35', '23', '24', '25', '26', '27', '28', '36', '37', '38', '39', '40', '41', '30']);
const ACTIVE = new Set(['1']);
const INACTIVE = new Set(['6', '7', '8', 'V']);
const PERIOD = { 6: 'hour', 7: 'day', 21: 'year', 22: 'service year', 23: 'calendar year', 24: 'year to date', 25: 'contract', 26: 'episode', 27: 'visit', 29: 'remaining', 32: 'lifetime', 33: 'lifetime remaining', 34: 'month', 35: 'week' };
const STC_NAMES = { 35: 'Dental', 23: 'Diagnostic', 24: 'Periodontics', 25: 'Restorative', 26: 'Endodontics', 36: 'Crowns', 38: 'Orthodontics', 39: 'Prosthodontics', 40: 'Oral surgery', 41: 'Preventive' };

const v = (value, source = '271') => (value === null || value === undefined ? null : { value, source });
const isDental = (b) => !b.serviceTypes.length || b.serviceTypes.some((s) => DENTAL_STC.has(s));
const inNet = (b) => b.inNetwork !== false;
const yearly = (b) => ['22', '23', '25', '21'].includes(b.timePeriod) || !b.timePeriod;

function pickAmount(rows, { level = 'IND', remaining = false, lifetime = false } = {}) {
  const periods = lifetime ? (remaining ? ['33'] : ['32']) : remaining ? ['29'] : null;
  const ok = rows.filter((b) => b.amount !== null && inNet(b) && (!b.coverageLevel || b.coverageLevel === level) &&
    (periods ? periods.includes(b.timePeriod) : yearly(b) && !['29', '32', '33'].includes(b.timePeriod)));
  return ok.length ? ok[0].amount : null;
}

function frequencyText(b) {
  const parts = [];
  for (const d of b.delivery) {
    if (d.quantity === null) continue;
    const per = d.period ? PERIOD[d.period] || `period ${d.period}` : null;
    if (!per) { parts.push(`${d.quantity}`); continue; }
    if (d.periods && d.periods > 1) parts.push(`${d.quantity} per ${d.periods} ${per}s`);
    else parts.push(`${d.quantity} per ${per}`);
  }
  if (!parts.length && b.quantity !== null && b.quantityQualifier === 'VS') parts.push(`${b.quantity} visits${b.timePeriod ? ` per ${PERIOD[b.timePeriod] || b.timePeriod}` : ''}`);
  if (b.quantityQualifier === 'S7' && b.quantity !== null) parts.push(`up to age ${b.quantity}`);
  if (b.quantityQualifier === 'S8' && b.quantity !== null) parts.push(`from age ${b.quantity}`);
  return parts.join(', ');
}

/**
 * build({ parsed, visit, coverage, checkedAt, checkId }) -> sheet (without status; see rules.js)
 *   visit:    { appointment_id, office_id, start_time, visit_date, appointment_type, note, patient: { id, name, dob, is_new } }
 *   coverage: { payer_id, payer_name, member_id, group_number, relationship, subscriber: { first_name, last_name, dob } }
 */
function buildSheet({ parsed, visit, coverage, checkedAt, checkId }) {
  const who = parsed.dependent || parsed.subscriber || {};
  const sub = parsed.subscriber || {};
  const rows = parsed.benefits.filter((b) => b.party === 'dependent' || b.party === 'subscriber' || !b.party);
  const dental = rows.filter(isDental);

  // Status: an explicit active/inactive EB row wins; otherwise unknown.
  let status = null;
  for (const b of dental) {
    if (ACTIVE.has(b.code)) { status = 'active'; break; }
    if (INACTIVE.has(b.code)) status = status || 'inactive';
  }
  if (!status && parsed.errors.length) status = 'error';

  const coins = dental.filter((b) => b.code === 'A' && b.percent !== null && inNet(b));
  const coverageByCat = {};
  for (const c of CATEGORIES) {
    const hit = coins.find((b) => b.serviceTypes.some((s) => c.stc.includes(s)));
    coverageByCat[c.key] = hit ? v(Math.round((1 - hit.percent) * 100)) : null;
  }
  const generalCoins = coins.find((b) => b.serviceTypes.includes('35') && !b.procedure);

  const maxRows = dental.filter((b) => b.code === 'F' && !b.serviceTypes.includes('38') && !b.procedure);
  const orthoRows = dental.filter((b) => b.code === 'F' && b.serviceTypes.includes('38'));
  const dedRows = dental.filter((b) => b.code === 'C' && !b.serviceTypes.includes('38'));

  const limitRows = dental.filter((b) => b.code === 'F' && (b.delivery.length || b.quantityQualifier === 'VS' || b.quantityQualifier === 'S7' || b.quantityQualifier === 'S8'));
  const frequencies = limitRows
    .map((b) => ({ code: b.procedure || null, service: b.procedure ? null : b.serviceTypes.map((s) => STC_NAMES[s] || s).join(', '), rule: frequencyText(b) }))
    .filter((f) => f.rule)
    .map((f) => ({ ...f, source: '271' }));
  const history = dental
    .filter((b) => b.dates['304'])
    .map((b) => ({ code: b.procedure || null, service: b.procedure ? null : b.serviceTypes.map((s) => STC_NAMES[s] || s).join(', '), last_date: b.dates['304'], source: '271' }));

  const notes = [...new Set(dental.flatMap((b) => b.messages))].slice(0, 40);
  const waiting = notes.filter((m) => /waiting period|wait period/i.test(m));
  const missingTooth = notes.find((m) => /missing tooth/i.test(m));
  const downgrades = notes.filter((m) => /downgrade|alternate benefit|least expensive|amalgam/i.test(m));
  const cob = rows.some((b) => b.code === 'R');
  const notCovered = dental.filter((b) => b.code === 'I').map((b) => b.procedure || b.serviceTypes.map((s) => STC_NAMES[s] || s).join(', ')).filter(Boolean);

  return {
    id: `${visit.visit_date}#${visit.appointment_id}`,
    office_id: visit.office_id,
    appointment_id: String(visit.appointment_id),
    visit_date: visit.visit_date,
    visit_start: visit.start_time,
    appointment_type: visit.appointment_type || null,
    patient: { nexhealth_id: visit.patient?.id != null ? String(visit.patient.id) : null, name: visit.patient?.name || null, dob: visit.patient?.dob || null, is_new: !!visit.patient?.is_new },
    payer: { id: coverage.payer_id, name: coverage.payer_name || parsed.payer.name || null }, // the PMS name reads better than the 271's capitals
    subscriber: {
      member_id: v(sub.memberId || coverage.member_id, sub.memberId ? '271' : 'pms'),
      name: v([sub.firstName, sub.lastName].filter(Boolean).join(' ') || null),
      relationship: coverage.relationship || (parsed.dependent ? 'dependent' : 'self')
    },
    plan: {
      status: v(status || 'unknown'),
      group_number: v(sub.groupNumber || who.groupNumber || coverage.group_number || null, sub.groupNumber || who.groupNumber ? '271' : 'pms'),
      group_name: v(sub.groupName || null),
      begin: v(who.planBegin || sub.planBegin || null),
      end: v(who.planEnd || sub.planEnd || null),
      plan_name: v(dental.find((b) => b.planName)?.planName || null)
    },
    money: {
      annual_max: v(pickAmount(maxRows)),
      annual_max_remaining: v(pickAmount(maxRows, { remaining: true })),
      deductible: v(pickAmount(dedRows)),
      deductible_remaining: v(pickAmount(dedRows, { remaining: true })),
      family_deductible: v(pickAmount(dedRows, { level: 'FAM' })),
      ortho_lifetime_max: v(pickAmount(orthoRows, { lifetime: true })),
      ortho_lifetime_remaining: v(pickAmount(orthoRows, { lifetime: true, remaining: true }))
    },
    coverage: coverageByCat,
    general_coinsurance: generalCoins ? v(Math.round((1 - generalCoins.percent) * 100)) : null,
    frequencies,
    history,
    limits: {
      waiting_periods: waiting.length ? v(waiting) : null,
      missing_tooth_clause: missingTooth ? v(missingTooth) : null,
      downgrades: downgrades.length ? v(downgrades) : null,
      not_covered: notCovered.length ? v(notCovered) : null,
      prior_auth: dental.some((b) => b.authRequired === true) ? v(true) : null
    },
    cob: cob ? v(true) : null,
    notes,
    errors: parsed.errors,
    checked_at: checkedAt,
    check_id: checkId || null
  };
}

module.exports = { buildSheet, CATEGORIES };
