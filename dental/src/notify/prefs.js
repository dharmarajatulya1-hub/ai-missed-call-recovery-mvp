/**
 * Who hears about what, and how (Settings > Notifications).
 *
 * Stored in the office record: ai_config.dental.notifications = {
 *   roles:   { <role>: { <event>: ['in_app' | 'text' | 'email', ...] } },
 *   numbers: [ { number: '+1...', label: 'Dr. Lee cell', events: [<event>, ...] } ]   extra phones that are not users
 * }
 * A user's own mobile is on their membership (Settings > Users), used when their role has "text" on.
 *
 * Until an office saves this, nothing changes: the old setup still applies (after-call text to
 * dental.staff_text_alerts.to for every answered call, the office alert email for every call).
 * Once saved, the saved numbers replace staff_text_alerts.to.
 *
 * Texts to staff still need STAFF_TEXT_ALERTS=1 (src/sms/staff-alerts.js). Emails are PHI-free
 * ("New call, view in Svaraa"). In-app filters the bell in the dashboard.
 */
const { ROLES, normRole } = require('../dashboard/rbac');
const { toE164 } = require('../lib/phone');

const EVENTS = ['emergency_call', 'patient_text', 'failed_ai_call', 'failed_booking', 'new_patient_inquiry', 'unresolved_task', 'missed_call_recovery', 'booking_made', 'any_call'];
const EVENT_LABEL = {
  emergency_call: 'Emergency call or text', patient_text: 'Patient sent a text', failed_ai_call: 'Call that needs a second look', failed_booking: 'Booking that did not go through',
  new_patient_inquiry: 'New patient called', unresolved_task: 'Caller waiting on your team', missed_call_recovery: 'Caller hung up early',
  booking_made: 'Visit booked or moved', any_call: 'Every answered call'
};
const CHANNELS = ['in_app', 'text', 'email'];
const MAX_NUMBERS = 10;

const ALL_IN_APP = Object.fromEntries(EVENTS.filter((e) => e !== 'any_call').map((e) => [e, ['in_app']]));
const DEFAULT_ROLES = {
  practice_owner: { ...ALL_IN_APP, emergency_call: ['in_app', 'text', 'email'] },
  office_manager: { ...ALL_IN_APP, emergency_call: ['in_app', 'text', 'email'], patient_text: ['in_app', 'text', 'email'] },
  receptionist: { ...ALL_IN_APP, emergency_call: ['in_app', 'text', 'email'], patient_text: ['in_app', 'text', 'email'] },
  dentist: { emergency_call: ['in_app', 'text'] },
  billing_staff: { failed_booking: ['in_app'] }
};

/** Which events one call raises. */
function eventsForCall(c) {
  if (!c) return [];
  const ev = [];
  if (c.emergency_tier || c.intent === 'emergency') ev.push('emergency_call');
  if (c.outcome === 'needs_review') ev.push('failed_ai_call');
  if (c.outcome === 'failed') ev.push('failed_booking');
  if (c.intent === 'new_patient') ev.push('new_patient_inquiry');
  if (c.follow_up_status === 'open') ev.push('unresolved_task');
  if (c.outcome === 'abandoned' && c.direction !== 'outbound') ev.push('missed_call_recovery');
  if (['booked', 'rescheduled'].includes(c.outcome)) ev.push('booking_made');
  if (c.outcome !== 'abandoned' && c.direction !== 'outbound') ev.push('any_call');
  return ev;
}

// Added after offices had already saved their choices: until they save again, the default applies.
const NEWER = ['patient_text'];

const saved = (office) => office?.dental?.notifications || null;

/** The office's preferences with defaults filled in, plus whether they were ever saved. */
function notificationPrefs(office) {
  const s = saved(office);
  const roles = {};
  for (const r of ROLES) {
    const cur = { ...(s?.roles?.[r] || DEFAULT_ROLES[r] || {}) };
    for (const e of NEWER) if (cur[e] === undefined) cur[e] = DEFAULT_ROLES[r]?.[e];
    roles[r] = Object.fromEntries(EVENTS.map((e) => [e, (Array.isArray(cur[e]) ? cur[e] : []).filter((ch) => CHANNELS.includes(ch))]));
  }
  let numbers;
  if (s) numbers = Array.isArray(s.numbers) ? s.numbers : [];
  else {
    // Not saved yet: show today's after-call numbers, which get every answered call.
    const legacy = office?.dental?.staff_text_alerts || {};
    numbers = legacy.enabled === true ? (legacy.to || []).map((n) => ({ number: toE164(n) || n, label: '', events: ['any_call'] })) : [];
  }
  return { saved: !!s, roles, numbers };
}

function validatePrefs(body) {
  const errors = [];
  const roles = {};
  for (const [r, evs] of Object.entries(body?.roles || {})) {
    if (!ROLES.includes(r)) { errors.push(`unknown role ${r}`); continue; }
    roles[r] = {};
    for (const [e, chs] of Object.entries(evs || {})) {
      if (!EVENTS.includes(e)) { errors.push(`unknown event ${e}`); continue; }
      if (!Array.isArray(chs) || chs.some((c) => !CHANNELS.includes(c))) { errors.push(`bad channels for ${r} ${e}`); continue; }
      roles[r][e] = [...new Set(chs)];
    }
  }
  const list = Array.isArray(body?.numbers) ? body.numbers : [];
  if (list.length > MAX_NUMBERS) errors.push(`at most ${MAX_NUMBERS} numbers`);
  const numbers = [];
  for (const n of list.slice(0, MAX_NUMBERS)) {
    const e164 = toE164(n?.number);
    if (!e164 || !/^\+1\d{10}$/.test(e164)) { errors.push(String(n?.number || '').trim() ? `Not a US mobile number: ${String(n.number).slice(0, 20)}` : 'Add a phone number or remove the empty row'); continue; }
    const events = (Array.isArray(n.events) ? n.events : []).filter((e) => EVENTS.includes(e));
    numbers.push({ number: e164, label: String(n.label || '').trim().slice(0, 40), events: [...new Set(events)] });
  }
  return errors.length ? { ok: false, errors } : { ok: true, value: { roles, numbers } };
}

/**
 * Who to text and email about this call: { texts: ['+1...'], emails: ['a@b'] }.
 * `staff` = the office's active memberships ({ role, email, phone }). Null when the office never saved
 * preferences (callers then use the old setup).
 */
function recipientsFor(office, call, staff) {
  return recipientsForEvents(office, eventsForCall(call), staff);
}

/** The same, for events that are not about one call's result (a patient's text). */
function recipientsForEvents(office, ev, staff) {
  if (!saved(office)) return null;
  const prefs = notificationPrefs(office);
  const texts = new Set(); const emails = new Set();
  for (const n of prefs.numbers) if (n.events.some((e) => ev.includes(e))) texts.add(n.number);
  for (const s of staff || []) {
    if (s.active === false) continue;
    const chans = new Set(ev.flatMap((e) => prefs.roles[normRole(s.role)]?.[e] || []));
    const phone = toE164(s.phone);
    if (chans.has('text') && phone) texts.add(phone);
    if (chans.has('email') && s.email) emails.add(s.email);
  }
  return { texts: [...texts], emails: [...emails], events: ev };
}

/** Phones to text about one event, whether or not the office saved its choices yet. */
function textPhones(office, event, staff) {
  const who = recipientsForEvents(office, [event], staff);
  if (who) return who.texts;
  const old = office?.dental?.staff_text_alerts || {};
  const list = old.enabled === true ? (Array.isArray(old.to) ? old.to : []).map((n) => toE164(n)).filter(Boolean) : [];
  // Nothing set up either way: the people Settings already shows as texted for this.
  return list.length ? list : (recipientsForEvents({ dental: { notifications: { roles: {}, numbers: [] } } }, [event], staff).texts);
}

/**
 * Phones the office's own people use today, so a text from one is not taken for a patient's. Only what is switched on:
 * a number left behind by a former employee may belong to a patient now.
 */
function staffNumbers(office, staff) {
  const d = office?.dental || {}; const s = saved(office);
  return new Set([d.on_call?.enabled && d.on_call.transfer_number, d.staff_transfer?.enabled && d.staff_transfer.number, d.office_transfer_number,
    ...(s ? (s.numbers || []).filter((n) => n.events?.length).map((n) => n.number) : d.staff_text_alerts?.enabled ? d.staff_text_alerts.to || [] : []),
    ...(staff || []).filter((m) => m.active !== false).map((m) => m.phone)].map((n) => toE164(n)).filter(Boolean));
}

/** Events this role sees in the bell. */
function inAppEvents(office, role) {
  const r = notificationPrefs(office).roles[normRole(role)] || {};
  return EVENTS.filter((e) => (r[e] || []).includes('in_app'));
}

module.exports = { EVENTS, EVENT_LABEL, CHANNELS, DEFAULT_ROLES, eventsForCall, notificationPrefs, validatePrefs, recipientsFor, recipientsForEvents, textPhones, staffNumbers, inAppEvents };
