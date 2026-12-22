/**
 * PHI-safe logging. Request bodies, transcripts, names, DOBs and phone numbers
 * must never reach stdout (CloudWatch / Vercel logs are not where PHI lives).
 * Log only event types, opaque ids and outcomes. Phone numbers are masked.
 */

function maskPhone(p) {
  if (!p) return p;
  const s = String(p);
  return s.length > 4 ? `***${s.slice(-4)}` : '***';
}

const SAFE_KEYS = new Set(['event', 'call_id', 'agent_id', 'office_id', 'tool', 'status', 'outcome', 'tier', 'match', 'route', 'ms', 'count', 'reason', 'error_code']);

function log(level, msg, fields = {}) {
  const safe = {};
  for (const [k, v] of Object.entries(fields)) {
    if (k === 'call_id') safe[k] = String(v ?? '').replace(/^(sms_.*_)\d*(\d{4})$/, '$1***$2'); // a text thread's id ends in the phone number
    else if (SAFE_KEYS.has(k)) safe[k] = v;
    else if (k.endsWith('_phone') || k === 'phone') safe[k] = maskPhone(v);
  }
  if (process.env.DENTAL_SILENT === '1') return;
  const line = JSON.stringify({ level, msg, ...safe, ts: new Date().toISOString() });
  (level === 'error' ? console.error : console.log)(line);
}

module.exports = {
  info: (m, f) => log('info', m, f),
  warn: (m, f) => log('warn', m, f),
  error: (m, f) => log('error', m, f),
  maskPhone
};
