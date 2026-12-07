/**
 * "New call" email alert for the office. Carries NO patient details: no caller
 * name, number, reason or summary. Only the office name and a link that requires
 * login (+ MFA) to the dashboard. That keeps the email outside HIPAA scope, so it
 * can go through the existing Resend account (no BAA) via raw fetch, like the
 * rest of Svaraa. Amazon SES under the AWS BAA is the drop-in alternative.
 *
 * Env: RESEND_API_KEY, EMAIL_FROM (verified send.svaraa.co sender), DASHBOARD_URL
 */
function alertEmail(office, { callLogId, urgent }, appUrl) {
  const link = `${appUrl.replace(/\/$/, '')}/app#call=${encodeURIComponent(callLogId)}`;
  const subject = urgent ? `Urgent call for ${office.name}` : `New call for ${office.name}`;
  const lead = urgent ? 'An urgent call came in and needs follow-up.' : 'A new call came in.';
  const text = `${lead}\n\nView it in Svaraa: ${link}\n\nFor patient privacy, call details are only shown after you sign in.`;
  const html = `<div style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;max-width:480px;margin:auto;padding:24px;color:#1f2937">
  <p style="font-size:13px;color:#6b7280;margin:0 0 8px">${escapeHtml(office.name)}</p>
  <h1 style="font-size:20px;margin:0 0 16px">${urgent ? 'Urgent call' : 'New call'}</h1>
  <p style="margin:0 0 20px">${lead}</p>
  <a href="${link}" style="display:inline-block;background:#0f766e;color:#fff;text-decoration:none;padding:10px 18px;border-radius:8px;font-weight:600">View in Svaraa</a>
  <p style="font-size:12px;color:#6b7280;margin:24px 0 0">For patient privacy, call details are only shown after you sign in.</p>
</div>`;
  return { subject, text, html };
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function createResendAlerter({ apiKey, from, appUrl, fetchImpl = globalThis.fetch }) {
  return {
    async callAlert(office, evt) {
      if (!office.alert_email) return false;
      const { subject, text, html } = alertEmail(office, evt, appUrl);
      const res = await fetchImpl('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({ from, to: [office.alert_email], subject, text, html })
      });
      if (!res.ok) throw new Error(`resend ${res.status}`);
      return true;
    },
    /** Daily digest ({ subject, text, html } from notify/digest.js) to the office's alert address. */
    async sendDigest(office, { subject, text, html }) {
      if (!office.alert_email) return false;
      const res = await fetchImpl('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({ from, to: [office.alert_email], subject, text, html })
      });
      if (!res.ok) throw new Error(`resend ${res.status}`);
      return true;
    }
  };
}

module.exports = { createResendAlerter, alertEmail };
