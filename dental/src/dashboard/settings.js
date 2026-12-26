/**
 * Office settings (NOT PHI): what the AI receptionist knows about an office.
 * Stored in Supabase businesses.ai_config.dental (+ business_hours, timezone) and
 * read fresh on every inbound call, so a save takes effect on the next call.
 *
 * validateSettings(body) -> { ok: true, value } | { ok: false, errors: [...] }
 */
const { toE164 } = require('../lib/phone');

const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const DAY_NAME = { mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday', sun: 'Sunday' };
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const TEXT = {
  ai_name: 40, address: 200, insurance_notes: 600, new_patient_offer: 400, payment_options: 400,
  cancellation_policy: 400, parking_notes: 300, emergency_policy: 600, faq: 3000
};
const LISTS = { providers: 20, services: 40, accepted_insurance: 60, approved_first_aid: 15 };
const LIST_ITEM_MAX = 300;
const VISIT_KINDS = ['new_patient_exam', 'hygiene_recall', 'emergency_exam', 'consult', 'follow_up'];
// Rough budget for the office facts injected into every call. Above this, calls
// drift past Retell's 4,000-token surcharge line (prompt + tools + transcript).
const TOKEN_BUDGET = 700;

function estimateTokens(dental = {}, hours) {
  const parts = [...Object.keys(TEXT).map((k) => dental[k] || ''), ...Object.keys(LISTS).map((k) => (dental[k] || []).join(', ')), JSON.stringify(hours || {})];
  return Math.round(parts.join(' ').length / 4);
}

function validTimezone(tz) {
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; }
}

function validateSettings(body) {
  const errors = [];
  if (!body || typeof body !== 'object') return { ok: false, errors: ['body must be an object'] };
  const d = body.dental || {};
  const dental = {};

  for (const [k, max] of Object.entries(TEXT)) {
    if (d[k] == null) continue;
    if (typeof d[k] !== 'string') { errors.push(`${k} must be text`); continue; }
    const v = d[k].trim();
    if (v.length > max) errors.push(`${k} is too long (${v.length}/${max} characters)`);
    dental[k] = v;
  }
  if (dental.ai_name === '') errors.push('Enter the name callers hear');

  for (const [k, maxItems] of Object.entries(LISTS)) {
    if (d[k] == null) continue;
    if (!Array.isArray(d[k])) { errors.push(`${k} must be a list`); continue; }
    const items = d[k].map((x) => String(x ?? '').trim()).filter(Boolean);
    if (items.length > maxItems) errors.push(`${k} has too many items (${items.length}/${maxItems})`);
    if (items.some((x) => x.length > LIST_ITEM_MAX)) errors.push(`${k} has an item over ${LIST_ITEM_MAX} characters`);
    dental[k] = items;
  }

  if (d.recording_enabled != null) dental.recording_enabled = d.recording_enabled === true;
  // Weekly summary email (notify/weekly.js): off unless the owner turns it on. PHI-free counts only.
  if (d.weekly_summary != null) dental.weekly_summary = d.weekly_summary === true;
  if (d.default_language != null) {
    if (!['en', 'es'].includes(d.default_language)) errors.push('default_language must be en or es');
    else dental.default_language = d.default_language;
  }
  if (d.on_call != null) {
    const enabled = d.on_call.enabled === true;
    const num = d.on_call.transfer_number ? toE164(d.on_call.transfer_number) : null;
    if (d.on_call.transfer_number && !num) errors.push('On-call mobile must be a valid phone number');
    if (enabled && !num) errors.push('Enter the on-call mobile');
    dental.on_call = { enabled, ...(num ? { transfer_number: num } : {}) };
    // After hours: 'callback' texts the on-call phone and rings it if nobody answers; 'transfer' connects the caller to it. Only when sent (see api.js).
    if (d.on_call.mode != null) {
      if (!['callback', 'transfer'].includes(d.on_call.mode)) errors.push('on-call: choose text or connect');
      else dental.on_call.mode = d.on_call.mode;
    }
    if (d.on_call.callback_minutes != null) {
      const m = Number(d.on_call.callback_minutes);
      if (!Number.isInteger(m) || m < 10 || m > 120) errors.push('on-call: call back within 10 to 120 minutes');
      else dental.on_call.callback_minutes = m;
    }
  }

  // Texting switches (missed-call text-back, reminders). Off by default; Svaraa admins only (dashboard/api.js).
  if (d.texting != null) {
    dental.texting = { missed_call_textback: d.texting.missed_call_textback === true, reminders: d.texting.reminders === true };
    // Auto replies to texts: only when sent (older clients that don't know the switch leave it as stored; see api.js).
    if ('auto_reply' in d.texting) dental.texting.auto_reply = d.texting.auto_reply === true;
    // Booking confirmation text to the patient after the AI books (src/sms/booking-confirm.js). Same rule: only when sent.
    if ('booking_confirmation' in d.texting) dental.texting.booking_confirmation = d.texting.booking_confirmation === true;
  }

  if (d.visit_values != null) {
    const out = {};
    for (const k of VISIT_KINDS) {
      const v = d.visit_values?.[k];
      if (v == null || v === '') continue;
      const n = Number(v);
      if (!Number.isInteger(n) || n < 0 || n > 20000) errors.push('visit values must be whole dollars from 0 to 20,000');
      else out[k] = n;
    }
    dental.visit_values = out;
  }

  if (d.booking_rules != null) {
    const r = d.booking_rules || {};
    const out = { self_cancel: r.self_cancel === true, self_reschedule: r.self_reschedule === true };
    if (r.bookable_kinds != null) {
      if (!Array.isArray(r.bookable_kinds) || r.bookable_kinds.some((k) => !VISIT_KINDS.includes(k))) errors.push('bookable visit types are not valid');
      else out.bookable_kinds = [...new Set(r.bookable_kinds)];
    }
    if (r.change_min_hours != null && r.change_min_hours !== '') {
      const h = Number(r.change_min_hours);
      if (!Number.isInteger(h) || h < 0 || h > 168) errors.push('Notice needed must be 0 to 168 hours');
      else out.change_min_hours = h;
    }
    dental.booking_rules = out;
  }

  if (d.staff_transfer != null) {
    const enabled = d.staff_transfer.enabled === true;
    const num = d.staff_transfer.number ? toE164(d.staff_transfer.number) : null;
    if (d.staff_transfer.number && !num) errors.push('Front desk number must be a valid phone number');
    if (enabled && !num) errors.push('Enter a front desk number to connect callers to');
    dental.staff_transfer = { enabled, ...(num ? { number: num } : {}) };
  }

  // Pause Ava (src/voice/pause.js): which line it applies to. Off by default; Svaraa admins only (dashboard/api.js).
  if (d.pause != null) {
    const num = d.pause.ai_number ? toE164(d.pause.ai_number) : null;
    if (d.pause.ai_number && !num) errors.push('the AI line must be a valid phone number');
    if (d.pause.enabled === true && !num) errors.push('pausing needs the AI line\'s phone number');
    dental.pause = { enabled: d.pause.enabled === true, ...(num ? { ai_number: num } : {}) };
  }

  if (d.outreach != null) {
    const o = d.outreach || {};
    const out = {};
    for (const k of ['from_number', 'callback_number']) {
      if (!o[k]) continue;
      const num = toE164(o[k]);
      if (!num) errors.push(`outreach ${k.replace('_', ' ')} must be a valid phone number`); else out[k] = num;
    }
    const days = Array.isArray(o.holidays) ? o.holidays.map((x) => String(x).trim()).filter(Boolean) : [];
    if (days.some((x) => !/^\d{4}-\d{2}-\d{2}$/.test(x))) errors.push('outreach holidays must be YYYY-MM-DD');
    if (days.length > 40) errors.push('outreach holidays: 40 at most');
    out.holidays = days;
    // Per-office channel switches. Off by default; only Svaraa admins may change them (enforced in dashboard/api.js).
    if (o.channels != null) out.channels = { voice: o.channels.voice === true, sms: o.channels.sms === true };
    dental.outreach = out;
  }

  const value = { dental };
  if (body.timezone != null) {
    if (!validTimezone(body.timezone)) errors.push('The time zone is not valid. Use a name like America/New_York');
    else value.timezone = body.timezone;
  }
  if (body.business_hours != null) {
    const h = {};
    for (const day of DAYS) {
      const x = body.business_hours[day];
      if (!x || x.closed) { h[day] = { closed: true }; continue; }
      if (!HHMM.test(x.start || '') || !HHMM.test(x.end || '')) { errors.push(`${DAY_NAME[day]}: enter an opening and a closing time`); continue; }
      if (x.start >= x.end) { errors.push(`${DAY_NAME[day]}: closing time must be after opening time`); continue; }
      h[day] = { start: x.start, end: x.end };
    }
    value.business_hours = h;
  }
  return errors.length ? { ok: false, errors } : { ok: true, value };
}

/** The editable view of an office (from officeStore.getById). */
function settingsView(office) {
  const d = office.dental || {};
  const pickText = Object.fromEntries(Object.keys(TEXT).map((k) => [k, d[k] || '']));
  const pickLists = Object.fromEntries(Object.keys(LISTS).map((k) => [k, Array.isArray(d[k]) ? d[k] : []]));
  return {
    id: office.id, name: office.name, timezone: office.timezone, booking_mode: office.booking_mode,
    business_hours: office.business_hours || {},
    dental: { ...pickText, ...pickLists, recording_enabled: d.recording_enabled !== false, weekly_summary: d.weekly_summary === true, default_language: d.default_language || 'en',
      on_call: { enabled: !!d.on_call?.enabled, transfer_number: d.on_call?.transfer_number || '',
        mode: d.on_call?.mode === 'transfer' ? 'transfer' : 'callback', callback_minutes: d.on_call?.callback_minutes || 30 },
      staff_transfer: { enabled: !!d.staff_transfer?.enabled, number: d.staff_transfer?.number || d.office_transfer_number || '' },
      texting: { missed_call_textback: d.texting?.missed_call_textback === true, reminders: d.texting?.reminders === true, auto_reply: d.texting?.auto_reply === true,
        booking_confirmation: d.texting?.booking_confirmation === true },
      pause: { enabled: d.pause?.enabled === true, ai_number: d.pause?.ai_number || '' },
      visit_values: require('./revenue').visitValues(office),
      booking_rules: { bookable_kinds: Array.isArray(d.booking_rules?.bookable_kinds) ? d.booking_rules.bookable_kinds : (d.nexhealth?.appointment_types ? VISIT_KINDS.filter((k) => d.nexhealth.appointment_types[k]) : VISIT_KINDS),
        self_cancel: d.booking_rules?.self_cancel === true, self_reschedule: d.booking_rules?.self_reschedule === true,
        change_min_hours: d.booking_rules?.change_min_hours ?? 24 },
      outreach: { from_number: d.outreach?.from_number || '', callback_number: d.outreach?.callback_number || '', holidays: d.outreach?.holidays || [],
        channels: outreachChannels(office) } },
    estimated_tokens: estimateTokens(d, office.business_hours), token_budget: TOKEN_BUDGET
  };
}

/** Which outreach channels an office may use. Both off unless set on the office (DynamoDB ai_config.dental.outreach.channels). */
function outreachChannels(office) {
  const c = office?.dental?.outreach?.channels || {};
  return { voice: c.voice === true, sms: c.sms === true };
}

module.exports = { validateSettings, settingsView, estimateTokens, outreachChannels, TOKEN_BUDGET, VISIT_KINDS };
