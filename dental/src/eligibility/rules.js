/**
 * Decide each sheet's status and whether someone (staff today, the AI payer-call
 * agent in phase 2) needs to call the payer. Mirrors the "When to call the payer"
 * table in the build plan.
 *
 *   green   complete from the 271, nothing to do
 *   yellow  usable, but a person should look (or call) before the visit
 *   red     can't rely on it: inactive coverage, payer error, or no coverage on file
 */

const MAJOR = /crown|bridge|implant|onlay|inlay|veneer|denture|partial|srp|scaling|root planing|perio|root canal|endo|rct|ortho|invisalign|extraction|surgery|build ?up|core/i;
const NEW_PATIENT = /new patient|\bnp\b|comprehensive|first visit/i;
const AAA_TEXT = {
  41: 'Payer is not authorized to answer for this request', 42: 'Payer system is down or slow', 43: 'Provider not on file with the payer',
  45: 'Provider specialty not accepted', 47: 'Payer could not process the request', 51: 'Provider not on file',
  58: 'Date of birth does not match', 62: 'Date of service outside plan dates', 64: 'Patient is not the subscriber',
  65: 'Patient name does not match', 67: 'Patient not found', 71: 'Date of birth does not match the payer\'s records',
  72: 'Member ID is invalid', 73: 'Subscriber name is invalid', 75: 'Subscriber not found', 76: 'Duplicate subscriber ID', 79: 'Payer connection problem'
};

function describeErrors(errors) {
  return errors.map((e) => AAA_TEXT[e.code] || `Payer returned error ${e.code}`);
}

function evaluate(sheet) {
  const reasons = []; // what's wrong or missing, in plain words
  const callFor = []; // what a payer call should ask for
  const status = sheet.plan.status?.value;

  if (status === 'error' || (sheet.errors?.length && status !== 'active')) {
    reasons.push(...describeErrors(sheet.errors || []));
    const fixable = (sheet.errors || []).some((e) => ['58', '65', '67', '71', '72', '73', '75'].includes(String(e.code)));
    if (fixable) reasons.push('Check the patient\'s insurance details in the PMS');
    else callFor.push('Coverage status and full breakdown (electronic check failed)');
    return { status: 'red', reasons, call_for: callFor, needs_call: callFor.length > 0 };
  }
  if (status === 'inactive') {
    reasons.push('Coverage is not active: contact the patient before the visit');
    return { status: 'red', reasons, call_for: [], needs_call: false };
  }
  if (status !== 'active') {
    reasons.push('Payer did not confirm active coverage');
    callFor.push('Coverage status and full breakdown');
    return { status: 'red', reasons, call_for: callFor, needs_call: true };
  }

  const cov = sheet.coverage || {};
  const hasPercents = Object.values(cov).some(Boolean) || !!sheet.general_coinsurance;
  const hasMax = !!sheet.money?.annual_max;
  if (!hasPercents) { reasons.push('No coverage percentages in the response'); callFor.push('Coverage percentages by category'); }
  if (!hasMax) { reasons.push('No annual maximum in the response'); callFor.push('Annual maximum and amount remaining'); }

  const type = `${sheet.appointment_type || ''} ${sheet.appointment_note || ''}`;
  if (sheet.patient?.is_new || NEW_PATIENT.test(type)) {
    reasons.push('New patient: full breakdown recommended');
    callFor.push('Full breakdown: frequencies, history, waiting periods, missing tooth clause');
  }
  if (MAJOR.test(type)) {
    reasons.push('Planned treatment needs history and limits');
    callFor.push('History, frequency, downgrades, missing tooth clause, waiting period and pre-authorization for the planned treatment');
  }
  if (sheet.cob) { reasons.push('Patient may have other insurance'); callFor.push('Coordination of benefits: which plan is primary'); }
  if (!sheet.frequencies?.length && hasPercents) reasons.push('No frequency limits in the response (check notes)');

  const needsCall = callFor.length > 0;
  const status2 = needsCall || reasons.length ? 'yellow' : 'green';
  return { status: status2, reasons, call_for: [...new Set(callFor)], needs_call: needsCall };
}

module.exports = { evaluate, describeErrors };
