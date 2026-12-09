/** Time helpers. All office times are wall-clock in the office's IANA timezone. */

const DAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const DAY_NAMES = { mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday', sun: 'Sunday' };

/** Parts of `date` as seen in `timeZone`: { y, m, d, hh, mm, dow } (dow = 'mon'...). */
function zonedParts(date, timeZone) {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short'
  });
  const p = Object.fromEntries(fmt.formatToParts(date).map((x) => [x.type, x.value]));
  return {
    y: +p.year, m: +p.month, d: +p.day, hh: +p.hour, mm: +p.minute,
    dow: p.weekday.toLowerCase().slice(0, 3)
  };
}

function toMinutes(hhmm) {
  const [h, m] = String(hhmm).split(':').map(Number);
  return h * 60 + (m || 0);
}

/** Is the office open at `date`? businessHours = { mon: {start:'09:00', end:'17:00'} | {closed:true}, ... } */
function isOpen(businessHours, timeZone, date = new Date()) {
  const p = zonedParts(date, timeZone);
  const today = businessHours?.[p.dow];
  if (!today || today.closed) return false;
  const now = p.hh * 60 + p.mm;
  return now >= toMinutes(today.start) && now < toMinutes(today.end);
}

function to12h(hhmm) {
  const mins = toMinutes(hhmm);
  const h = Math.floor(mins / 60); const m = mins % 60;
  const suffix = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return m ? `${h12}:${String(m).padStart(2, '0')} ${suffix}` : `${h12} ${suffix}`;
}

function formatWeeklyHours(businessHours) {
  if (!businessHours) return 'Not provided';
  return ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((k) => {
    const h = businessHours[k];
    if (!h || h.closed) return `${DAY_NAMES[k]} closed`;
    return `${DAY_NAMES[k]} ${to12h(h.start)}–${to12h(h.end)}`;
  }).join('; ');
}

function formatLocalDateTime(date, timeZone) {
  return date.toLocaleString('en-US', {
    timeZone, weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit'
  });
}

/** YYYY-MM-DD of `date` in `timeZone`. */
function localDate(date, timeZone) {
  const p = zonedParts(date, timeZone);
  return `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
}

/** UTC Date for wall-clock `YYYY-MM-DD` + `HH:MM` in `timeZone`. */
function zonedTimeToUtc(dateStr, hhmm, timeZone) {
  const [y, mo, d] = dateStr.split('-').map(Number);
  const [h, mi] = hhmm.split(':').map(Number);
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const p = zonedParts(new Date(guess), timeZone);
  const asIfUtc = Date.UTC(p.y, p.m - 1, p.d, p.hh, p.mm);
  return new Date(guess - (asIfUtc - guess));
}

/**
 * Two pairs of concrete half-day windows to offer a caller, e.g.
 * { first: 'Monday morning or Wednesday morning', second: 'Tuesday afternoon or Thursday afternoon' }.
 * Dentists want the AI to offer two options ("Does Monday morning or Wednesday morning work?")
 * rather than ask callers when they're free. Built from the office hours only (no schedule
 * access), from tomorrow through the next 6 days (so each day name is unambiguous), with a day's gap between the two
 * options where possible. Morning = the office opens before noon; afternoon = it's open past 1 PM.
 */
function suggestedWindows(businessHours, timeZone, now = new Date()) {
  const days = [];
  for (let i = 1; i <= 6 && businessHours; i++) {
    const dow = zonedParts(new Date(now.getTime() + i * 86400000), timeZone).dow;
    const h = businessHours[dow];
    if (!h || h.closed || !h.start || !h.end) continue;
    days.push({ i, name: DAY_NAMES[dow], am: toMinutes(h.start) < 12 * 60, pm: toMinutes(h.end) > 13 * 60 });
  }
  const pair = (part, skip = new Set()) => {
    const ok = days.filter((d) => d[part] && !skip.has(d.i));
    if (!ok.length) return null;
    const a = ok[0];
    const b = ok.find((d) => d.i >= a.i + 2 && d.name !== a.name) || ok.find((d) => d.i > a.i && d.name !== a.name);
    if (!b) return null;
    const label = part === 'am' ? 'morning' : 'afternoon';
    return { text: `${a.name} ${label} or ${b.name} ${label}`, used: [a.i, b.i] };
  };
  const first = pair('am') || pair('pm');
  if (!first) return { first: '', second: '' };
  const pmFirst = first.text.endsWith('afternoon');
  const second = pmFirst ? pair('am', new Set(first.used)) || pair('pm', new Set(first.used)) : pair('pm', new Set(first.used)) || pair('am', new Set(first.used));
  return { first: first.text, second: second ? second.text : '' };
}

module.exports = { suggestedWindows, zonedTimeToUtc, DAY_KEYS, zonedParts, isOpen, formatWeeklyHours, formatLocalDateTime, localDate, toMinutes, to12h };
