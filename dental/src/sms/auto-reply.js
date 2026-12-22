/**
 * Auto mode for texts: a strict, rule-based responder. OFF by default (dental.texting.auto_reply, Svaraa admins only).
 *
 * There is no text-capable language model in this codebase (the voice AI's model runs inside Retell), so this matches a
 * short list of safe topics and answers ONLY from the office's own settings. Everything else goes to the team.
 * `respond` is the one seam a model could later sit behind; the gates in maybeAutoReply stay either way.
 *
 * Answers:  hours, whether the office is open now, address, parking, "will someone get back to me",
 *           and a request to book, move or cancel a visit (acknowledged, never confirmed; the same follow-up the phone
 *           flow creates: a booking request, or a "call back" message for a change).
 * Hands off (one short "the team will get back to you", at most once per thread): anything about pain, symptoms,
 *           teeth or treatment, medication, costs, insurance, billing, complaints, anything unclear or long, and every
 *           text after 2 automatic answers in a thread.
 * Emergency words: the phone flow's urgent flag (emergency_tier, urgency) and its wording. The on-call page goes out whatever this setting is (text-alerts.js).
 * Never: advice, health details, a reply to STOP/START/HELP (handled before this), a reply to an opted-out number,
 *        a text outside 8 AM to 9 PM office time, or any automatic text once a staff member has texted in the thread.
 */
const { texting } = require('./texting');
const { textingState, deliver } = require('./conversation');
const { isOpen, zonedParts, to12h, toMinutes } = require('../lib/time');

const MAX_AUTO = 2;          // automatic answers per thread before it is handed to the team
const MAX_LEN = 300;         // longer texts are not "simple"
const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const DAY_SHORT = { mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun' };
const DAY_LONG = { mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday', sun: 'Sunday' };

// Tier 1: the phone flow's "medical emergency" list.
const EMERGENCY = [
  /(?<!\b(?:no|without)\s)\b(can'?t|cannot|can not|couldn'?t|(not|isn'?t|barely) able to|unable to|barely|trouble|hard( time)?( to)?|difficulty|difficult to|struggling to|problems?)\s+(breath(e|ing)?|swallow(ing)?)\b/,
  /\bthroat\b[^.?!]*\b(clos(ing|ed)|tight(ening)?)\b|\bshort(ness)? of breath\b|\bchest pains?\b/,
  /\bswell\w*\b[^.?!]*\b(eye|neck|throat|under (my|the) tongue)\b/,
  /\b(won'?t|wont|will not|doesn'?t|does not|not)\s+stop\s+bleeding\b|\bbleeding\s+(won'?t|wont|will not|doesn'?t|does not)\s+stop\b/,
  /\b(broken|broke|fractured)\s+(my\s+)?jaw\b|\bhead injury\b|\bhit (my|his|her) head\b|\bpassed out\b|\bfainted\b|\bunconscious\b/,
  /\ballergic reaction\b|\banaphyla/,
  /\bfever\b[^.?!]*\bswell|\bswell\w*\b[^.?!]*\bfever\b/,
  /(?<![\d-])\b911\b(?![\d-])(?!\s+(\w+\s+){1,3}(st|street|ave|avenue|rd|road|dr|drive|ln|lane|blvd|way|ct|court|hwy|pl|place)\b)/,
  // Spanish (accents are removed before matching)
  /\b(no puedo|no puede|me cuesta|le cuesta|dificultad para|problemas para)\s+(respirar|tragar)\b/,
  /\bhincha\w*\b[^.?!]*\b(ojos?|cuello|garganta|lengua)\b|\b(ojos?|cuello|garganta|lengua)\b[^.?!]*\bhincha\w*/,
  /\bno (para|deja|paro) de sangrar\b|\breaccion alergica\b|\binconsciente\b|\b(me|se) desmay\w+/,
  /\bmandibula (rota|fracturada|quebrada)\b|\bgolpe\w* (en )?la cabeza\b|\bfiebre\b[^.?!]*\bhincha|\bhincha\w*\b[^.?!]*\bfiebre\b/
];
// Tier 2: needs a dentist soon. Flagged urgent and handed to the team.
const URGENT = [
  /\bknocked out\b|\bknocked (my|his|her|a|out)( front)? (tooth|teeth)\b|\b(tooth|teeth) (fell|came) out\b/, /\b(severe|extreme|unbearable|excruciating|really bad|terrible|awful)\s+(tooth\s*)?(pain|ache|toothache)\b/,
  /\babscess\b|\bpus\b/, /\bswollen\b|\bswelling\b/, /\b(broken|broke|cracked|chipped)\s+(a\s+|my\s+)?tooth\b/, /\b(tooth|teeth)\b( \w+){0,2} (broke|broken|cracked|snapped)\b/, /\bbloody\b|\blots? of blood\b|\bblood everywhere\b/, /\b(face|cheek|jaw|gums?)\b[^.?!]*\b(puffed up|puffy|huge)\b/,
  /\b(can'?t|cannot|unable to|able to) open my mouth\b|\bno puedo abrir la boca\b|\bthrobbing pain\b/, /\bbleeding\b/,
  /\bemergency\b|\burgent(ly)?\b/,
  /\b(tooth\w*|pain\w*|hurts?|ache|aching|seen|see (a|the|my) dentist)\b[^.?!]*\basap\b|\basap\b[^.?!]*\b(tooth\w*|pain\w*|hurts?)\b/,
  /\b(pain|hurts?|hurting|ache|toothache)\b[^.?!]*\b(8|9|10|eight|nine|ten)\s*(out of|of)\s*(10|ten)\b|\bpain( (level|is|at|a|an|about|like|of|scale))*\s+(8|9|10)\s*\/\s*10\b|\bpain level( (is|at|a|an|about|of))* (8|9|10)\b/,
  /\b(pain|tooth|teeth|jaw|gums?|mouth)\b[^.?!]*\bkilling me\b|\bkilling me\b[^.?!]*\b(pain|tooth|teeth|jaw|gums?|mouth)\b/,
  /\b(so much|a lot of|lots of|extreme|severe|terrible|horrible|unbearable|bad|worst|agonizing|intense) pain\b|\bagony\b/,
  /\b(hurts?|hurting) (so |really |very |too |pretty )*(bad(ly)?|much|a lot)\b|\bhurts? like (hell|crazy)\b/,
  /\b(pain|hurts?|tooth\w*|ache)\b[^.?!]*\b(can'?t|cannot|couldn'?t) (sleep|eat|open my mouth|take it|stand it)\b|\b(can'?t|cannot|couldn'?t) (sleep|eat|open my mouth|take it|stand it)\b[^.?!]*\b(pain|hurts?|tooth\w*|ache)\b/,
  // Spanish
  /\bhincha(do|da|dos|das|zon)\b|\bsangra(ndo)?\b|\babsceso\b/,
  /\b(cara|mejilla|mandibula|boca)\b[^.?!]*\binflamad[oa]\b/,
  /\b(emergencia|urgente|urgencia)\b|\b(mucho|muchisimo|fuerte|horrible|insoportable|terrible) dolor\b/,
  /\b(dolor|duelen?)\b[^.?!]*\b(mucho|muchisimo|fuerte|horrible|insoportable|terrible|severo|no aguanto|demasiado|un monton)\b|\bno aguanto (el|este) dolor\b/,
  /\b(diente|muela)s? (rot[oa]|quebrad[oa]|partid[oa])s?\b|\bse (me|le) (rompio|quebro|partio|cayo|salio)\b[^.?!]*\b(diente|muela)\b/
];
// Said to calm us down, or about something else: taken out before looking for the urgent words, never the 911 ones.
const CALM = [
  /\b(not|isn'?t|no|non|nothing|without|sin|no es|no hay)[ -]+((an?|any|really|that|very|una?|more)\s+)*(urgent|emergency|swelling|swollen|bleeding|pus|fever|urgente|emergencia|urgencia|hinchazon|fiebre)\b(?!\s+(care|dentists?|dental|rooms?|line|numbers?|clinics?|offices?|services?|doctors?|appointments?|openings?|dentista|clinica))/g,
  /\b(not (in|having|feeling)|no|without|sin|no tengo|no hay)\s+((any|a lot of|much|really|more|severe|extreme|terrible|bad|mucho|fuerte)\s+)*(pain|dolor)\b/g,
  /\b(swelling|bleeding|swollen|hinchazon)\s+((has|have|had|is|was|it|all|finally|already|now|mostly)\s+)*((gone|went|going|go) (down|away)|stopped|better|gone|improved)\b(?![^.?!]*\b(again|but|back|then)\b)/g,
  /\bemergency (contacts?|at (work|home|school|my job))\b|\b(family|work|personal) emergency\b|\burgent (came|come|has come) up\b|\burgent (meeting|errand|matter)\b/g
];
// Not for automation: symptoms and treatment, medication, money, insurance, complaints, records.
const SENSITIVE = /\b(pain|painful|hurts?|hurting|ache|aching|sore|sensitiv\w*|tooth|teeth|gums?|filling|crown|root canal|extraction|implant|braces|denture|infect\w*|fever|medicine|medication|meds|antibiotics?|prescri\w*|ibuprofen|advil|tylenol|motrin|pills?|numb\w*|x-?rays?|diagnos\w*|results?|cost|costs|price|prices|pricing|how much|fees?|charge[sd]?|bill|billing|invoice|pay|paid|payment|balance|insurance|insured|coverage|covered|cover|copay|co-pay|deductible|in-network|out-of-network|plan|complain\w*|refund|unhappy|upset|angry|rude|worst|lawyer|sue|records?|pregnan\w*|surgery|sedation|anesthe\w*)\b|\$/;
const ACK = /^((ok(ay)?|k|kk|thanks?|thank you|thank u|thx|ty|great|cool|got it|sounds good|perfect|will do|see you|bye)[\s.!,]*)+$/;
const INFO = {
  open_now: /\bare (you|u) (guys\s+)?(open|closed)\b|\b(open|closed) (now|right now|today)\b|\bstill open\b/,
  hours: /\b(hours|what time|when (do|are|will) (you|u) (open|close)|opening|closing|open on|open (this|tomorrow|saturday|sunday|monday|tuesday|wednesday|thursday|friday|weekend))\b/,
  address: /\b(address|where are (you|u)|where is (the|your) (office|clinic)|located|location|directions|how do i get there|find (you|the office))\b/,
  parking: /\bpark(ing)?\b/,
  callback: /\b(call me( back)?|call back|callback|get back to me|hear back|hear from|someone (call|contact|reach)|reach me|contact me|text me back)\b/
};
const BOOKING = {
  cancel: /\bcancel\w*\b/,
  reschedule: /\breschedul\w*\b|\b(move|change|push)\s+(my\s+)?(appointment|appt|visit|time|cleaning)\b|\b(different|another|new)\s+(time|day|date)\b/,
  book: /\b(book|schedule|make|set up|get|need|want|like|request)\s+(an?\s+|my\s+|a new\s+|another\s+)?(appointment|appt|visit|cleaning|check-?up|exam)\b|\bcan i come in\b/
};

const norm = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim();

/**
 * Sort one text into what auto mode may do with it.
 * -> { intent: 'emergency' | 'urgent' | 'handoff' | 'ack' | 'answer', topics: [...], booking: null | 'book' | 'reschedule' | 'cancel', why? }
 */
function classify(text) {
  const t = norm(text).replace(/\bteeth cleaning\b/g, 'cleaning');
  if (!t) return { intent: 'handoff', topics: [], booking: null, why: 'empty' };
  if (EMERGENCY.some((r) => r.test(t))) return { intent: 'emergency', topics: [], booking: null };
  const u = CALM.reduce((x, r) => x.replace(r, ' '), t);
  if (URGENT.some((r) => r.test(u))) return { intent: 'urgent', topics: [], booking: null };
  if (SENSITIVE.test(t)) return { intent: 'handoff', topics: [], booking: null, why: 'sensitive' };
  if (t.length > MAX_LEN) return { intent: 'handoff', topics: [], booking: null, why: 'too_long' };
  if (ACK.test(t)) return { intent: 'ack', topics: [], booking: null };
  const booking = Object.keys(BOOKING).find((k) => BOOKING[k].test(t)) || null;
  let topics = Object.keys(INFO).filter((k) => INFO[k].test(t));
  if (topics.includes('open_now')) topics = topics.filter((k) => k !== 'hours');
  if (!booking && !topics.length) return { intent: 'handoff', topics: [], booking: null, why: 'unclear' };
  return { intent: 'answer', topics, booking };
}

/** "Mon–Thu 8 AM–5 PM, Fri 8 AM–2 PM; closed Sat–Sun" from business_hours. */
function hoursText(bh) {
  if (!bh || !DAYS.some((d) => bh[d] && !bh[d].closed)) return null;
  const key = (d) => (bh[d] && !bh[d].closed ? `${to12h(bh[d].start)}–${to12h(bh[d].end)}` : 'closed');
  const runs = [];
  for (const d of DAYS) {
    const last = runs.at(-1);
    if (last && last.key === key(d)) last.days.push(d); else runs.push({ key: key(d), days: [d] });
  }
  const label = (days) => (days.length === 1 ? DAY_SHORT[days[0]] : `${DAY_SHORT[days[0]]}–${DAY_SHORT[days.at(-1)]}`);
  const open = runs.filter((r) => r.key !== 'closed').map((r) => `${label(r.days)} ${r.key}`);
  const closed = runs.filter((r) => r.key === 'closed').map((r) => label(r.days));
  return `Our hours are ${open.join(', ')}${closed.length ? `; closed ${closed.join(' and ')}` : ''}.`;
}

function openNowText(bh, tz, now) {
  if (!hoursText(bh)) return null;
  const p = zonedParts(now, tz);
  if (isOpen(bh, tz, now)) return `We're open now, until ${to12h(bh[p.dow].end)} today.`;
  const mins = p.hh * 60 + p.mm;
  for (let i = 0; i < 8; i++) {
    const day = DAYS[(DAYS.indexOf(p.dow) + i) % 7];
    const h = bh[day];
    if (!h || h.closed) continue;
    if (i === 0 && mins >= toMinutes(h.start)) continue;
    const when = i === 0 ? 'today' : i === 1 ? 'tomorrow' : DAY_LONG[day];
    return `We're closed right now. We open ${when} at ${to12h(h.start)}.`;
  }
  return null;
}

const HANDOFF = 'Thanks for your message. The team will get back to you as soon as they can.';
// Same words as the phone flow (prompts/receptionist.js, emergency triage), for a text.
const EMERGENCY_TEXT = 'That needs emergency care right now. Please call 911, or go to the nearest emergency room.';
const URGENT_TEXT = 'Thanks for letting us know. The team will contact you as soon as possible. If it gets worse, go to urgent care or the nearest emergency room.';
const BOOKING_TEXT = {
  book: "Thanks! I've passed your request to the team and they'll contact you to find a time. Nothing is booked yet.",
  reschedule: "Thanks! I've passed your request to move your visit to the team and they'll contact you. Your visit hasn't been changed yet.",
  cancel: "Thanks, I've passed your request to cancel to the team and they'll confirm with you. Your visit hasn't been cancelled yet."
};

/**
 * What auto mode would say. Pure: no sending, no storage.
 * -> { kind: 'answer' | 'handoff' | 'urgent' | 'emergency' | 'none', body?: string, booking?: string }
 */
function respond({ triage, office, now, answersSoFar = 0 }) {
  if (triage.intent === 'emergency') return { kind: 'emergency', body: EMERGENCY_TEXT };
  if (triage.intent === 'urgent') return { kind: 'urgent', body: URGENT_TEXT };
  if (triage.intent === 'ack') return { kind: 'none' };
  if (triage.intent !== 'answer' || answersSoFar >= MAX_AUTO) return { kind: 'handoff', body: HANDOFF };
  const d = office.dental || {};
  const parts = [];
  if (triage.booking) parts.push(BOOKING_TEXT[triage.booking]);
  for (const k of triage.topics) {
    const s = k === 'hours' ? hoursText(office.business_hours)
      : k === 'open_now' ? openNowText(office.business_hours, office.timezone, now)
        : k === 'address' ? (d.address ? `We're at ${d.address}.` : null)
          : k === 'parking' ? (d.parking_notes ? `Parking: ${d.parking_notes}` : null)
            : k === 'callback' ? (triage.booking ? null : 'Yes, the team will get back to you as soon as they can.') : null;
    if (k !== 'callback' && !s) return { kind: 'handoff', body: HANDOFF }; // the office hasn't filled it in
    if (s) parts.push(s);
  }
  if (!parts.length) return { kind: 'handoff', body: HANDOFF };
  return { kind: 'answer', body: parts.join(' '), booking: triage.booking || undefined };
}

const signed = (office, body) => `${office.name} (automated): ${body}`.slice(0, 320);

/** The follow-up the phone flow would leave: a booking request, or a call-back message for a change. Once per thread. */
async function leaveRequest({ office, call, booking, phi }) {
  const ref = `auto_request:${booking}`;
  if (await phi.getRef(call.retell_call_id, ref)) return;
  if (booking === 'book') {
    await phi.saveBooking({ office_id: office.id, retell_call_id: call.retell_call_id, nexhealth_appointment_id: null, nexhealth_patient_id: null,
      appointment_kind: null, start_time: null, preferred_times: null, status: 'requested', callback_number: call.from_number, reason: 'Asked by text' });
  } else {
    await phi.addMessage({ office_id: office.id, retell_call_id: call.retell_call_id, reason: 'callback', urgency: 'normal', callback_number: call.from_number,
      note: `${booking === 'cancel' ? 'Cancel' : 'Reschedule'} request by text. Nothing was changed: confirm with the patient.` });
  }
  await phi.putRef(call.retell_call_id, ref, '1');
}

/**
 * After a patient's free-text reply was saved on `call` (inbound.js). Returns { action, kind?, reason? } for logs and tests.
 */
async function maybeAutoReply({ office, call, triage, deps, now = new Date() }) {
  if (!texting(office).auto_reply) return { action: 'off' };
  const { phi } = deps;
  const thread = (await phi.getCall(call.retell_call_id)) || call;
  if (thread.ai_paused) return { action: 'skipped', reason: 'staff_replied' };
  const r = respond({ triage, office, now, answersSoFar: Number(thread.auto_reply_count) || 0 });
  if (r.kind === 'none') return { action: 'none' };
  if (r.kind === 'answer' && r.booking) await leaveRequest({ office, call: thread, booking: r.booking, phi });

  const st = await textingState({ office, call: thread, deps, now });
  if (!st.can_send) return { action: 'skipped', reason: st.reason, kind: r.kind };
  // One handoff per thread; one emergency text per thread.
  if ((r.kind === 'handoff' || r.kind === 'urgent') && thread.auto_handoff_sent) return { action: 'skipped', reason: 'handoff_already_sent', kind: r.kind };
  if (r.kind === 'emergency' && thread.auto_emergency_sent) return { action: 'skipped', reason: 'emergency_already_sent', kind: r.kind };

  const msg = await deliver({ office, call: thread, body: signed(office, r.body), kind: 'auto', by: 'auto', deps, now });
  if (msg.send_status === 'sent') {
    const at = now.toISOString();
    const patch = { last_auto_reply_at: at, last_text_out_at: at };
    if (r.kind === 'answer') patch.auto_reply_count = (Number(thread.auto_reply_count) || 0) + 1;
    if (r.kind === 'handoff' || r.kind === 'urgent') patch.auto_handoff_sent = true;
    if (r.kind === 'emergency') patch.auto_emergency_sent = true;
    await phi.upsertCall(call.retell_call_id, patch);
  }
  return { action: msg.send_status === 'sent' ? 'replied' : 'failed', kind: r.kind };
}

module.exports = { classify, respond, maybeAutoReply, hoursText, openNowText, MAX_AUTO, HANDOFF, EMERGENCY_TEXT, URGENT_TEXT, BOOKING_TEXT };
