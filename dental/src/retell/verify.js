/**
 * Verify Retell's X-Retell-Signature header without the retell-sdk dependency.
 *
 * Format (docs.retellai.com/features/secure-webhook):
 *   X-Retell-Signature: v=<unix ms>,d=<hex HMAC-SHA256(rawBody + v, RETELL_API_KEY)>
 * Reject if the timestamp is more than 5 minutes from now (replay protection).
 * Use the RAW request body string, never JSON.stringify(parsed).
 *
 * If Retell changes the scheme, swap this for `Retell.verify(rawBody, apiKey, sig)`
 * from the official SDK; the call sites don't change.
 */
const crypto = require('node:crypto');

const MAX_SKEW_MS = 5 * 60 * 1000;

function sign(rawBody, apiKey, timestampMs) {
  const d = crypto.createHmac('sha256', apiKey).update(rawBody + String(timestampMs)).digest('hex');
  return `v=${timestampMs},d=${d}`;
}

function verifyRetellSignature(rawBody, apiKey, header, now = Date.now()) {
  if (!apiKey || typeof header !== 'string') return false;
  const m = /^v=(\d+),d=([0-9a-f]+)$/i.exec(header.trim());
  if (!m) return false;
  const ts = Number(m[1]);
  if (!Number.isFinite(ts) || Math.abs(now - ts) > MAX_SKEW_MS) return false;
  const expected = crypto.createHmac('sha256', apiKey).update(rawBody + m[1]).digest('hex');
  const a = Buffer.from(expected, 'hex');
  const b = Buffer.from(m[2], 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

module.exports = { verifyRetellSignature, sign };
