/**
 * Turn a PMS export (Open Dental, Dentrix, Eaglesoft recall or unscheduled-treatment list)
 * into reactivation call targets.
 *
 * Minimum necessary: a target keeps only what the call needs (first name, last name for the
 * staff view, phone, birthdate for identity checks, provider name, campaign type, due date,
 * PMS patient id so staff can find the chart). Fees, procedure codes, teeth, insurance,
 * addresses and notes are dropped here and never stored or sent to Retell.
 *
 * Column detection reuses the found-money audit's report profiles (src/outbound/pms/, copied
 * from the audit demo; Open Dental headers verified, Dentrix/Eaglesoft modelled).
 */
const { parseCSV, date: parseDate } = require('./pms/csv');
const { detect, norm } = require('./pms/profiles');
const { toE164 } = require('../lib/phone');

const MAX_ROWS = 5000;

// Phone columns, best first (mobile beats home beats work).
const PHONE_ALIASES = ['wirelessphone', 'wirelessph', 'cellphone', 'cell', 'mobilephone', 'mobile', 'phone', 'phonenumber',
  'homephone', 'contact', 'contactmethod', 'preferredphone', 'workphone'];

function iso(d) {
  return d ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` : null;
}

function splitName(full) {
  const s = String(full || '').trim().replace(/\s+/g, ' ');
  if (!s) return { first: '', last: '' };
  if (s.includes(',')) { const [last, rest] = s.split(',', 2); return { first: (rest || '').trim().split(' ')[0], last: last.trim() }; }
  const parts = s.split(' ');
  return { first: parts[0], last: parts.length > 1 ? parts[parts.length - 1] : '' };
}

const titleCase = (w) => (w ? w[0].toUpperCase() + w.slice(1).toLowerCase() : '');
// "PATEL" -> "Patel"; keep mixed case as typed ("McDonald").
const tidy = (w) => { const s = String(w || '').trim(); return s === s.toUpperCase() || s === s.toLowerCase() ? s.split(/([\s'-])/).map(titleCase).join('') : s; };

/** "Wireless Ph: (952) 555-0141" / "(952) 555-0164" / "952.555.0164" -> +19525550164 */
function phoneFrom(value) {
  const s = String(value || '');
  const m = s.match(/(\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}/);
  return m ? toE164(m[0]) : null;
}

/** Only a real name makes "Dr. Lee recommended…"; codes like "DDS1" fall back to "your dentist". */
function providerLastName(value) {
  const s = String(value || '').replace(/^dr\.?\s+/i, '').replace(/,?\s*(dds|dmd|rdh)\.?$/i, '').trim();
  if (!/^[A-Za-z][A-Za-z' -]+$/.test(s) || /^(dds|dmd|rdh|hyg|prov)\d*$/i.test(s) || s.length < 3) return null;
  const parts = s.split(/\s+/);
  return tidy(parts[parts.length - 1]);
}

function pickPhone(headers, values) {
  const N = headers.map(norm);
  for (const alias of PHONE_ALIASES) {
    const i = N.indexOf(alias);
    if (i >= 0) { const p = phoneFrom(values[headers[i]]); if (p) return p; }
  }
  return null;
}

/**
 * @param {string} text   CSV/TSV text of one export
 * @param {object} opts   { fileName, now: Date, campaign?: force a campaign type for every row }
 * @returns {{ vendor, report, kind, rows, targets, skipped, mapping }}
 */
function importCsv(text, { fileName = '', now = new Date(), campaign } = {}) {
  const { headers, records } = parseCSV(text);
  if (!headers.length || !records.length) return { error: 'empty_file' };
  if (records.length > MAX_ROWS) return { error: 'too_many_rows', max: MAX_ROWS };
  const det = detect(headers, fileName);
  const m = det.mapping;
  const get = (rec, f) => (m[f] ? rec.values[m[f]] : '');
  const skipped = { no_phone: 0, already_scheduled: 0, duplicate: 0, no_name: 0 };
  const seen = new Set();
  const targets = [];

  for (const rec of records) {
    let first = get(rec, 'firstName'); let last = get(rec, 'lastName');
    if (!first && get(rec, 'patientName')) ({ first, last } = splitName(get(rec, 'patientName')));
    first = tidy(first); last = tidy(last);
    if (!first) { skipped.no_name++; continue; }
    const phone = pickPhone(headers, rec.values);
    if (!phone) { skipped.no_phone++; continue; }
    const next = parseDate(get(rec, 'nextAppt'));
    if (next && next >= new Date(now.getTime() - 86400000)) { skipped.already_scheduled++; continue; }
    // Treatment exports list one row per planned procedure; call each patient once.
    const key = `${phone}|${first.toLowerCase()}`;
    if (seen.has(key)) { skipped.duplicate++; continue; }
    seen.add(key);

    const due = parseDate(get(rec, 'dueDate'));
    const lastVisit = parseDate(get(rec, 'lastVisit'));
    let type = campaign;
    if (!type) {
      if (det.kind === 'treatment') type = 'unscheduled_treatment';
      else {
        const monthsSince = (d) => (d ? (now - d) / (86400000 * 30.44) : 0);
        // 18+ months since the last visit (or a year past due) reads as a lapsed patient, not a routine recall.
        type = monthsSince(lastVisit) >= 18 || monthsSince(due) >= 12 ? 'lapsed_patient' : 'hygiene_recall';
      }
    }
    const dob = parseDate(get(rec, 'birthdate'));
    targets.push({
      row: rec.line,
      first_name: first.slice(0, 40),
      last_name: last.slice(0, 60),
      phone,
      dob: dob && dob < now ? iso(dob) : null,
      provider_last_name: providerLastName(get(rec, 'provider')),
      campaign: type,
      due_date: iso(due),
      pms_ref: String(get(rec, 'patientId') || '').slice(0, 40) || null
    });
  }
  return { vendor: det.vendor, report: det.report, kind: det.kind, rows: records.length, targets, skipped, mapping: m };
}

module.exports = { importCsv, phoneFrom, splitName, providerLastName, MAX_ROWS };
