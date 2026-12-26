/**
 * Command Center and Reports numbers for one office and one date range, with the same-length period before it.
 * PHI-free: works on call-list columns only (direction, start time, outcome, follow-up status, reason label,
 * intent, emergency tier, language, sentiment, duration). Never names or phone numbers.
 *
 * Ranges are in the office's time zone:
 *   today      local midnight → now          before: yesterday midnight → same time yesterday
 *   yesterday  yesterday midnight → midnight before: the day before
 *   7d / 30d   the last N office days, today included   before: the N days before those, up to the same time of day
 * Short ranges are bucketed by hour, long ones by day (for sparklines and the calls-per-day chart).
 */
const { isOpen, localDate, zonedTimeToUtc, zonedParts } = require('../lib/time');
const { kindOf, visitValues } = require('./revenue');

const RANGES = ['today', 'yesterday', '7d', '30d'];
const DAY = 86400000;
const TRANSFERRED = ['transferred', 'warm_transfer'];
const REQUESTED = ['requested', 'pending_confirmation', 'needs_review', 'callback_requested'];
const METRICS = ['calls', 'answered_by_ai', 'to_team', 'hung_up', 'booked', 'moved', 'cancelled', 'value'];
const DOW = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const BANDS = [[0, 8], [8, 10], [10, 12], [12, 14], [14, 16], [16, 18], [18, 24]];

function windows(range, now, tz) {
  if (range === 'today' || range === 'yesterday') {
    const midnight = zonedTimeToUtc(localDate(now, tz), '00:00', tz).getTime();
    if (range === 'today') return { start: midnight, end: now.getTime(), prevStart: midnight - DAY, prevEnd: now.getTime() - DAY, bucket: 'hour' };
    return { start: midnight - DAY, end: midnight, prevStart: midnight - 2 * DAY, prevEnd: midnight - DAY, bucket: 'hour' };
  }
  const days = range === '30d' ? 30 : 7;
  // Midday keeps the day count right across a clock change.
  const noon = zonedTimeToUtc(localDate(now, tz), '12:00', tz).getTime();
  const midnight = (back) => zonedTimeToUtc(localDate(new Date(noon - back * DAY), tz), '00:00', tz).getTime();
  const dates = (back) => Array.from({ length: days }, (_, i) => localDate(new Date(noon - (back - i) * DAY), tz));
  return { start: midnight(days - 1), end: now.getTime(), prevStart: midnight(2 * days - 1), prevEnd: now.getTime() - days * DAY, bucket: 'day', days, dates: dates(days - 1), prevDates: dates(2 * days - 1) };
}

const isBooked = (c) => c.outcome === 'booked' || c.follow_up_status === 'booked';
const isUrgent = (c) => !!c.emergency_tier || c.intent === 'emergency';
const isNew = (c) => c.intent === 'new_patient' || /^new patient/i.test(c.reason || '');

/** Rang the office while the AI was paused and nobody picked up (voice/calls.js): missed by the team, not hung up on the AI. */
const missedWhilePaused = (c) => c.outcome === 'abandoned' && String(c.retell_call_id || '').startsWith('twilio_');

/** What a call needed in the end, in four plain groups (the donut). */
function resolution(c) {
  if (missedWhilePaused(c)) return c.follow_up_status === 'open' ? 'needs_call_back' : 'team';
  if (c.outcome === 'abandoned') return 'hung_up';
  if (c.follow_up_status === 'open') return 'needs_call_back';
  if (TRANSFERRED.includes(c.outcome) || ['booked', 'called_back', 'closed'].includes(c.follow_up_status) && c.outcome !== 'booked') return 'team';
  return 'ai';
}

/** What the caller wanted (the "What patients called about" bars). One call can count once. */
function topic(c) {
  if (isUrgent(c)) return 'urgent';
  if (c.intent === 'spam') return 'spam';
  if (c.outcome === 'rescheduled' || c.outcome === 'cancelled' || c.intent === 'reschedule_cancel') return 'change_visit';
  if (isBooked(c) || REQUESTED.includes(c.outcome) || /^(new|existing) patient:/i.test(c.reason || '')) return isNew(c) ? 'new_patient_visit' : 'book_visit';
  if (c.intent === 'insurance' || /insurance/i.test(c.reason || '')) return 'insurance';
  if (c.outcome === 'message_taken') return 'message';
  if (c.outcome === 'abandoned') return 'hung_up';
  if (['voicemail', 'no_answer', 'opted_out'].includes(c.outcome)) return 'not_reached';
  return 'question';
}

function emptyTotals() { return Object.fromEntries(METRICS.map((m) => [m, 0])); }

function tally(t, c, values) {
  t.calls++;
  const inbound = c.direction !== 'outbound';
  if (c.outcome === 'abandoned' && !missedWhilePaused(c)) t.hung_up++;
  else if (missedWhilePaused(c) || TRANSFERRED.includes(c.outcome)) t.to_team++;
  else if (inbound) t.answered_by_ai++;
  if (isBooked(c)) { t.booked++; t.value += values[kindOf(c)] || 0; }
  if (c.outcome === 'rescheduled') t.moved++;
  if (c.outcome === 'cancelled') t.cancelled++;
}

/**
 * calls: call-list rows for this office (any age; the window filter is applied here).
 * Returns { range, from, to, prev_from, prev_to, bucket, now, prev, series, by_hour, resolution, topics, visits,
 *           value, heat, funnel, quality, values }.
 */
function computeOverview(calls, office, { now = new Date(), range = '7d' } = {}) {
  if (!RANGES.includes(range)) range = '7d';
  const tz = office.timezone || 'America/New_York';
  const w = windows(range, now, tz);
  const values = visitValues(office);
  const cur = []; const prev = [];
  for (const c of calls) {
    if (!c.started_at || c.direction === 'sms') continue; // a text thread is not a call
    const t = Date.parse(c.started_at);
    if (t >= w.start && t < w.end) cur.push(c);
    else if (t >= w.prevStart && t < w.prevEnd) prev.push(c);
  }
  const nowT = emptyTotals(); const prevT = emptyTotals();
  for (const c of cur) tally(nowT, c, values);
  for (const c of prev) tally(prevT, c, values);

  // Sparklines and calls per day: one bucket per hour (short ranges) or per day.
  const n = w.bucket === 'hour' ? 24 : w.days;
  const bucketOf = (t, dates) => (w.bucket === 'hour' ? zonedParts(new Date(t), tz).hh : dates.indexOf(localDate(new Date(t), tz)));
  const series = Object.fromEntries(METRICS.map((m) => [m, Array(n).fill(0)]));
  const prevCalls = Array(n).fill(0);
  for (const c of cur) {
    const i = bucketOf(Date.parse(c.started_at), w.dates); if (i < 0 || i >= n) continue;
    const one = emptyTotals(); tally(one, c, values);
    for (const m of METRICS) series[m][i] += one[m];
  }
  for (const c of prev) { const i = bucketOf(Date.parse(c.started_at), w.prevDates); if (i >= 0 && i < n) prevCalls[i]++; }
  const labels = w.bucket === 'hour' ? Array.from({ length: n }, (_, i) => i) : w.dates;

  // Calls by hour of day (office time), split two ways.
  const by_hour = Array.from({ length: 24 }, (_, h) => ({ hour: h, inbound: 0, outbound: 0, ai: 0, team: 0, hung_up: 0 }));
  const heat = DOW.map(() => BANDS.map(() => 0));
  const res = { ai: 0, team: 0, needs_call_back: 0, hung_up: 0 };
  const topics = {};
  // Per reason: calls, how many ended with a visit booked, and calls in the period before. Same split for open and closed hours.
  const topicDetail = {}; const detail = (t) => (topicDetail[t] ||= { n: 0, booked: 0, prev: 0 });
  const hours = { open: { n: 0, booked: 0 }, closed: { n: 0, booked: 0 } };
  const visits = { booked: 0, requested_open: 0, moved: 0, cancelled: 0, booked_by_ai: 0, booked_by_team: 0 };
  const value = { total: 0, after_hours: { n: 0, value: 0 }, by_ava_open_hours: { n: 0, value: 0 }, by_team: { n: 0, value: 0 },
    from_outreach: { n: 0, value: 0 }, waiting: { n: 0, value: 0 } };
  const quality = { durations: [], languages: {}, sentiment: { positive: 0, neutral: 0, negative: 0 }, after_hours: 0, urgent: 0, new_patients: 0 };
  const funnel = { calls: cur.length, answered: 0, ai_alone: 0, visit: 0 };

  for (const c of cur) {
    const d = new Date(c.started_at); const p = zonedParts(d, tz);
    const h = by_hour[p.hh];
    if (c.direction === 'outbound') h.outbound++; else h.inbound++;
    const r = resolution(c); res[r]++;
    if (r === 'hung_up') h.hung_up++; else if (r === 'team' || missedWhilePaused(c)) h.team++; else h.ai++;
    const di = DOW.indexOf(p.dow); const bi = BANDS.findIndex(([a, b]) => p.hh >= a && p.hh < b);
    if (di >= 0 && bi >= 0) heat[di][bi]++;
    const tp = topic(c); topics[tp] = (topics[tp] || 0) + 1;
    detail(tp).n++; if (isBooked(c)) detail(tp).booked++;

    const closed = office.business_hours ? !isOpen(office.business_hours, tz, d) : (p.hh < 8 || p.hh >= 18 || p.dow === 'sat' || p.dow === 'sun');
    if (closed && c.direction !== 'outbound') quality.after_hours++;
    if (c.direction !== 'outbound') { const side = closed ? hours.closed : hours.open; side.n++; if (isBooked(c)) side.booked++; }
    if (isUrgent(c)) quality.urgent++;
    if (isNew(c)) quality.new_patients++;
    if (c.duration_seconds) quality.durations.push(Number(c.duration_seconds));
    if (c.language) quality.languages[c.language] = (quality.languages[c.language] || 0) + 1;
    if (c.sentiment && c.sentiment in quality.sentiment) quality.sentiment[c.sentiment]++;

    const v = values[kindOf(c)] || 0;
    if (isBooked(c)) {
      visits.booked++; value.total += v;
      if (c.outcome === 'booked') visits.booked_by_ai++; else visits.booked_by_team++;
      const bucket = c.direction === 'outbound' ? value.from_outreach : c.outcome !== 'booked' ? value.by_team : closed ? value.after_hours : value.by_ava_open_hours;
      bucket.n++; bucket.value += v;
    } else if (REQUESTED.includes(c.outcome) && c.follow_up_status === 'open') {
      visits.requested_open++; value.waiting.n++; value.waiting.value += v;
    }
    if (c.outcome === 'rescheduled') visits.moved++;
    if (c.outcome === 'cancelled') visits.cancelled++;

    if (c.outcome !== 'abandoned') funnel.answered++;
    if (r === 'ai') funnel.ai_alone++;
    if (isBooked(c) || c.outcome === 'rescheduled' || REQUESTED.includes(c.outcome)) funnel.visit++;
  }
  const durs = quality.durations;
  const prevRes = { ai: 0, team: 0, needs_call_back: 0, hung_up: 0 };
  for (const c of prev) { prevRes[resolution(c)]++; detail(topic(c)).prev++; }

  return {
    range, bucket: w.bucket, labels,
    from: new Date(w.start).toISOString(), to: new Date(w.end).toISOString(),
    prev_from: new Date(w.prevStart).toISOString(), prev_to: new Date(w.prevEnd).toISOString(),
    now: nowT, prev: prevT, series, prev_calls: prevCalls,
    by_hour, resolution: res, prev_resolution: prevRes, topics, topic_detail: topicDetail, hours, visits, value, funnel,
    heat: { days: DOW, bands: BANDS.map(([a, b]) => [a, b]), grid: heat },
    quality: { avg_seconds: durs.length ? Math.round(durs.reduce((s, x) => s + x, 0) / durs.length) : null,
      languages: quality.languages, sentiment: quality.sentiment, after_hours: quality.after_hours, urgent: quality.urgent, new_patients: quality.new_patients },
    values, estimate: true, timezone: tz
  };
}

module.exports = { computeOverview, windows, resolution, topic, RANGES };
