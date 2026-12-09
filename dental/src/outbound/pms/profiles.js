/* Report profiles: how column headers from Open Dental, Dentrix and Eaglesoft exports map to
 * the audit's canonical fields, which columns are identifying (and are dropped on load), and
 * how a file is recognised.
 *
 * Header names are normalised before matching: lower-case, "#" -> "num", everything that is
 * not a letter or digit removed. "Chart #" -> "chartnum", "#Remind" -> "numremind".
 *
 * Verified against vendor documentation (Dec 2026):
 *   Open Dental Treatment Finder "Export to File": PatNum, Last Name, First Name, Contact Method,
 *     Address, City, State, Zip, Annual Max, Amount Used, Amount Pending, Amount Remaining,
 *     Treatment Plan total.   https://opendental.com/manual/reporttreatfinder.html
 *   Open Dental Recall List grid: Due Date, Patient, Age, Type, Interval, #Remind, LastRemind,
 *     Contact, Status, Note, Billing Type, WebSched, Carrier Name.
 *     https://opendental.com/manual/recalllist.html
 * Dentrix (Treatment Manager / Unscheduled Treatment, Continuing Care) and Eaglesoft (planned
 * services, recall) let offices choose columns and their public docs do not list export headers,
 * so their aliases below are modelled on the column names shown in those screens. Unknown
 * headers can always be mapped by hand in the UI, and every mapping is shown to the user.
 */
(function (root) {
  'use strict';

  const norm = h => String(h || '').toLowerCase().replace(/#/g, 'num').replace(/[^a-z0-9]/g, '');

  // Identifying columns. Their values never leave the parse step: they are used once (patient
  // id / name+birthdate) to build a salted one-way key for grouping rows, then discarded.
  const PHI = [
    'patient', 'patientname', 'name', 'lname', 'fname', 'lastname', 'firstname', 'middlename',
    'preferred', 'preferredname', 'lnamefname', 'contact', 'contactmethod', 'phone', 'homephone',
    'cellphone', 'wirelessphone', 'workphone', 'mobile', 'mobilephone', 'email', 'emailaddress',
    'address', 'address1', 'address2', 'street', 'city', 'state', 'zip', 'zipcode', 'postalcode',
    'birthdate', 'birthday', 'dob', 'dateofbirth', 'ssn', 'subscriberid', 'memberid', 'note', 'notes',
    'comment', 'comments', 'guarantor', 'responsibleparty', 'patnum', 'chartnum', 'chart',
    'chartnumber', 'accountnum', 'account', 'accountnumber', 'patientid', 'patid', 'id'
  ];

  // Canonical field -> accepted (normalised) header names, in priority order.
  const FIELDS = {
    patientId: ['patnum', 'chartnum', 'chart', 'chartnumber', 'accountnum', 'account', 'accountnumber', 'patientid', 'patid', 'id'],
    patientName: ['patient', 'patientname', 'name', 'lnamefname'],
    lastName: ['lastname', 'lname'],
    firstName: ['firstname', 'fname'],
    birthdate: ['birthdate', 'birthday', 'dob', 'dateofbirth'],
    location: ['clinic', 'location', 'office', 'practice', 'site', 'clinicname'],
    provider: ['provider', 'prov', 'treatingprovider', 'dentist', 'provid'],
    code: ['proccode', 'procedurecode', 'procedure', 'code', 'adacode', 'cdtcode', 'servicecode', 'service'],
    description: ['description', 'procdescription', 'proceduredescription', 'servicedescription', 'desc'],
    tooth: ['tooth', 'th', 'toothnum', 'toothnumber'],
    surface: ['surface', 'surf', 'surfaces'],
    fee: ['fee', 'procfee', 'amount', 'amt', 'treatmentplantotal', 'tptotal', 'treatplan', 'totalfee', 'plannedamount', 'planned'],
    planDate: ['tpdate', 'txdate', 'plandate', 'dateplanned', 'treatmentplandate', 'dateentered', 'procdate', 'date'],
    lastVisit: ['lastvisit', 'lastvisitdate', 'lastappt', 'lastseen', 'datelastseen', 'lastprophy', 'lastrecall', 'priorvisit'],
    nextAppt: ['nextappt', 'nextapptdate', 'nextvisit', 'nextappointment', 'apptdate', 'scheduled', 'scheduledappt'],
    insRemaining: ['amountremaining', 'amtrem', 'insremaining', 'benefitsremaining', 'remainingbenefits', 'insrem', 'remainingbenefit'],
    annualMax: ['annualmax', 'annualmaximum'],
    carrier: ['carriername', 'insurancecarrier', 'carrier', 'primins', 'primarycarrier', 'priminscarrier', 'primaryinsurance', 'insurance'],
    age: ['age'],
    dueDate: ['duedate', 'recalldue', 'due', 'nextdue', 'ccduedate', 'datedue', 'recallduedate'],
    recallType: ['type', 'recalltype', 'cctype', 'continuingcaretype', 'recall'],
    interval: ['interval', 'recallinterval', 'frequency', 'ccinterval'],
    reminders: ['numremind', 'remind', 'reminders', 'remindercount', 'timescontacted', 'attempts', 'contacts'],
    lastReminder: ['lastremind', 'lastreminder', 'lastcontact', 'lastcontacted'],
    status: ['status', 'recallstatus']
  };

  const LABELS = {
    patientId: 'Patient ID (hashed, then dropped)', patientName: 'Patient name (hashed, then dropped)',
    lastName: 'Last name (hashed, then dropped)', firstName: 'First name (hashed, then dropped)',
    birthdate: 'Birthdate (age kept, then dropped)', location: 'Location / clinic', provider: 'Provider',
    code: 'Procedure code', description: 'Description', tooth: 'Tooth', surface: 'Surface', fee: 'Fee / plan total',
    planDate: 'Date planned', lastVisit: 'Last visit', nextAppt: 'Next appointment', insRemaining: 'Insurance remaining',
    annualMax: 'Annual max', carrier: 'Carrier', age: 'Age', dueDate: 'Recall due date', recallType: 'Recall type',
    interval: 'Recall interval', reminders: 'Reminders sent', lastReminder: 'Last reminder', status: 'Status'
  };

  const KIND_FIELDS = {
    treatment: ['patientId', 'patientName', 'lastName', 'firstName', 'birthdate', 'location', 'provider', 'code', 'description', 'tooth', 'surface', 'fee', 'planDate', 'lastVisit', 'nextAppt', 'insRemaining', 'annualMax', 'carrier', 'age'],
    recall: ['patientId', 'patientName', 'lastName', 'firstName', 'birthdate', 'location', 'provider', 'dueDate', 'recallType', 'interval', 'lastVisit', 'nextAppt', 'reminders', 'lastReminder', 'status', 'carrier', 'age']
  };

  /** Guess the report kind, vendor and column mapping from a header row. */
  function detect(headers, fileName) {
    const N = headers.map(norm);
    const has = k => N.includes(k);
    const kind = (FIELDS.dueDate.some(has) && !FIELDS.fee.some(has)) ? 'recall'
      : FIELDS.fee.some(has) ? 'treatment'
      : /recall|hygiene|continuing|cc/i.test(fileName || '') ? 'recall' : 'treatment';

    let vendor = 'Unrecognised export (mapped by column names)';
    let report = kind === 'recall' ? 'Recall / overdue hygiene list' : 'Unscheduled treatment list';
    if (has('patnum') && has('amountremaining') && has('treatmentplantotal')) { vendor = 'Open Dental'; report = 'Treatment Finder export'; }
    else if (has('duedate') && (has('numremind') || has('lastremind') || has('websched'))) { vendor = 'Open Dental'; report = 'Recall List'; }
    else if (has('chartnum') || has('chart')) { vendor = 'Dentrix'; report = kind === 'recall' ? 'Continuing Care list' : 'Treatment Manager / Unscheduled Treatment'; }
    else if (has('accountnum') || has('account')) { vendor = 'Eaglesoft'; report = kind === 'recall' ? 'Recall list' : 'Unscheduled planned services'; }

    const mapping = {};
    const used = new Set();
    for (const f of KIND_FIELDS[kind]) {
      for (const alias of FIELDS[f]) {
        const idx = N.indexOf(alias);
        if (idx >= 0 && !used.has(idx)) { mapping[f] = headers[idx]; used.add(idx); break; }
      }
    }
    return { kind, vendor, report, mapping };
  }

  /** Headers that will be dropped (identifying or unmapped). */
  function droppedColumns(headers, mapping) {
    const kept = new Set(Object.entries(mapping)
      .filter(([f]) => !['patientId', 'patientName', 'lastName', 'firstName', 'birthdate'].includes(f))
      .map(([, h]) => h));
    return headers.filter(h => !kept.has(h) || PHI.includes(norm(h)));
  }

  /** Location guess from a file name: "dentrix_unscheduled_riverside.csv" -> "Riverside". */
  function locationFromFileName(name) {
    const stop = /^(open|dental|opendental|dentrix|eaglesoft|treatment|tx|finder|treatfinder|unscheduled|unsched|recall|recalls|list|report|export|csv|hygiene|overdue|continuing|care|cc|planned|services|plan|plans|sample|od|and|the|\d+)$/i;
    const words = String(name || '').replace(/\.[a-z]+$/i, '').split(/[^a-zA-Z0-9]+/).filter(w => w && !stop.test(w));
    return words.length ? words.map(w => w[0].toUpperCase() + w.slice(1).toLowerCase()).join(' ') : '';
  }

  const api = { norm, PHI, FIELDS, LABELS, KIND_FIELDS, detect, droppedColumns, locationFromFileName };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.RA = Object.assign(root.RA || {}, { profiles: api });
})(typeof self !== 'undefined' ? self : this);
