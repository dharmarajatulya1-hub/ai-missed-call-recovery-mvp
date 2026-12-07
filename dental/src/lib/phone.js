// North American numbers: area code and exchange can't start with 0 or 1
// (so "000 123 4567", a made-up number a caller might read out, is rejected).
const NANP = /^\+1[2-9]\d{2}[2-9]\d{6}$/;

/** Normalize a US-centric phone number to E.164, or null if it isn't a real-looking number. */
function toE164(raw) {
  if (!raw) return null;
  const cleaned = String(raw).replace(/[^\d+]/g, '');
  const digits = cleaned.replace(/\D/g, '');
  let e164 = null;
  if (/^\+[1-9]\d{6,14}$/.test(cleaned)) e164 = cleaned;
  else if (digits.length === 10) e164 = `+1${digits}`;
  else if (digits.length === 11 && digits.startsWith('1')) e164 = `+${digits}`;
  if (!e164) return null;
  if (e164.startsWith('+1') && !NANP.test(e164)) return null;
  return e164;
}
module.exports = { toE164 };
