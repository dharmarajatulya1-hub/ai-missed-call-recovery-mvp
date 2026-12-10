/**
 * Weekly summary email, one per office. SWITCHED OFF by default, at two levels:
 *   1. env ENABLE_WEEKLY_SUMMARY=1 (not set anywhere; no schedule is created for it), and
 *   2. the office's own switch, settings dental.weekly_summary === true (defaults to off).
 * Plus the same recipient rules as the daily digest: office.alerts_enabled and office.alert_email.
 *
 * PHI-free: counts and estimated dollars only. No names, phone numbers, reasons, summaries
 * or call links. Everything else is behind the login link.
 *
 * Run by the Lambda with constant input {"job":"weekly_summary"}; at most once per office per week.
 */
const { computeRevenue } = require('../dashboard/revenue');
const { localDay } = require('./digest');

const INK = '#1D1D1D';
const MUTED = '#6B6B6B';
const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (n) => '$' + Math.round(n).toLocaleString('en-US');
const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;

/** Monday (YYYY-MM-DD) of the office-local week containing `now`: the once-a-week key. */
function weekKey(now, timeZone) {
  const day = localDay(now, timeZone);
  const d = new Date(day + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

/**
 * office: { name, ai name in dental.ai_name }. totals: computeRevenue(...).totals for 7 days.
 * prev: the same for the 7 days before (or null). open: calls still waiting on the team.
 * Returns { subject, html, text }.
 */
function buildWeekly({ office, totals, prev, open, appUrl }) {
  const ai = office?.dental?.ai_name || 'Your AI receptionist';
  const t = totals;
  const lead = t.calls
    ? `${ai} answered ${plural(t.calls, 'call')} this week${t.after_hours ? `, ${t.after_hours} after hours` : ''}${t.won ? `, and ${plural(t.won, 'visit')} got booked (about ${money(t.estimated_value)})` : ''}.`
    : `No calls came in this week.`;
  const delta = (k) => (prev && prev[k] != null && t[k] !== prev[k] ? ` (${t[k] > prev[k] ? '+' : ''}${t[k] - prev[k]} vs last week)` : '');
  const rows = [
    ['Calls answered', `${t.calls}${delta('calls')}`],
    ['After hours', `${t.after_hours}${delta('after_hours')}`],
    ['Visits booked', `${t.won}${delta('won')}`],
    ['New patients', `${t.new_patients}${delta('new_patients')}`],
    ['Estimated value', money(t.estimated_value)],
    ['Still waiting on your team', String(open)]
  ];
  const subject = `Your week with ${ai} · ${office.name}`;
  const link = `${String(appUrl || '').replace(/\/$/, '')}#today`;
  const text = [office.name, '', lead, '', ...rows.map(([k, v]) => `${k}: ${v}`), '',
    `Open your dashboard: ${link}`, '', 'Dollar amounts are estimates from your visit values. Call details are only shown after you sign in.',
    'To stop these emails, turn off "Weekly summary email" in Settings.'].join('\n');
  const html = `<div style="font-family:${FONT};max-width:560px;margin:0 auto;padding:24px;background:#FFFFFF;color:${INK}">
  <p style="font-size:13px;color:${MUTED};margin:0 0 8px">${esc(office.name)} &middot; weekly summary</p>
  <h1 style="font-size:20px;line-height:1.3;margin:0 0 16px;color:${INK}">${esc(lead)}</h1>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin:0 0 16px">
${rows.map(([k, v]) => `    <tr><td style="padding:10px 0;border-top:1px solid #E5E5E5;font-size:14px;color:${MUTED}">${esc(k)}</td><td style="padding:10px 0;border-top:1px solid #E5E5E5;font-size:15px;font-weight:600;text-align:right;color:${INK}">${esc(v)}</td></tr>`).join('\n')}
  </table>
  <p style="margin:0 0 16px"><a href="${esc(link)}" style="color:${INK};text-decoration:underline">Open your dashboard</a></p>
  <p style="font-size:12px;color:${MUTED};margin:0">Dollar amounts are estimates from your visit values. For patient privacy, call details are only shown after you sign in. To stop these emails, turn off &ldquo;Weekly summary email&rdquo; in Settings.</p>
</div>`;
  return { subject, html, text };
}

/**
 * deps: { officeStore, phi, alerter, env }. Returns [{ office_id, sent, skipped? }] (no PHI).
 * Does nothing at all unless env.ENABLE_WEEKLY_SUMMARY === '1'.
 */
async function sendWeeklySummaries({ deps, now = new Date() }) {
  const { officeStore, phi, alerter, env = {} } = deps;
  if (env.ENABLE_WEEKLY_SUMMARY !== '1') return { skipped: 'ENABLE_WEEKLY_SUMMARY is off' };
  if (!alerter?.sendDigest) throw new Error('weekly: no email sender configured');
  if (!phi.digestSentOn || !phi.markDigestSent) throw new Error('weekly: PHI store has no send state');
  const appUrl = `${String(env.DASHBOARD_URL || '').replace(/\/$/, '')}/app`;
  const out = [];
  for (const { id } of await officeStore.listDental()) {
    const r = { office_id: id, sent: false };
    out.push(r);
    try {
      const office = await officeStore.getById(id);
      if (!office || !office.active) { r.skipped = 'inactive'; continue; }
      if (office.dental?.weekly_summary !== true) { r.skipped = 'office switch off'; continue; }
      if (!office.alerts_enabled || !office.alert_email) { r.skipped = 'no alert email'; continue; }
      const key = `weekly:${id}`;
      const week = weekKey(now, office.timezone);
      if ((await phi.digestSentOn(key)) === week) { r.skipped = 'already sent this week'; continue; }
      const since = new Date(now.getTime() - 14 * 864e5).toISOString();
      const calls = [];
      let before;
      for (let page = 0; page < 10; page++) {
        const got = await phi.listCalls([id], { limit: 500, before });
        calls.push(...got.filter((c) => (c.started_at || '') >= since));
        if (got.length < 500 || (got.at(-1)?.started_at || '') < since) break;
        before = got.at(-1).started_at;
      }
      const offices = { [id]: office };
      const totals = computeRevenue(calls, offices, { now, days: 7 }).totals;
      const prevAll = computeRevenue(calls, offices, { now, days: 14 }).totals;
      const prev = Object.fromEntries(Object.entries(prevAll).map(([k, v]) => [k, v - totals[k]]));
      const open = (await phi.listCalls([id], { status: 'open', limit: 200 })).length;
      await alerter.sendDigest(office, buildWeekly({ office, totals, prev, open, appUrl }));
      await phi.markDigestSent(key, week);
      r.sent = true;
    } catch (e) {
      r.error = e.code || e.name || 'error';
      require('../lib/log').warn('weekly summary failed', { office_id: id, error_code: r.error });
    }
  }
  return out;
}

module.exports = { buildWeekly, sendWeeklySummaries, weekKey };
