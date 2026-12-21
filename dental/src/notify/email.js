/**
 * "New call" email alert for the office. Carries NO patient details: no caller name, number,
 * free-text reason, summary or transcript. It does carry the call's category (a fixed list: new
 * patient booking, reschedule, emergency, billing...), whether it was urgent, what happened
 * (booked by the AI, needs a call back...), time, length, line and how many calls are waiting,
 * so the team can decide what to do before signing in. Details stay behind sign-in (+ MFA).
 * Kept PHI-free so it can go through Resend (no BAA); Amazon SES under the AWS BAA is the alternative.
 *
 * Env: RESEND_API_KEY, EMAIL_FROM (verified send.svaraa.co sender), DASHBOARD_URL
 */
const CATEGORY = {
  new_patient: 'New patient booking', existing_booking: 'Existing patient booking', reschedule_cancel: 'Reschedule or cancel',
  emergency: 'Emergency', billing: 'Billing question', insurance: 'Insurance question', records: 'Records request',
  hours_location: 'Hours or directions', general_question: 'General question', spam: 'Spam or robocall', other: 'Other'
};
const RESULT = {
  booked: ['Booked by the AI', 'done'], rescheduled: ['Rescheduled by the AI', 'done'], cancelled: ['Cancelled by the AI', 'done'],
  requested: ['Visit request: please confirm', 'act'], pending_confirmation: ['Visit request: please confirm', 'act'],
  failed: ['Booking failed: please call back', 'act'], needs_review: ['Needs a call back', 'act'], message_taken: ['Message taken: please call back', 'act'],
  callback_requested: ['Wants a call back', 'act'], transferred: ['Transferred to the team', 'done'], advised_er: ['Advised to go to the ER', 'act'],
  abandoned: ['Hung up before the AI could help', 'act']
};

function callFacts(call = {}, tz = 'America/New_York') {
  const category = CATEGORY[call.intent] || (call.intent ? 'Other' : 'Call');
  const open = call.follow_up_status === 'open';
  const [result, kind] = RESULT[call.outcome] || (open ? ['Needs a call back', 'act'] : ['Handled by the AI', 'done']);
  const when = call.started_at ? new Date(call.started_at) : null;
  const time = when ? when.toLocaleTimeString('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' }) : '';
  const day = when ? when.toLocaleDateString('en-US', { timeZone: tz, weekday: 'short', month: 'short', day: 'numeric' }) : '';
  const secs = Number(call.duration_seconds);
  const length = Number.isFinite(secs) && secs > 0 ? (secs < 60 ? `${Math.round(secs)} sec` : `${Math.floor(secs / 60)} min ${Math.round(secs % 60)} sec`) : '';
  return { category, result, needsAction: kind === 'act' || open, time, day, length,
    language: call.language && call.language !== 'en' ? ({ es: 'Spanish' }[call.language] || call.language.toUpperCase()) : '' };
}

function alertEmail(office, { callLogId, urgent, call, waiting }, appUrl) {
  const link = `${appUrl.replace(/\/$/, '')}/app#calls/${encodeURIComponent(callLogId)}`;
  const f = callFacts(call || {}, office.timezone || 'America/New_York');
  const head = urgent ? 'Urgent' : f.needsAction ? 'Needs call back' : f.result;
  const subject = `${head}: ${f.category.toLowerCase()}${f.time ? `, ${f.time}` : ''}`;
  const rows = [
    ['Office', office.name], ['When', [f.day, f.time].filter(Boolean).join(', ')], ['Type', f.category], ['Urgent', urgent ? 'Yes' : 'No'],
    ['Result', f.result], ['Length', f.length], ['Language', f.language],
    ['Waiting on the team', typeof waiting === 'number' ? `${waiting} call${waiting === 1 ? '' : 's'}` : '']
  ].filter(([, v]) => v);
  const lead = urgent ? 'An urgent call came in. Please check it now.' : f.needsAction ? 'A call needs someone from the team.' : 'The AI handled this call. Nothing to do unless you want to review it.';
  const text = `${lead}\n\n${rows.map(([k, v]) => `${k}: ${v}`).join('\n')}\n\nOpen the call in Svaraa: ${link}\n\nFor patient privacy, names, numbers and what was said are only shown after you sign in.`;
  const color = urgent ? '#b91c1c' : f.needsAction ? '#b45309' : '#0f766e';
  const html = `<div style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;max-width:520px;margin:auto;padding:24px;color:#1f2937">
  <p style="font-size:13px;color:#6b7280;margin:0 0 8px">${escapeHtml(office.name)}</p>
  <h1 style="font-size:20px;margin:0 0 6px;color:${color}">${escapeHtml(head)}</h1>
  <p style="margin:0 0 18px">${escapeHtml(lead)}</p>
  <table style="border-collapse:collapse;width:100%;font-size:14px;margin:0 0 20px">${rows.map(([k, v]) =>
    `<tr><td style="padding:6px 12px 6px 0;color:#6b7280;white-space:nowrap;border-top:1px solid #e5e7eb">${escapeHtml(k)}</td><td style="padding:6px 0;border-top:1px solid #e5e7eb;font-weight:600">${escapeHtml(v)}</td></tr>`).join('')}</table>
  <a href="${link}" style="display:inline-block;background:#1f4fd1;color:#fff;text-decoration:none;padding:10px 18px;border-radius:8px;font-weight:600">Open the call</a>
  <p style="font-size:12px;color:#6b7280;margin:24px 0 0">For patient privacy, names, numbers and what was said are only shown after you sign in.</p>
</div>`;
  return { subject, text, html };
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function createResendAlerter({ apiKey, from, appUrl, fetchImpl = globalThis.fetch }) {
  return {
    async callAlert(office, evt) {
      const to = evt?.to || office.alert_email;
      if (!to) return false;
      const { subject, text, html } = alertEmail(office, evt, appUrl);
      const res = await fetchImpl('https://api.resend.com/emails', {
        method: 'POST', signal: AbortSignal.timeout(8000),
        headers: { Authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({ from, to: [to], subject, text, html })
      });
      if (!res.ok) throw new Error(`resend ${res.status}`);
      return true;
    },
    /** Daily digest ({ subject, text, html } from notify/digest.js) to the office's alert address. */
    async sendDigest(office, { subject, text, html }) {
      if (!office.alert_email) return false;
      const res = await fetchImpl('https://api.resend.com/emails', {
        method: 'POST', signal: AbortSignal.timeout(8000),
        headers: { Authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({ from, to: [office.alert_email], subject, text, html })
      });
      if (!res.ok) throw new Error(`resend ${res.status}`);
      return true;
    }
  };
}

module.exports = { createResendAlerter, alertEmail, callFacts };
