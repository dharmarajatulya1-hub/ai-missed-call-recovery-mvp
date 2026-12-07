/**
 * Daily follow-up digest email, one per office.
 *
 * Email is less protected than the dashboard, so this carries the bare minimum:
 * caller FIRST NAME only, the last 4 digits of the phone, a time, and a coarse
 * reason category taken from the call's intent. It never includes the free-text
 * reason, summary or transcript. Everything else is behind the login link.
 */
const { zonedParts } = require('../lib/time');

const REASONS = { emergency: 'Urgent', new_patient: 'New patient', insurance: 'Insurance question', spam: 'Spam / robocall' };
const INK = '#1D1D1D';
const MUTED = '#6B6B6B';
const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ts = (c) => c.started_at || c.created_at || '';

function firstName(name) {
  const w = String(name || '').trim().split(/\s+/)[0] || '';
  return w.replace(/[^\p{L}'’-]/gu, '').slice(0, 24) || 'Caller';
}
function last4(phone) {
  const d = String(phone || '').replace(/\D/g, '');
  return d.length >= 4 ? d.slice(-4) : '';
}
function reasonOf(c) {
  if (c.emergency_tier) return 'Urgent';
  return REASONS[c.intent] || (c.outcome === 'abandoned' ? 'Hung up' : 'General question');
}
function whenOf(c, timeZone) {
  const t = ts(c); if (!t) return '';
  return new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(t));
}

/** Local calendar day (YYYY-MM-DD) in the office's timezone. */
function localDay(now, timeZone) {
  const p = zonedParts(now, timeZone || 'America/New_York');
  return `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
}

/** Returns { subject, html, text }, or null when no call needs a follow-up. */
function buildDigest({ office, calls, appUrl }) {
  const open = (calls || []).filter((c) => c.follow_up_status === 'open');
  if (!open.length) return null;
  const tz = office.timezone || 'America/New_York';
  const base = String(appUrl || '').replace(/\/$/, '');
  const rows = [...open]
    .sort((a, b) => (!!b.emergency_tier - !!a.emergency_tier) || (ts(a) < ts(b) ? -1 : ts(a) > ts(b) ? 1 : 0))
    .map((c) => ({
      urgent: !!c.emergency_tier,
      when: whenOf(c, tz),
      who: `${firstName(c.caller_name)}${last4(c.from_number) ? ` (…${last4(c.from_number)})` : ''}`,
      reason: reasonOf(c),
      link: `${base}#call=${encodeURIComponent(c.id)}`
    }));
  const n = rows.length;
  const subject = `${n} call${n === 1 ? '' : 's'} ${n === 1 ? 'needs' : 'need'} a follow-up · ${office.name}`;
  const urgentN = rows.filter((r) => r.urgent).length;
  const lead = `${n} call${n === 1 ? ' is' : 's are'} waiting for a follow-up${urgentN ? `, ${urgentN} urgent` : ''}.`;

  const text = [office.name, '', lead, '',
    ...rows.map((r) => `${r.urgent ? '[URGENT] ' : ''}${r.when} - ${r.who} - ${r.reason}\n  ${r.link}`), '',
    'Call details are only shown after you sign in.'].join('\n');

  const html = `<div style="font-family:${FONT};max-width:560px;margin:0 auto;padding:24px;background:#FFFFFF;color:${INK}">
  <p style="font-size:13px;color:${MUTED};margin:0 0 8px">${esc(office.name)}</p>
  <h1 style="font-size:20px;line-height:1.3;margin:0 0 8px;color:${INK}">${esc(lead)}</h1>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin:16px 0">
${rows.map((r) => `    <tr><td style="padding:12px 0;border-top:1px solid #E5E5E5;font-size:15px;line-height:1.4;color:${INK}">
      <div style="font-size:13px;color:${MUTED}">${esc(r.when)}</div>
      <div><strong>${esc(r.who)}</strong>${r.urgent ? ' <span style="color:#B42318;font-weight:600">Urgent</span>' : ''}</div>
      <div>${esc(r.reason)} &middot; <a href="${esc(r.link)}" style="color:${INK};text-decoration:underline">Open</a></div>
    </td></tr>`).join('\n')}
  </table>
  <p style="font-size:12px;color:${MUTED};margin:16px 0 0">For patient privacy, call details are only shown after you sign in.</p>
</div>`;
  return { subject, html, text };
}

/**
 * Send one digest per office, at most once per office per local day.
 * deps: { officeStore, phi, alerter, env }.  Returns [{ office_id, sent, open }] (no PHI).
 * Recipient: office.alert_email, only when office.alerts_enabled (same as the urgent-call alerter).
 */
async function sendDigests({ deps, now = new Date() }) {
  const { officeStore, phi, alerter, env = {} } = deps;
  if (!alerter?.sendDigest) throw new Error('digest: no email sender configured');
  if (!phi.digestSentOn || !phi.markDigestSent) throw new Error('digest: PHI store has no digest state');
  const appUrl = `${String(env.DASHBOARD_URL || '').replace(/\/$/, '')}/app`;
  const summary = [];
  for (const { id } of await officeStore.listDental()) {
    const out = { office_id: id, sent: false, open: 0 };
    summary.push(out);
    try {
      const office = await officeStore.getById(id);
      if (!office || !office.active || !office.alerts_enabled || !office.alert_email) continue;
      const day = localDay(now, office.timezone);
      if ((await phi.digestSentOn(id)) === day) continue;
      const calls = await phi.listCalls([id], { status: 'open', limit: 200 });
      out.open = calls.length;
      const digest = buildDigest({ office, calls, appUrl });
      if (!digest) continue;
      await alerter.sendDigest(office, digest);
      await phi.markDigestSent(id, day);
      out.sent = true;
    } catch (e) {
      out.error = e.code || e.name || 'error';
      require('../lib/log').warn('digest failed', { office_id: id, error_code: out.error });
    }
  }
  return summary;
}

module.exports = { buildDigest, sendDigests, localDay };
