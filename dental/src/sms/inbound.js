/**
 * Incoming texts: POST /twilio/sms (the Twilio Messaging Service's "incoming message" webhook).
 *
 * - The request must carry a valid X-Twilio-Signature (HMAC-SHA1 of the URL plus the sorted form params,
 *   keyed with TWILIO_AUTH_TOKEN). No token configured, or a bad or missing signature, means 401.
 * - The office is the one whose number was texted (the "To" number). Texts to a number that belongs to no office
 *   are dropped and logged without the message body.
 * - STOP-type words: opted out of everything (texts, reminders and outreach calls) in our own records.
 * - START / UNSTOP / YES: texts allowed again. Calls stay blocked, and no consent is recreated: reminders and
 *   outreach still need a fresh yes on a call.
 * - HELP / INFO: recorded only. We send no reply to any keyword: Twilio's own opt-out handling (on by default for
 *   US numbers, and the HELP text registered with the A2P campaign) already answers STOP, START and HELP, and a
 *   second reply from us would double up.
 * - Anything else: attached to the caller's latest call at that office (or a new "Text message" thread when there
 *   is none), reopened as needing follow-up, and shown on the call in the dashboard. Emergency words flag it urgent
 *   (the phone flow's emergency_tier) and page the on-call phone, whatever the settings. The office's own people are
 *   told that a text is waiting (src/sms/text-alerts.js). A reply goes out only from auto mode (src/sms/auto-reply.js,
 *   off by default) or from staff in the dashboard (src/sms/conversation.js); never in this webhook's TwiML.
 * - From the office's own phones (on call, front desk, staff): a "1" answers an urgent page. Anything else is saved, but
 *   alerts nobody and gets no automatic answer, or a phone with an auto-reply would set off its own next alert.
 * Message bodies are stored like other caller messages (same PHI tables, encrypted at rest) and never logged.
 */
const crypto = require('node:crypto');
const { toE164 } = require('../lib/phone');
const { isOptOutText } = require('../outbound/eligibility');
const log = require('../lib/log');
const { classify, maybeAutoReply } = require('./auto-reply');
const { alertPatientText } = require('./text-alerts');
const { staffNumbers } = require('../notify/prefs');

const START_WORDS = ['start', 'unstop', 'yes'];
const HELP_WORDS = ['help', 'info'];
const ACK_PAGE = /^\s*(1|ok|okay|on it|got it|calling|calling now|mine)[\s.!]*$/i; // the on-call person answering an urgent page
const MAX_BODY = 1600; // Twilio's own cap for a (multi-part) message
const LOOKBACK_PAGES = 5; // up to 1,000 recent calls searched for the texter's number

function twilioSignature(url, params, authToken) {
  const data = Object.keys(params).sort().reduce((acc, k) => acc + k + (params[k] ?? ''), url);
  return crypto.createHmac('sha1', authToken).update(Buffer.from(data, 'utf8')).digest('base64');
}

function verifyTwilioSignature(url, params, authToken, signature) {
  if (!authToken || !signature) return false;
  const a = Buffer.from(twilioSignature(url, params, authToken)); const b = Buffer.from(String(signature));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function parseForm(raw) {
  const out = {};
  for (const [k, v] of new URLSearchParams(raw || '')) out[k] = v;
  return out;
}

/** STOP | START | HELP | null. Twilio's own classification (OptOutType, Advanced Opt-Out) wins when present. */
function keyword(params) {
  const t = String(params.OptOutType || '').toUpperCase();
  if (['STOP', 'START', 'HELP'].includes(t)) return t;
  const body = String(params.Body || '').trim().toLowerCase().replace(/[.!]+$/, '');
  if (isOptOutText(body)) return 'STOP';
  if (START_WORDS.includes(body)) return 'START';
  if (HELP_WORDS.includes(body)) return 'HELP';
  return null;
}

async function latestCallFrom(phi, officeId, phone) {
  let before;
  for (let page = 0; page < LOOKBACK_PAGES; page++) {
    const got = await phi.listCalls([officeId], { limit: 200, before });
    const hit = got.find((c) => toE164(c.from_number) === phone);
    if (hit) return hit;
    if (got.length < 200) return null;
    before = got.at(-1).started_at;
  }
  return null;
}

/** Returns { action } for logs and tests: ignored | duplicate | opted_out | opted_in | help | reply_saved. */
async function handleIncomingSms({ params, deps, now = new Date() }) {
  const { phi, officeStore } = deps;
  const from = toE164(params.From); const to = toE164(params.To);
  if (!from || !to) return { action: 'ignored', reason: 'bad_number' };
  if (ACK_PAGE.test(String(params.Body || '')) && deps.notifier?.ack) {
    const mine = await deps.notifier.ack(from, now);
    if (mine) return { action: 'page_acked', office_id: mine.office_id };
  }
  const office = await officeStore.getByNumber(to);
  if (!office) { log.warn('sms to unknown number', { to_last4: to.slice(-4) }); return { action: 'ignored', reason: 'unknown_number' }; }

  const staff = phi.listStaff ? await phi.listStaff(office.id).catch(() => []) : [];
  const ours = staffNumbers(office, staff).has(from);
  if (ours && ACK_PAGE.test(String(params.Body || ''))) return { action: 'page_ack_late', office_id: office.id }; // someone else already has it

  const kw = keyword(params);
  const call = await latestCallFrom(phi, office.id, from);
  const sid = String(params.MessageSid || params.SmsSid || '');
  const event = async (type) => { if (call) await phi.addEvent(call.retell_call_id, type, 'ok', { message_sid: sid }); };

  if (kw === 'STOP') {
    await phi.addOptOut(office.id, from, 'all', 'sms_keyword');
    await phi.revokeConsent(office.id, from, 'sms_keyword');
    await event('sms.opt_out');
    return { action: 'opted_out', office_id: office.id };
  }
  if (kw === 'START') {
    await phi.optBackIn(office.id, from, 'sms', 'sms_keyword');
    await event('sms.opt_in');
    return { action: 'opted_in', office_id: office.id };
  }
  if (kw === 'HELP') { await event('sms.help'); return { action: 'help', office_id: office.id }; }

  // A free-text reply for the team.
  const rid = call ? call.retell_call_id : `sms_${office.id}_${from.replace(/\D/g, '')}`;
  if (sid && await phi.getRef(rid, `sms:${sid}`)) return { action: 'duplicate', office_id: office.id };
  const at = now.toISOString();
  if (!call) {
    await phi.upsertCall(rid, { office_id: office.id, direction: 'sms', from_number: from, to_number: to, started_at: at, reason: 'Text message' });
  }
  const media = Number(params.NumMedia) || 0;
  const text = String(params.Body || '').slice(0, MAX_BODY) + (media ? `${params.Body ? '\n' : ''}[${media} attachment${media === 1 ? '' : 's'} not shown]` : '');
  const triage = classify(params.Body);
  const tier = ours ? null : triage.intent === 'emergency' ? 1 : triage.intent === 'urgent' ? 2 : null;
  await phi.addMessage({ office_id: office.id, retell_call_id: rid, reason: 'text_reply', urgency: tier ? 'emergency' : 'normal', callback_number: from, note: text, created_at: at });
  const cur = call || (await phi.getCall(rid));
  await phi.upsertCall(rid, { follow_up_status: 'open', last_text_at: at,
    ...(tier && !(cur?.emergency_tier && cur.emergency_tier <= tier) ? { emergency_tier: tier } : {}) });
  if (sid) await phi.putRef(rid, `sms:${sid}`, '1');
  await phi.addEvent(rid, 'sms.reply', 'ok', { message_sid: sid, chars: text.length, ...(tier ? { tier } : {}) });

  if (ours) return { action: 'reply_saved', office_id: office.id, retell_call_id: rid, auto: 'skipped', auto_reason: 'staff_phone' };

  // Tell the office's own people first; the automatic answer (if any) can wait a second.
  const saved = (await phi.getCall(rid)) || cur;
  if (saved) await alertPatientText({ office, call: saved, tier, triage, phone: from, deps, now });

  let auto = { action: 'off' };
  try {
    auto = await maybeAutoReply({ office, call: (await phi.getCall(rid)) || { retell_call_id: rid, from_number: from }, triage, deps, now });
  } catch (e) {
    log.warn('auto reply failed', { office_id: office.id, error_code: e.code || e.name }); // the text is saved; the team still sees it
    auto = { action: 'error' };
  }
  return { action: 'reply_saved', office_id: office.id, retell_call_id: rid, auto: auto.action, auto_kind: auto.kind, auto_reason: auto.reason };
}

module.exports = { handleIncomingSms, verifyTwilioSignature, twilioSignature, parseForm, keyword };
