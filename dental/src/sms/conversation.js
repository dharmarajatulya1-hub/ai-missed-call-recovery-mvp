/**
 * Two-way texting: what the office sends back on a call or text thread. BUILT, NOT ON.
 *
 * A text goes out only when ALL of these hold (textingState):
 *   1. env SMS_SENDING=1 and a sender is configured   (the global switch, same as text-back and reminders)
 *   2. the patient's number is a US mobile-style E.164 number
 *   3. that number has not opted out of texts         (a texted STOP, or an opt-out on a call)
 *   4. it is 8 AM to 9 PM in the office's time zone
 * It goes from the office's own number: dental.texting.from_number if set, else the office number the patient called or
 * texted on this thread, else the office's main number (it must be on the Twilio account, in the A2P campaign). The
 * words go exactly as typed: nothing is added.
 *
 * Outgoing texts are rows in the same messages table as the patient's texts (encrypted at rest, like transcripts):
 *   reason 'text_out' (staff; sent_by = their email) or 'text_auto' (auto mode; sent_by 'auto'),
 *   send_status 'sent' | 'failed' (+ send_error code). A staff text also:
 *   - pauses auto mode for that thread (ai_paused), and
 *   - counts as a call-back try with channel "Text" (logCallback result 'texted').
 * Message bodies are never logged.
 */
const { toE164 } = require('../lib/phone');
const { sendingOn, inQuietHours } = require('./texting');
const log = require('../lib/log');
const { report } = require('../notify/ops');

const MAX_TEXT = 320; // two SMS segments; the dashboard shows a counter
const WINDOW = { start: '8 AM', end: '9 PM' };

function patientNumber(call) {
  const n = toE164(call?.from_number);
  return n && /^\+1\d{10}$/.test(n) ? n : null;
}

const officeNumber = (office, call) => toE164(office.dental?.texting?.from_number || call?.to_number || office.phone) || undefined;

/** { can_send, reason: null | 'sending_off' | 'no_number' | 'opted_out' | 'quiet_hours' } */
async function textingState({ office, call, deps, now = new Date() }) {
  if (!sendingOn(deps.env, deps.sms)) return { can_send: false, reason: 'sending_off' };
  const to = patientNumber(call);
  if (!to) return { can_send: false, reason: 'no_number' };
  if (await deps.phi.isOptedOut(office.id, to, 'sms')) return { can_send: false, reason: 'opted_out' };
  if (inQuietHours(now, office.timezone)) return { can_send: false, reason: 'quiet_hours' };
  return { can_send: true, reason: null };
}

/** Send one text on a thread and store it. Never throws on a provider failure: the row says 'failed'. */
async function deliver({ office, call, body, kind, by, deps, now = new Date() }) {
  const { phi, sms } = deps;
  const to = patientNumber(call);
  let status = 'sent'; let error = null; let sid = null;
  try {
    const r = await sms.send({ to, body, from: officeNumber(office, call) });
    sid = r?.sid || null;
  } catch (e) {
    status = 'failed'; error = String(e.code || e.name || 'send_failed').slice(0, 40);
    log.warn('text send failed', { office_id: office.id, kind, error_code: error });
    await report(deps, 'text_failed', { office, code: `${kind}_${error}` });
  }
  const msg = await phi.addMessage({
    office_id: office.id, retell_call_id: call.retell_call_id, reason: kind === 'staff' ? 'text_out' : 'text_auto', urgency: 'normal',
    callback_number: to, note: body, created_at: now.toISOString(), sent_by: by, send_status: status, ...(error ? { send_error: error } : {})
  });
  await phi.addEvent(call.retell_call_id, kind === 'staff' ? 'sms.staff_reply' : 'sms.auto_reply', status, { chars: body.length, ...(sid ? { message_sid: sid } : {}) });
  return msg;
}

/** Dashboard "Send" on a call. Returns { message } or { error, status }. */
async function sendStaffText({ office, call, text, user, deps, now = new Date() }) {
  const body = typeof text === 'string' ? text.trim() : '';
  if (!body || body.length > MAX_TEXT) return { error: 'bad_text', status: 400 };
  const st = await textingState({ office, call, deps, now });
  if (!st.can_send) return { error: st.reason, status: 409 };
  const msg = await deliver({ office, call, body, kind: 'staff', by: user.email || user.staffId, deps, now });
  await deps.phi.upsertCall(call.retell_call_id, { ai_paused: true, ...(msg.send_status === 'sent' ? { last_text_out_at: now.toISOString() } : {}) });
  if (msg.send_status === 'sent') {
    try { await deps.phi.logCallback(call.id, { result: 'texted', by: user.email }); } catch (e) { if (e.code !== 'unsupported') throw e; }
  }
  return { message: messageView(msg) };
}

const TEXT_REASONS = ['text_reply', 'text_out', 'text_auto'];

function messageView(m) {
  return {
    id: m.id, reason: m.reason, urgency: m.urgency, caller_name: m.caller_name ?? null, callback_number: m.callback_number ?? null,
    note: m.note ?? null, preferred_language: m.preferred_language ?? null, status: m.status, created_at: m.created_at,
    ...(TEXT_REASONS.includes(m.reason) && m.reason !== 'text_reply' ? { sent_by: m.sent_by || null, send_status: m.send_status || null, send_error: m.send_error || null } : {})
  };
}

/** Texts in and out today for an office (counts only). */
async function textCounts(phi, officeId, sinceIso) {
  const rows = await phi.listMessages(officeId, { since: sinceIso });
  const out = { received: 0, sent: 0, auto: 0, failed: 0 };
  for (const m of rows) {
    if ((m.created_at || '') < sinceIso) continue;
    if (m.reason === 'text_reply') out.received++;
    else if (m.reason === 'text_out' || m.reason === 'text_auto') {
      if (m.send_status !== 'sent') { out.failed++; continue; }
      out.sent++; if (m.reason === 'text_auto') out.auto++;
    }
  }
  return out;
}

module.exports = { textingState, sendStaffText, deliver, messageView, textCounts, patientNumber, MAX_TEXT, WINDOW, TEXT_REASONS };
