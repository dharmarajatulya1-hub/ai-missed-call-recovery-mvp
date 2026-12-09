/**
 * Nightly insurance verification. For each office with verification turned on:
 *   1. read the next N days of appointments from NexHealth (default 3)
 *   2. for each visit without a recent sheet, read the patient's primary coverage
 *   3. re-use a sheet from the last 30 days for the same plan, or run one Stedi 270/271 check
 *   4. build the verification sheet, decide green / yellow / red, store it
 *
 * Office settings (ai_config.dental.verification):
 *   { enabled: true, npi: '1234567893', organization_name: 'Example Dental', days_ahead: 3,
 *     max_checks_per_run: 150, payer_map: { '<PMS payer id>': '<Stedi payer id>' } }
 *
 * Returns a PHI-free summary per office (counts only), which is what gets logged.
 */
const { localDate, zonedTimeToUtc } = require('../lib/time');
const { parse271 } = require('./x12-271');
const { buildSheet } = require('./sheet');
const { evaluate } = require('./rules');
const log = require('../lib/log');

const REUSE_DAYS = 30;
const RECHECK_DAYS = 7;
const DAY = 86400000;

function addDays(ymd, n) {
  return new Date(Date.parse(`${ymd}T12:00:00Z`) + n * DAY).toISOString().slice(0, 10);
}

/** NexHealth coverage -> the fields a 270 needs. VERIFY names against the NexHealth sandbox. */
function normalizeCoverage(c, payerMap = {}) {
  const plan = c.insurance_plan || c.plan || {};
  const pmsPayer = String(plan.payer_id || c.payer_id || '').trim();
  return {
    payer_id: payerMap[pmsPayer] || pmsPayer || null,
    payer_name: plan.name || c.payer_name || null,
    member_id: c.subscriber_num || c.member_id || c.subscriber_id || null,
    group_number: plan.group_num || plan.group_number || null,
    relationship: String(c.subscription_relation || c.relationship || 'self').toLowerCase(),
    subscriber: c.subscriber || null,
    priority: Number(c.priority ?? 0)
  };
}

function appointmentTypeName(appt, office) {
  if (appt.appointment_type?.name) return appt.appointment_type.name;
  const types = office.dental?.nexhealth?.appointment_types || {};
  const hit = Object.entries(types).find(([, t]) => String(t.id) === String(appt.appointment_type_id));
  return hit ? hit[0].replace(/_/g, ' ') : null;
}

function baseVisit(appt, office, patient) {
  const tz = office.timezone || 'America/New_York';
  return {
    appointment_id: appt.id,
    office_id: office.id,
    start_time: appt.start_time,
    visit_date: localDate(new Date(appt.start_time), tz),
    appointment_type: appointmentTypeName(appt, office),
    note: appt.note || null,
    patient: {
      id: patient?.id ?? appt.patient_id,
      name: patient ? `${patient.first_name || ''} ${patient.last_name || ''}`.trim() : null,
      dob: patient?.bio?.date_of_birth || null,
      is_new: !!(appt.is_new_patient || patient?.new_patient)
    }
  };
}

function finish(sheet, visit) {
  const withNote = { ...sheet, appointment_note: visit.note || null };
  return { ...withNote, ...evaluate(withNote) };
}

/** A sheet with no 271 behind it (no insurance on file, or the check itself failed). */
function stubSheet(visit, { status, reasons, call_for = [], coverage = null, checkedAt, errorCode }) {
  return {
    id: `${visit.visit_date}#${visit.appointment_id}`,
    office_id: visit.office_id, appointment_id: String(visit.appointment_id), visit_date: visit.visit_date, visit_start: visit.start_time,
    appointment_type: visit.appointment_type,
    patient: { nexhealth_id: visit.patient.id != null ? String(visit.patient.id) : null, name: visit.patient.name, dob: visit.patient.dob, is_new: visit.patient.is_new },
    payer: { id: coverage?.payer_id || null, name: coverage?.payer_name || null },
    subscriber: { member_id: coverage?.member_id ? { value: coverage.member_id, source: 'pms' } : null, name: null, relationship: coverage?.relationship || null },
    plan: { status: { value: status === 'none' ? 'no_insurance' : 'unknown', source: 'pms' } },
    money: {}, coverage: {}, frequencies: [], history: [], limits: {}, notes: [], errors: [],
    status, reasons, call_for, needs_call: call_for.length > 0,
    check_error: errorCode || null,
    checked_at: checkedAt
  };
}

async function verifyOffice({ office, deps, now, force = false }) {
  const { nex, stedi, verifications } = deps;
  const cfg = office.dental?.verification || {};
  const tz = office.timezone || 'America/New_York';
  const loc = { subdomain: office.dental?.nexhealth?.subdomain, location_id: office.dental?.nexhealth?.location_id };
  const out = { office_id: office.id, visits: 0, checked: 0, reused: 0, skipped: 0, green: 0, yellow: 0, red: 0, none: 0, failed: 0, capped: false };

  const today = localDate(now, tz);
  const daysAhead = Math.min(Math.max(Number(cfg.days_ahead) || 3, 1), 14);
  const start = zonedTimeToUtc(addDays(today, 1), '00:00', tz).toISOString();
  const end = zonedTimeToUtc(addDays(today, daysAhead + 1), '00:00', tz).toISOString();
  const appts = (await nex.listAppointmentsBetween(loc, { start, end })).filter((a) => !a.cancelled);
  out.visits = appts.length;
  const cap = Math.max(Number(cfg.max_checks_per_run) || 150, 1);
  const checkedAt = now.toISOString();

  for (const appt of appts) {
    const patient = appt.patient || (appt.patient_id != null ? await nex.getPatient(loc, appt.patient_id) : null);
    const visit = baseVisit(appt, office, patient);
    const sheetId = `${visit.visit_date}#${visit.appointment_id}`;
    try {
      const existing = await verifications.get(office.id, sheetId);
      if (!force && existing && now.getTime() - Date.parse(existing.checked_at) < RECHECK_DAYS * DAY) { out.skipped++; continue; }

      const coverages = (await nex.listInsuranceCoverages(loc, { patientId: visit.patient.id }))
        .map((c) => normalizeCoverage(c, cfg.payer_map)).sort((a, b) => a.priority - b.priority);
      const cov = coverages[0];
      let sheet;
      if (!cov || !cov.payer_id || !cov.member_id) {
        sheet = stubSheet(visit, { status: 'none', reasons: [cov ? 'Insurance on file is missing a payer or member ID' : 'No insurance on file (self-pay, or not entered yet)'], coverage: cov, checkedAt });
        if (cov) sheet.status = 'red';
      } else {
        const prior = visit.patient.id != null ? await verifications.latestForPatient(office.id, String(visit.patient.id)) : null;
        const reusable = prior && prior.id !== sheetId && prior.plan?.status?.value === 'active' && prior.check_id &&
          prior.payer?.id === cov.payer_id && prior.subscriber?.member_id?.value === cov.member_id &&
          now.getTime() - Date.parse(prior.checked_at) < REUSE_DAYS * DAY;
        if (reusable) {
          const copy = { ...prior, id: sheetId, appointment_id: String(visit.appointment_id), visit_date: visit.visit_date, visit_start: visit.start_time,
            appointment_type: visit.appointment_type, patient: { ...prior.patient, is_new: visit.patient.is_new }, reused_from: prior.id };
          delete copy.review; delete copy.review_history; delete copy.staff_fields;
          sheet = finish(copy, visit);
          out.reused++;
        } else if (out.checked >= cap) {
          out.capped = true; out.skipped++; continue;
        } else {
          const dependent = cov.relationship !== 'self' && cov.relationship !== '18';
          const subscriber = dependent
            ? { memberId: cov.member_id, firstName: cov.subscriber?.first_name, lastName: cov.subscriber?.last_name, dateOfBirth: cov.subscriber?.date_of_birth }
            : { memberId: cov.member_id, firstName: patient?.first_name, lastName: patient?.last_name, dateOfBirth: visit.patient.dob };
          try {
            const res = await stedi.check({
              payerId: cov.payer_id,
              provider: { npi: cfg.npi, organizationName: cfg.organization_name || office.name },
              subscriber,
              dependent: dependent ? { firstName: patient?.first_name, lastName: patient?.last_name, dateOfBirth: visit.patient.dob } : undefined,
              services: ['35'],
              serviceDate: visit.visit_date,
              externalPatientId: visit.patient.id
            });
            out.checked++;
            const parsed = parse271(res.x12);
            sheet = finish({ ...buildSheet({ parsed, visit, coverage: cov, checkedAt, checkId: res.id }), check_source: 'stedi' }, visit);
          } catch (e) {
            out.checked++;
            sheet = stubSheet(visit, { status: 'red', reasons: ['The electronic check failed. Try again tomorrow or call the payer.'],
              call_for: ['Coverage status and full breakdown (electronic check failed)'], coverage: cov, checkedAt, errorCode: e.code || e.name || 'error' });
          }
        }
      }
      await verifications.put(sheet);
      out[sheet.status] = (out[sheet.status] || 0) + 1;
    } catch (e) {
      out.failed++;
      log.warn('verification failed', { office_id: office.id, error_code: e.code || e.name || 'error' });
    }
  }
  return out;
}

/** Run for every office that has verification turned on. deps: { officeStore, nex, stedi, verifications }. */
async function runVerification({ deps, now = new Date(), officeId, force = false }) {
  if (!deps.stedi) throw new Error('verification: no Stedi client (set STEDI_API_KEY, or DENTAL_MOCKS=1)');
  if (!deps.nex) throw new Error('verification: no NexHealth client (set NEXHEALTH_API_KEY, or DENTAL_MOCKS=1)');
  const summary = [];
  for (const { id } of await deps.officeStore.listDental()) {
    if (officeId && id !== officeId) continue;
    const office = await deps.officeStore.getById(id);
    const cfg = office?.dental?.verification;
    if (!office || !office.active || !cfg?.enabled || !cfg.npi || !office.dental?.nexhealth?.location_id) continue;
    try {
      summary.push(await verifyOffice({ office, deps, now, force }));
    } catch (e) {
      summary.push({ office_id: id, error: e.code || e.name || 'error' });
      log.warn('verification office failed', { office_id: id, error_code: e.code || e.name || 'error' });
    }
  }
  log.info('verification run', { offices: summary.length, checked: summary.reduce((n, s) => n + (s.checked || 0), 0) });
  return summary;
}

module.exports = { runVerification, verifyOffice, normalizeCoverage, addDays };
