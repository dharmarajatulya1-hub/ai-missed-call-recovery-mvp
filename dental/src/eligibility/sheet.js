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
// Typical front-desk anchor procedure per category. When a payer splits a category into several rows with
// different percentages (Cigna: STC 36 at 90% for D2920/D2980 recements but 60% for crowns), the row that names
// the anchor wins; a matching MSG keyword (Anthem: "BASIC RESTORATIVE" vs "MAJOR RESTORATIVE") is the next best.
const ANCHORS = {
  preventive: { codes: ['D1110', 'D1120'] }, diagnostic: { codes: ['D0120', 'D0150'] },
  basic: { codes: ['D2391', 'D2140', 'D2330'], words: /basic|minor/i }, endo: { codes: ['D3330', 'D3310'], words: /nonsurgical/i },
  perio: { codes: ['D4341', 'D4342'], words: /nonsurgical/i }, oral_surgery: { codes: ['D7140', 'D7210'], words: /simple/i },
  major: { codes: ['D2740', 'D2750'], words: /major|crown|prosth/i }, ortho: { codes: ['D8080', 'D8090'] }
};
// 4 diagnostic x-ray, 7 anesthesia, 27 maxillofacial prosthetics and 28 adjunctive come back in real dental 271s (Cigna).
const DENTAL_STC = new Set(['35', '4', '7', '23', '24', '25', '26', '27', '28', '36', '37', '38', '39', '40', '41', '30']);
const CODE_LIST = /^(\s*D\d{4}\s*)+$/; // a MSG that only lists CDT codes (Cigna) says which codes a row covers
const ACTIVE = new Set(['1']);
const INACTIVE = new Set(['6', '7', '8', 'V']);
const PERIOD = { 6: 'hour', 7: 'day', 21: 'year', 22: 'service year', 23: 'calendar year', 24: 'year to date', 25: 'contract', 26: 'episode', 27: 'visit', 29: 'remaining', 32: 'lifetime', 33: 'lifetime remaining', 34: 'month', 35: 'week' };
const STC_NAMES = { 35: 'Dental', 30: 'Plan', 4: 'Diagnostic x-ray', 7: 'Anesthesia', 23: 'Diagnostic', 24: 'Periodontics', 25: 'Restorative', 26: 'Endodontics', 27: 'Maxillofacial prosthetics', 28: 'Adjunctive', 36: 'Crowns', 38: 'Orthodontics', 39: 'Prosthodontics', 40: 'Oral surgery', 41: 'Preventive' };
const UNITS = { DA: 'day', WK: 'week', MO: 'month', YR: 'year' };

const v = (value, source = '271') => (value === null || value === undefined ? null : { value, source });
const isDental = (b) => !b.serviceTypes.length || b.serviceTypes.some((s) => DENTAL_STC.has(s));
const inNet = (b) => b.inNetwork !== false;
const yearly = (b) => ['22', '23', '25', '21'].includes(b.timePeriod) || !b.timePeriod;
const planWide = (b) => !b.serviceTypes.length || b.serviceTypes.some((s) => s === '35' || s === '30');
const codesIn = (b) => b.messages.filter((m) => CODE_LIST.test(m)).flatMap((m) => m.trim().split(/\s+/));
const service = (b) => b.serviceTypes.map((s) => STC_NAMES[s] || s).join(', ');

function pickAmount(rows, { level = 'IND', remaining = false, lifetime = false } = {}) {
  const periods = lifetime ? (remaining ? ['33'] : ['32']) : remaining ? ['29'] : null;
  const ok = rows.filter((b) => b.amount !== null && inNet(b) && (!b.coverageLevel || b.coverageLevel === level) &&
    (periods ? periods.includes(b.timePeriod) : yearly(b) && !['29', '32', '33'].includes(b.timePeriod)));
  // A plan-wide row (STC 35/30) beats a category row: Cigna sends STC 23 rows with $0 next to the real max.
  const best = ok.find(planWide) || ok[0];
  return best ? best.amount : null;
}

/** What the plan pays for one category, from in-network coinsurance rows (EB*A, EB08 = patient share). */
function categoryCoverage(cat, coins, procCoins, notCoveredStc) {
  const pays = (b) => Math.round((1 - b.percent) * 100);
  const a = ANCHORS[cat.key] || { codes: [] };
  const rows = coins.filter((b) => b.serviceTypes.some((s) => cat.stc.includes(s)));
  const hit = procCoins.find((b) => a.codes.includes(b.procedure)) ||
    rows.find((b) => codesIn(b).some((c) => a.codes.includes(c))) ||
    (a.words && rows.find((b) => b.messages.some((m) => a.words.test(m)))) ||
    rows[0];
  if (!hit) return cat.stc.some((s) => notCoveredStc.has(s)) ? { value: 0, source: '271', not_covered: true } : null;
  const out = { value: pays(hit), source: '271' };
  const all = [...new Set(rows.map(pays))].sort((x, y) => x - y);
  if (all.length > 1) out.range = [all[0], all[all.length - 1]]; // differs by procedure within the category
  return out;
}

function frequencyText(b) {
  const parts = [];
  const visits = b.quantityQualifier === 'VS' ? b.quantity : null;
  for (const d of b.delivery) {
    const q = d.quantity !== null ? d.quantity : visits; // Cigna: EB10 VS*1 with HSD***MO*36 (count on the EB)
    if (q === null) continue;
    if (d.unit && UNITS[d.unit] && d.unitCount) { parts.push(`${q} per ${d.unitCount} ${UNITS[d.unit]}${d.unitCount > 1 ? 's' : ''}`); continue; }
    if (d.period === '29') { parts.push(`${q} remaining`); continue; }
    const per = d.period ? PERIOD[d.period] || `period ${d.period}` : null;
    if (!per) { parts.push(`${q}`); continue; }
    if (d.periods && d.periods > 1) parts.push(`${q} per ${d.periods} ${per}s`);
    else parts.push(`${q} per ${per}`);
  }
  if (!parts.length && visits !== null) {
    if (b.timePeriod === '29') parts.push(`${visits} remaining`);
    else parts.push(`${visits} visits${b.timePeriod ? ` per ${PERIOD[b.timePeriod] || b.timePeriod}` : ''}`);
  }
  if (b.quantityQualifier === 'S7' && b.quantity !== null) parts.push(`up to age ${b.quantity}`);
  if (b.quantityQualifier === 'S8' && b.quantity !== null) parts.push(`from age ${b.quantity}`);
  return parts.join(', ');
}
const countsVisits = (b) => b.delivery.some((d) => d.quantity !== null || d.unitCount) || (b.quantityQualifier === 'VS' && b.quantity !== null);
const ageOnly = (b) => (b.quantityQualifier === 'S7' || b.quantityQualifier === 'S8') && b.quantity !== null && !countsVisits(b);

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

  const checkDay = String(checkedAt || '').slice(0, 10);
  // Status: an explicit active/inactive EB row wins; otherwise unknown.
  let status = null;
  for (const b of dental) {
    if (ACTIVE.has(b.code)) { status = 'active'; break; }
    if (INACTIVE.has(b.code)) status = status || 'inactive';
  }
  if (!status && parsed.errors.length) status = 'error';

  const allCoins = dental.filter((b) => b.code === 'A' && b.percent !== null && inNet(b));
  const coins = allCoins.filter((b) => !b.procedure);
  const procCoins = allCoins.filter((b) => b.procedure);
  const notCoveredStc = new Set(dental.filter((b) => b.code === 'I' && !b.procedure).flatMap((b) => b.serviceTypes));
  const coverageByCat = {};
  for (const c of CATEGORIES) coverageByCat[c.key] = categoryCoverage(c, coins, procCoins, notCoveredStc);
  const generalCoins = coins.find((b) => b.serviceTypes.includes('35'));

  const maxRows = dental.filter((b) => b.code === 'F' && !b.serviceTypes.includes('38') && !b.procedure);
  const orthoRows = dental.filter((b) => b.code === 'F' && b.serviceTypes.includes('38'));
  const dedRows = dental.filter((b) => b.code === 'C' && !b.serviceTypes.includes('38'));

  // Frequencies sit on EB*F rows (Ameritas, UHC, Cigna) or on the procedure's EB*A row (MetLife). Rows that only
  // carry an age with no count (Anthem: dependent child/student age 26) are age limits, not frequencies.
  const label = (b) => (b.procedure ? { code: b.procedure, service: null } : codesIn(b).length ? { code: codesIn(b).join(' '), service: null } : { code: null, service: service(b) });
  const seen = new Set();
  const frequencies = dental
    .filter((b) => ['F', 'A', 'B', 'C', '1'].includes(b.code) && (countsVisits(b) || (b.procedure && ageOnly(b))))
    .map((b) => ({ ...label(b), rule: frequencyText(b), source: '271' }))
    .filter((f) => f.rule && !seen.has(`${f.code}|${f.service}|${f.rule}`) && seen.add(`${f.code}|${f.service}|${f.rule}`));
  const ageLimits = [...new Set(dental.filter((b) => !b.procedure && ageOnly(b) && !(b.quantityQualifier === 'S8' && b.quantity === 0))
    .map((b) => (b.messages[0] ? `${frequencyText(b)} (${b.messages[0].toLowerCase()})` : `${service(b)}: ${frequencyText(b)}`)))];
  // 304 = latest visit; 472 = service date on a limitation row. A 472 after the check date can only be the next
  // date the procedure is allowed again (Ameritas: D0210 1 per 60 months -> 2028-12-08).
  const seenHist = new Set();
  const history = dental
    .filter((b) => b.dates['304'] || b.dates['472'])
    .map((b) => {
      const d = b.dates['304'] || b.dates['472'];
      const future = !b.dates['304'] && checkDay && d > checkDay;
      return { ...label(b), ...(future ? { next_eligible: d } : { last_date: d }), source: '271' };
    })
    .filter((h) => { const k = `${h.code}|${h.service}|${h.last_date || h.next_eligible}`; return !seenHist.has(k) && seenHist.add(k); });

  const notes = [...new Set(dental.flatMap((b) => b.messages))].filter((m) => !CODE_LIST.test(m)).slice(0, 40);
  const waiting = notes.filter((m) => /waiting period|wait period/i.test(m) && !/\bno (waiting|wait) period/i.test(m));
  const missingTooth = notes.find((m) => /missing tooth|prior extraction/i.test(m));
  const downgrades = notes.filter((m) => /downgrade|alternate benefit|least expensive|amalgam/i.test(m));
  const cobRow = rows.find((b) => b.code === 'R');
  const otherPayer = cobRow?.related.find((r) => r.name)?.name || null; // UHC mock: EB*R with LS 2120 NM1*PR*MEDICARE
  const notCovered = [...new Set(dental.filter((b) => b.code === 'I').map((b) => b.procedure || service(b)).filter(Boolean))];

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
      plan_name: v(dental.find((b) => ACTIVE.has(b.code) && b.planName)?.planName || dental.find((b) => b.planName)?.planName || null)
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
      prior_auth: dental.some((b) => b.authRequired === true) ? v(true) : null,
      age_limits: ageLimits.length ? v(ageLimits) : null
    },
    cob: cobRow ? { value: true, source: '271', ...(otherPayer ? { other_payer: otherPayer } : {}) } : null,
    notes,
    errors: parsed.errors,
    checked_at: checkedAt,
    check_id: checkId || null
  };
}

module.exports = { buildSheet, CATEGORIES };
