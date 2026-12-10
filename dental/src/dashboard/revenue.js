/**
 * Revenue view for the dashboard: what the AI's calls turned into, with an estimated
 * dollar value. PHI-free: works on the call list columns (outcome, follow-up status,
 * reason label, intent, start time), never names or numbers.
 *
 *   won       the AI booked it in the schedule (outcome "booked"), or the team marked the
 *             call "Booked" after following up on a request
 *   pipeline  requests still waiting for the team (could still become visits)
 *   kept      appointments the AI moved instead of losing them (not counted as new value)
 *
 * Dollar values are estimates per visit type. Each office can set its own in Settings
 * (ai_config.dental.visit_values); otherwise DEFAULT_VISIT_VALUES. Shown as estimates.
 */
const { isOpen } = require('../lib/time');

const DEFAULT_VISIT_VALUES = { new_patient_exam: 300, hygiene_recall: 200, emergency_exam: 250, consult: 150, follow_up: 150 };
const KINDS = Object.keys(DEFAULT_VISIT_VALUES);
// The call's reason label is written by book_appointment as "<New|Existing> patient: <label>".
const LABEL_TO_KIND = { 'new patient exam': 'new_patient_exam', 'cleaning / checkup': 'hygiene_recall', 'emergency visit': 'emergency_exam',
  consultation: 'consult', 'follow-up': 'follow_up' };

function kindOf(call) {
  const m = /^(?:new|existing) patient: ([^(]+)/i.exec(call.reason || '');
  if (m) { const k = LABEL_TO_KIND[m[1].trim().toLowerCase()]; if (k) return k; }
  if (call.intent === 'emergency' || call.emergency_tier) return 'emergency_exam';
  if (call.intent === 'new_patient') return 'new_patient_exam';
  return 'follow_up';
}

const isNewPatient = (c) => c.intent === 'new_patient' || /^new patient/i.test(c.reason || '');

function visitValues(office) {
  const v = office?.dental?.visit_values || {};
  return Object.fromEntries(KINDS.map((k) => [k, Number.isFinite(Number(v[k])) && v[k] !== null && v[k] !== '' ? Number(v[k]) : DEFAULT_VISIT_VALUES[k]]));
}

/**
 * calls: call-list rows (any offices). offices: { id -> office } for values and hours.
 * Returns totals plus a per-visit-type breakdown for [now - days, now].
 */
function computeRevenue(calls, offices, { now = new Date(), days = 30 } = {}) {
  const since = new Date(now.getTime() - days * 86400000).toISOString();
  const t = { calls: 0, after_hours: 0, won: 0, won_by_ai: 0, won_by_team: 0, won_from_outreach: 0, new_patients: 0,
    pipeline: 0, kept: 0, estimated_value: 0, pipeline_value: 0 };
  const byKind = Object.fromEntries(KINDS.map((k) => [k, { won: 0, value: 0 }]));
  for (const c of calls) {
    if (!c.started_at || c.started_at < since || c.started_at > now.toISOString()) continue;
    const office = offices[c.office_id];
    if (!office) continue;
    if (c.direction === 'sms') continue; // a text thread (src/sms/inbound.js) is not a call
    const inbound = c.direction !== 'outbound';
    if (inbound && c.outcome !== 'abandoned') {
      t.calls++;
      if (office.business_hours && !isOpen(office.business_hours, office.timezone, new Date(c.started_at))) t.after_hours++;
    }
    const value = visitValues(office)[kindOf(c)];
    if (c.outcome === 'booked' || c.follow_up_status === 'booked') {
      t.won++;
      if (c.outcome === 'booked') t.won_by_ai++; else t.won_by_team++;
      if (!inbound) t.won_from_outreach++;
      if (isNewPatient(c)) t.new_patients++;
      t.estimated_value += value;
      byKind[kindOf(c)].won++; byKind[kindOf(c)].value += value;
    } else if (['requested', 'pending_confirmation', 'needs_review'].includes(c.outcome) && c.follow_up_status === 'open') {
      t.pipeline++;
      t.pipeline_value += value;
    } else if (c.outcome === 'rescheduled') {
      t.kept++;
    }
  }
  return { days, since, totals: t, by_kind: byKind };
}

module.exports = { computeRevenue, visitValues, kindOf, DEFAULT_VISIT_VALUES };
