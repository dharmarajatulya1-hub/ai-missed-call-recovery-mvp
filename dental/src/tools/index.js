/**
 * Retell custom-function handlers. Each returns a small JSON object the agent
 * reads. Rules:
 *   - Never return PHI the caller didn't just say (no DOB, address, member IDs,
 *     balances, treatment). Patient/slot/appointment ids are opaque refs.
 *   - Every call writes an audit event (minimum necessary) to the PHI store.
 *   - Errors return { ok:false, say } so the agent apologizes and takes a message.
 */
const { newRef } = require('../lib/ids');
const { toE164 } = require('../lib/phone');
const { localDate, zonedParts } = require('../lib/time');
const log = require('../lib/log');
const { report, within } = require('../notify/ops');
const { settleConfirmed, settleFailed, rest } = require('../booking/settle');

const KINDS = ['new_patient_exam', 'hygiene_recall', 'emergency_exam', 'consult', 'follow_up'];

const SMS_CONSENT_TEXT = {
  appointments: 'Is it okay if we text this number about your appointment? Message and data rates may apply. Reply STOP to opt out.',
  appointments_and_recall: 'Is it okay if we text this number about appointments and when you are due for a visit? Reply STOP anytime.'
};

function spokenTime(iso, tz) {
  return new Date(iso).toLocaleString('en-US', { timeZone: tz, weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

/** Remember a booking or change until the practice system answers. A failure here must not cost the caller their visit. */
async function track(ctx, appointmentId) {
  if (!ctx.opsStore) return;
  try { await ctx.opsStore.trackBooking({ appointmentId, officeId: ctx.office.id, callId: ctx.callId, at: ctx.now ? ctx.now().toISOString() : undefined }); }
  catch (e) { log.warn('booking not tracked', { call_id: ctx.callId, error_code: e.code || e.name }); }
}

function nexLoc(office) {
  const n = office.dental?.nexhealth || {};
  return { subdomain: n.subdomain, location_id: n.location_id };
}

// Resolved once per office from businesses.appointment_handling_enabled + booking_mode
// (src/lib/booking-mode.js). Enforced here too, so a prompt slip can't write to the PMS.
function isLive(office) {
  return office.booking_mode === 'live';
}

// The NexHealth demo practice never sends appointment_insertion. Honoured only when the
// deployment runs on a sandbox key (NEXHEALTH_KEY_MODE=sandbox), so a stray flag on a real
// office can't make the AI claim a booking that never reached Dentrix.
const { isSandbox } = require('../lib/sandbox');

/**
 * Per-office booking rules (ai_config.dental.booking_rules, set in Settings):
 *   bookable_kinds   visit types the AI may book itself; others become requests. Unset = all mapped types.
 *   self_cancel      AI may cancel in the PMS (default off: the team confirms)
 *   self_reschedule  AI may move an appointment in the PMS (default off)
 *   change_min_hours no self-service change this close to the visit (default 24)
 */
function bookingRules(office) {
  const r = office.dental?.booking_rules || {};
  const h = r.change_min_hours === undefined || r.change_min_hours === null || r.change_min_hours === '' ? 24 : Number(r.change_min_hours);
  return {
    bookable_kinds: Array.isArray(r.bookable_kinds) ? r.bookable_kinds : null,
    self_cancel: r.self_cancel === true,
    self_reschedule: r.self_reschedule === true,
    change_min_hours: Number.isFinite(h) ? h : 24
  };
}

function kindAllowed(office, kind) {
  const { bookable_kinds: k } = bookingRules(office);
  return !k || k.includes(kind);
}

const REQUEST_ONLY = {
  ok: true, mode: 'request',
  say: 'This office takes appointment requests. Collect the patient name, best callback number, whether they are new or existing and what the visit is for. Offer two day-and-time options (from the office facts) and let them pick one, then call book_appointment.'
};

const KIND_LABEL = {
  new_patient_exam: 'New patient exam', hygiene_recall: 'Cleaning / checkup', emergency_exam: 'Emergency visit',
  consult: 'Consultation', follow_up: 'Follow-up'
};

const handlers = {
  async lookup_patient(args, ctx) {
    const { office, callId, phi, nex } = ctx;
    if (!isLive(office)) return REQUEST_ONLY;
    if (!args.first_name || !args.last_name || !/^\d{4}-\d{2}-\d{2}$/.test(args.date_of_birth || '')) {
      return { ok: false, say: 'I need the full name and date of birth to look that up.' };
    }
    // Name + DOB only: NexHealth ORs a phone number into the search (household members would all match).
    const found = await nex.searchPatients(nexLoc(office), {
      name: `${args.first_name} ${args.last_name}`.trim(),
      dateOfBirth: args.date_of_birth
    });
    const match = found.length === 1 ? 'single' : found.length === 0 ? 'none' : 'multiple';
    await phi.addEvent(callId, 'tool.lookup_patient', match, {});
    if (match !== 'single') return { ok: true, match };
    const ref = newRef('pt');
    await phi.putRef(callId, ref, { patient_id: found[0].id });
    await phi.upsertCall(callId, { nexhealth_patient_id: String(found[0].id) });
    await phi.upsertCall(callId, { caller_name: `${found[0].first_name || ''} ${found[0].last_name || ''}`.trim().slice(0, 80) || null });
    return { ok: true, match, patient_ref: ref, first_name: found[0].first_name };
  },

  async find_open_slots(args, ctx) {
    const { office, callId, phi, nex, now } = ctx;
    if (!isLive(office)) return REQUEST_ONLY;
    const kind = KINDS.includes(args.appointment_kind) ? args.appointment_kind : 'hygiene_recall';
    const type = office.dental.nexhealth.appointment_types?.[kind];
    // Moving an appointment: same provider only (NexHealth can't change the provider on a move).
    const moving = args.appointment_ref ? await phi.getRef(callId, args.appointment_ref) : null;
    if (!type || (!moving && !kindAllowed(office, kind))) return { ok: true, mode: 'request', say: 'This visit type is booked by the team. Offer two day-and-time options from the office facts, let them pick, then call book_appointment.' };
    const today = localDate(now(), office.timezone);
    const startDate = args.preferred_date && args.preferred_date > today ? args.preferred_date : today;
    const groups = await nex.availableSlots(nexLoc(office), {
      startDate, days: 7, appointmentTypeId: type.id,
      providerIds: moving?.provider_id ? [moving.provider_id] : office.dental.nexhealth.provider_ids
    });
    const nowMs = now().getTime();
    const all = groups.flatMap((g) => (g.slots || []).map((s) => ({ ...s, provider_id: s.provider_id ?? g.pid })))
      .filter((s) => new Date(s.time).getTime() > nowMs + 30 * 60000)
      .filter((s) => {
        if (!args.time_of_day || args.time_of_day === 'any') return true;
        const h = zonedParts(new Date(s.time), office.timezone).hh;
        return args.time_of_day === 'morning' ? h < 12 : h >= 12;
      })
      .sort((a, b) => new Date(a.time) - new Date(b.time))
      // Several providers free at the same time come back as separate slots. Offer each time once
      // (the earliest-listed provider gets it), so the caller never hears "12:00, 12:00 or 12:00".
      .filter((s, i, arr) => arr.findIndex((x) => new Date(x.time).getTime() === new Date(s.time).getTime()) === i)
      .slice(0, 3);
    const slots = [];
    for (const s of all) {
      const ref = newRef('slot');
      await phi.putRef(callId, ref, { ...s, appointment_type_id: type.id, kind });
      slots.push({ slot_id: ref, time: spokenTime(s.time, office.timezone) });
    }
    await phi.addEvent(callId, 'tool.find_open_slots', String(slots.length), { kind, startDate });
    if (!slots.length) return { ok: true, slots, say: 'No openings that week. Offer to take a request and have the team call with options.' };
    return { ok: true, slots };
  },

  async book_appointment(args, ctx) {
    const { office, callId, phi, nex, waitForInsertionMs = 6000 } = ctx;
    const kind = KINDS.includes(args.appointment_kind) ? args.appointment_kind : 'hygiene_recall';

    // Request mode (no PMS write): store a booking request for the front desk.
    // Also used in live mode when there is no slot (no openings, or the visit type isn't bookable).
    if (!isLive(office) || !args.slot_id) {
      const np = args.new_patient || {};
      const patientName = String(args.patient_name || [np.first_name, np.last_name].filter(Boolean).join(' ')).trim().slice(0, 80) || null;
      const call = await phi.getCall(callId);
      // "caller ID", "same number" and the like mean the caller ID; only check strings that hold digits.
      const given = [args.callback_number, np.phone].find((v) => /\d/.test(String(v || ''))) || null;
      if (given && !toE164(given)) {
        const last4 = String(call?.from_number || '').slice(-4);
        return { ok: false, say: 'That isn\'t a valid US phone number. Ask for it once more' + (last4 ? `, or offer to use the number ending in ${last4}` : '') + '. Don\'t send the request until you have a real number.' };
      }
      const callback = toE164(given) || call?.from_number || null;
      if (!patientName || !callback) {
        return { ok: false, say: 'Before sending the request, get the patient\'s full name and the best number to call back.' };
      }
      const isNew = args.is_new_patient === true || !!args.new_patient;
      const reason = args.reason ? String(args.reason).slice(0, 80) : null;
      const rel = args.caller_relationship ? String(args.caller_relationship).slice(0, 30) : '';
      const label = `${isNew ? 'New patient' : 'Existing patient'}: ${KIND_LABEL[kind]}${reason ? ` (${reason})` : ''}${rel ? `, booked by ${rel}` : ''}`.slice(0, 120);
      const b = await phi.saveBooking({
        office_id: office.id, retell_call_id: callId, appointment_kind: kind,
        preferred_times: [...(args.preferred_times || []).map((t) => String(t).slice(0, 60)).slice(0, 5),
          ...(args.preferred_provider ? [`With ${String(args.preferred_provider).slice(0, 40)}`] : [])],
        status: 'requested', nexhealth_patient_id: null,
        patient_name: patientName, callback_number: callback, is_new_patient: isNew,
        insurance_carrier: (args.insurance_carrier || np.insurance_carrier) ? String(args.insurance_carrier || np.insurance_carrier).slice(0, 60) : null, reason
      });
      await phi.addEvent(callId, 'tool.book_appointment', 'requested', { kind, booking_id: b.id });
      await phi.upsertCall(callId, {
        outcome: 'requested', caller_name: patientName, reason: label, follow_up_status: 'open',
        intent: call?.intent || (isNew ? 'new_patient' : 'existing_booking')
      });
      return { ok: true, status: 'requested', say: 'Tell the caller the team will text or call to confirm the exact time.' };
    }

    const slot = await phi.getRef(callId, args.slot_id);
    if (!slot) return { ok: false, say: 'That time is no longer available. Offer to check again.' };

    let patientId;
    if (args.patient_ref) {
      patientId = (await phi.getRef(callId, args.patient_ref))?.patient_id;
      if (!patientId) return { ok: false, say: 'I need to verify the patient first.' };
    } else if (args.new_patient) {
      const np = args.new_patient;
      // Email is optional: we never ask for it on the phone. NexHealth needs the field present,
      // so send null when there's no valid one (an omitted key gets 400 "Missing parameter patient[email]").
      const email = cleanEmail(np.email);
      // "caller ID" (or any non-number) means the number they're calling from.
      const phone = toE164(np.phone) || (await phi.getCall(callId))?.from_number || null;
      let created;
      try {
        created = await nex.createPatient(nexLoc(office), {
          providerId: slot.provider_id, firstName: np.first_name, lastName: np.last_name,
          email: email || null, dateOfBirth: np.date_of_birth, phone, gender: np.gender
        });
      } catch (e) {
        await phi.addEvent(callId, 'tool.book_appointment', 'patient_create_failed', { error_code: e.code || 'error', status: e.status || null });
        log.warn('create patient failed', { call_id: callId, error_code: e.code || e.name, status: e.status || null });
        await report(ctx, 'booking_failed', { office, code: `patient_create_${e.code || e.name}`, defer: true });
        return { ok: false, status: 'request_instead', say: 'The schedule could not add a new patient right now. Don\'t apologize at length: call book_appointment again without slot_id, with preferred_times set to the time they picked, so the team confirms it.' };
      }
      patientId = created.id;
      await phi.upsertCall(callId, { nexhealth_patient_id: String(patientId), caller_name: `${np.first_name} ${np.last_name}`.slice(0, 80) });
      // The schedule page shows this name without a paid NexHealth patient lookup.
      if (phi.putPatientName) await phi.putPatientName(office.id, patientId, { name: `${np.first_name} ${np.last_name}`.trim(), is_new: !created.existing }).catch(() => {});
    } else {
      return { ok: false, say: 'I need the patient details before booking.' };
    }

    let appt;
    try {
      appt = await nex.createAppointment(nexLoc(office), {
        patient_id: patientId, provider_id: slot.provider_id, operatory_id: slot.operatory_id,
        appointment_type_id: slot.appointment_type_id, start_time: slot.time, end_time: slot.end_time,
        note: args.reason ? `Booked by Svaraa AI: ${String(args.reason).slice(0, 80)}` : 'Booked by Svaraa AI'
      });
    } catch (e) {
      await phi.addEvent(callId, 'tool.book_appointment', 'error', { error_code: e.code || 'error' });
      if (e.code === 'slot_unavailable') return { ok: false, status: 'slot_unavailable', say: 'That time was just taken. Offer to check the next openings.' };
      if (e.code === 'timeout') {
        // We don't know if NexHealth got it. Never say booked; have the desk check and confirm.
        const when = spokenTime(slot.time, office.timezone);
        await phi.addMessage({ office_id: office.id, retell_call_id: callId, reason: 'callback', urgency: 'high', note: `Schedule was slow; check whether ${when} was booked and confirm with the caller` });
        await phi.upsertCall(callId, { outcome: 'pending_confirmation', follow_up_status: 'open',
          reason: `${args.new_patient ? 'New patient' : 'Existing patient'}: ${KIND_LABEL[kind]}` });
        await report(ctx, 'booking_timeout', { office, code: 'nexhealth_timeout', defer: true });
        return { ok: true, status: 'requested', say: `Say you've asked for ${when} and the team will text or call to confirm it.` };
      }
      // Anything else: Ava takes a message, and the call stays open even if the caller hangs up before leaving one.
      await phi.upsertCall(callId, { outcome: 'failed', follow_up_status: 'open', reason: `${args.new_patient ? 'New patient' : 'Existing patient'}: ${KIND_LABEL[kind]}` });
      throw e;
    }

    const saved = await phi.saveBooking({
      office_id: office.id, retell_call_id: callId, nexhealth_appointment_id: String(appt.id),
      nexhealth_patient_id: String(patientId), appointment_kind: kind, start_time: slot.time, status: 'pending'
    });
    // Watched until the practice system answers (booking/settle.js). Before the wait, so a crash mid-call is still caught.
    if (!isSandbox(office, ctx.env)) await track(ctx, appt.id);

    // Wait briefly for NexHealth's appointment_insertion.complete webhook.
    // Sandbox demo practice: no PMS behind it, so that webhook never fires. A 201 there is
    // as far as a booking can go, so treat it as confirmed (only with a sandbox key, see isSandbox).
    const deadline = Date.now() + waitForInsertionMs;
    let status = 'pending';
    if (isSandbox(office, ctx.env)) {
      status = 'confirmed';
      await phi.updateBookingByAppointment(appt.id, { status: 'confirmed' });
      await phi.addEvent(callId, 'tool.book_appointment', 'sandbox_accepted', { kind });
    }
    while (status === 'pending' && Date.now() < deadline) {
      const b = await phi.getBookingByAppointment(appt.id);
      if (b && b.status !== 'pending') { status = b.status; break; }
      await new Promise((r) => setTimeout(r, 100));
    }
    await phi.addEvent(callId, 'tool.book_appointment', status, { kind });
    // An earlier visit that failed, or a message for the team, still needs someone even when this one is booked.
    const more = status === 'confirmed' ? await rest(await phi.getCall(callId) || {}, { id: saved?.id }, phi) : null;
    await phi.upsertCall(callId, {
      outcome: status === 'confirmed' ? 'booked' : status === 'failed' ? 'failed' : 'pending_confirmation',
      reason: `${args.new_patient ? 'New patient' : 'Existing patient'}: ${KIND_LABEL[kind]}`,
      // A confirmed booking needs nothing from the desk; anything else does.
      follow_up_status: status === 'confirmed' && !more.waiting ? 'booked' : 'open'
    });
    if (status === 'pending') {
      // The answer may have landed between the last look and the line above.
      const b = await phi.getBookingByAppointment(appt.id);
      if (b?.status === 'confirmed') await settleConfirmed(b, ctx);
      else if (b?.status === 'failed') await settleFailed(b, ctx, b.failure_reason || 'pms_write_failed', { defer: true });
    }
    const when = spokenTime(slot.time, office.timezone);
    if (status === 'confirmed') return { ok: true, status, time: when };
    if (status === 'failed') {
      await phi.addMessage({ office_id: office.id, retell_call_id: callId, reason: 'callback', urgency: 'high', booking_ref: String(appt.id), caller_expects_call: true, note: `Booking write-back failed for ${when}` });
      return { ok: false, status, say: 'The schedule did not accept it. Tell the caller the team will call shortly to lock in a time.' };
    }
    return { ok: true, status: 'pending', time: when, say: 'Say it has been sent to the schedule and a text will confirm.' };
  },

  async get_upcoming_appointments(args, ctx) {
    const { office, callId, phi, nex, now } = ctx;
    if (!isLive(office)) return REQUEST_ONLY;
    const pid = (await phi.getRef(callId, args.patient_ref))?.patient_id;
    if (!pid) return { ok: false, say: 'I need to verify the patient first.' };
    const start = now().toISOString();
    const end = new Date(now().getTime() + 180 * 86400000).toISOString();
    const appts = await nex.listAppointments(nexLoc(office), { patientId: pid, start, end });
    const out = [];
    for (const a of appts.slice(0, 3)) {
      const ref = newRef('appt');
      await phi.putRef(callId, ref, { appointment_id: a.id, start_time: a.start_time, end_time: a.end_time, provider_id: a.provider_id });
      out.push({ appointment_ref: ref, time: spokenTime(a.start_time, office.timezone) });
    }
    await phi.addEvent(callId, 'tool.get_upcoming_appointments', String(out.length), {});
    return { ok: true, appointments: out };
  },

  async request_change(args, ctx) {
    const { office, callId, phi } = ctx;
    const appt = await phi.getRef(callId, args.appointment_ref);
    if (!appt) return { ok: false, say: 'I could not find that appointment. Take a message instead.' };
    const call = await phi.getCall(callId);
    await phi.addMessage({
      office_id: office.id, retell_call_id: callId, reason: 'callback', urgency: 'normal',
      callback_number: call?.from_number,
      note: `${args.action === 'cancel' ? 'Cancel' : 'Reschedule'} request for ${spokenTime(appt.start_time, office.timezone)}` +
        (args.preferred_times?.length ? `; prefers ${args.preferred_times.join(', ')}` : '')
    });
    await phi.addEvent(callId, 'tool.request_change', args.action, {});
    await phi.upsertCall(callId, { outcome: 'message_taken', intent: 'reschedule_cancel', follow_up_status: 'open',
      reason: args.action === 'cancel' ? 'Cancel appointment' : 'Reschedule appointment' });
    return { ok: true, say: `Tell the caller the team will confirm the ${args.action} by text or call.` };
  },

  /**
   * Cancel or move an existing appointment in the PMS, when the office allows it and the
   * visit isn't too close. Anything else (rule off, too close, PMS refuses, no slot) falls
   * back to request_change, so the caller always gets a next step.
   */
  async change_appointment(args, ctx) {
    const { office, callId, phi, nex, now } = ctx;
    if (!isLive(office)) return REQUEST_ONLY;
    const action = args.action === 'cancel' ? 'cancel' : 'reschedule';
    const appt = await phi.getRef(callId, args.appointment_ref);
    if (!appt) return { ok: false, say: 'I could not find that appointment. Take a message instead.' };
    const rules = bookingRules(office);
    const hoursAway = (new Date(appt.start_time).getTime() - now().getTime()) / 3600000;
    const allowed = action === 'cancel' ? rules.self_cancel : rules.self_reschedule;
    const slot = action === 'reschedule' && args.slot_id ? await phi.getRef(callId, args.slot_id) : null;
    const fallback = async (why) => {
      await phi.addEvent(callId, 'tool.change_appointment', `request:${why}`, { action });
      const prefs = slot ? [spokenTime(slot.time, office.timezone)] : (args.preferred_times || []);
      const r = await handlers.request_change({ ...args, action, preferred_times: prefs }, ctx);
      return { ...r, mode: 'request' };
    };
    if (!allowed) return fallback('rule_off');
    if (hoursAway < rules.change_min_hours) return fallback('too_close');
    if (action === 'reschedule' && (!slot || (appt.provider_id && slot.provider_id && String(slot.provider_id) !== String(appt.provider_id)))) return fallback('no_slot');

    const patch = action === 'cancel' ? { cancelled: true }
      : { start_time: slot.time, end_time: slot.end_time, ...(slot.operatory_id ? { operatory_id: slot.operatory_id } : {}) };
    try {
      await nex.updateAppointment(nexLoc(office), appt.appointment_id, patch);
    } catch (e) {
      if (e.code === 'slot_unavailable') return { ok: false, status: 'slot_unavailable', say: 'That time was just taken. Offer the other time or check again.' };
      return fallback(e.code || 'pms_error');
    }
    // Keyed apart from bookings so the NexHealth result webhook can find the call (router.js handleChangeResult).
    await phi.saveBooking({ office_id: office.id, retell_call_id: callId, nexhealth_appointment_id: `change:${appt.appointment_id}`,
      appointment_kind: action, start_time: slot?.time || appt.start_time, status: isSandbox(office, ctx.env) ? 'confirmed' : 'pending' });
    // The sandbox practice never answers, so only real ones are watched for an answer.
    if (!isSandbox(office, ctx.env)) await track(ctx, `change:${appt.appointment_id}`);
    await phi.addEvent(callId, 'tool.change_appointment', action, {});
    const was = spokenTime(appt.start_time, office.timezone);
    await phi.upsertCall(callId, { intent: 'reschedule_cancel', outcome: action === 'cancel' ? 'cancelled' : 'rescheduled',
      ...((await phi.getCall(callId))?.emergency_tier ? {} : { follow_up_status: 'none', reason: action === 'cancel' ? 'Cancelled appointment' : 'Moved appointment' }) }); // an urgent caller still needs a person
    if (action === 'cancel') return { ok: true, status: 'cancelled', was, say: 'Say the appointment is cancelled and they will get a text confirming. Offer to book a new time.' };
    return { ok: true, status: 'rescheduled', was, time: spokenTime(slot.time, office.timezone), say: 'Say it is moved to the new time and a text will confirm.' };
  },

  // The caller is waiting and Retell gives up after 7 seconds, so telling a person comes first: the records are written
  // alongside, every step has a time limit, and a record that fails is reported but never stops the page.
  async escalate_emergency(args, ctx) {
    const { office, callId, phi, notifier, now } = ctx;
    const d = office.dental || {}; const onCall = d.on_call || {};
    const quick = (p, or) => within(p, 800).catch(() => or);
    const [call, triedRef] = await Promise.all([quick(phi.getCall(callId), null), quick(phi.getRef(callId, 'urgent_transfer_tried'), null)]);
    const desk = toE164((d.staff_transfer?.enabled && d.staff_transfer.number) || d.office_transfer_number);
    const from = call?.from_number || newCallRow(office, ctx.call).from_number;
    const phone = toE164(args.callback_number) || toE164(from) || null;
    const cell = onCall.enabled ? toE164(onCall.transfer_number) : null;
    const tier = Number(args.tier) === 1 ? 1 : 2;
    const sentToEr = tier === 1 || call?.emergency_tier === 1; // once told to go to the ER, the call stays marked that way
    const facts = { ...(call ? {} : newCallRow(office, ctx.call)), intent: 'emergency', emergency_tier: sentToEr ? 1 : 2, follow_up_status: 'open',
      reason: sentToEr ? 'Emergency: sent to ER / 911' : 'Urgent dental problem', ...(args.patient_name ? { caller_name: String(args.patient_name).slice(0, 80) } : {}) };
    const records = Promise.allSettled([
      phi.addMessage({ office_id: office.id, retell_call_id: callId, reason: 'callback', urgency: 'emergency',
        caller_name: args.patient_name, callback_number: toE164(args.callback_number) || from,
        note: `Tier ${tier}: ${String(args.summary || '').slice(0, 200)}` }),
      phi.upsertCall(callId, facts)
    ]);
    const { isOpen } = require('../lib/time');
    const open = isOpen(office.business_hours, office.timezone, now());
    // One try per call: a phone that rang out is not rung again.
    const number = tier !== 2 || triedRef ? null : open ? desk : onCall.mode === 'transfer' ? cell : null;
    const toCell = !!number && !open;
    const marked = number ? quick(phi.putRef(callId, 'urgent_transfer_tried', { phone })) : null;
    // Connecting to the on-call cell: text it too. Its voicemail would look like "connected" to us.
    const page = notifier && (!number || toCell)
      ? await notifier.page(office, { kind: tier === 1 ? 'emergency_er_advised' : toCell ? 'urgent_connecting' : 'urgent_dental', callId, phone, tier }) : null;
    let result;
    if (number) {
      await marked;
      result = { action: 'transfer', transfer_number: number, say: 'Say you are connecting them and use transfer_call. If it does not connect, call escalate_emergency again with tier 2.' };
    } else {
      // Only promise a call back once a person has really been told (src/notify/page.js).
      const worse = 'If it gets worse, go to urgent care or the ER.';
      if (tier === 1) result = { action: 'advised_er' };
      else if (page?.reached && page.on_call) {
        const mins = onCall.callback_minutes || 30;
        result = { action: 'callback_promised', callback_within_minutes: mins, say: `Say the dentist on call has been alerted and will call back within ${mins} minutes. ${worse}` };
      } else if (open) {
        result = { action: 'flagged_for_team', say: page?.reached ? `Say the team has been alerted and will call back as soon as they can today. ${worse}`
          : `Say you marked this urgent for the team and they will call back today. Do not promise a time. ${worse}` };
      } else result = { action: 'flagged_for_team', say: 'Advise urgent care or ER if it worsens; the team will call when the office opens. Do not promise a call back tonight.' };
    }
    // The facts again, in case the first write failed.
    const last = Promise.allSettled([phi.addEvent(callId, 'tool.escalate_emergency', result.action, { tier }),
      records.then(() => phi.upsertCall(callId, { ...facts, outcome: number ? 'transferred' : sentToEr ? 'advised_er' : 'message_taken' }))]);
    const done = await quick(Promise.all([records, last]), null);
    const lost = !done || done[0][0].status === 'rejected' || done[1][1].status === 'rejected';
    if (lost) await within(report(ctx, 'tool_failed', { office, code: 'escalate_emergency_record', defer: true }), 300).catch(() => {});
    log.info('emergency escalated', { call_id: callId, office_id: office.id, tier, outcome: result.action });
    return { ok: true, ...result };
  },

  // "Can I talk to someone?" Transfers only while the office is open and the office has
  // switched staff transfers on with a number; otherwise the agent takes a message.
  // One attempt per call, so a ringing-out desk line never loops.
  async transfer_to_staff(args, ctx) {
    const { office, callId, phi, now } = ctx;
    const { isOpen } = require('../lib/time');
    const d = office.dental || {}; const st = d.staff_transfer || {};
    const number = toE164(st.number || d.office_transfer_number);
    const open = isOpen(office.business_hours, office.timezone, now());
    const summary = String(args.summary || '').slice(0, 160);
    const tried = await phi.getRef(callId, 'staff_transfer_tried');
    const call = await phi.getCall(callId);
    const patch = { reason: call?.reason || `Asked for a person${summary ? `: ${summary}` : ''}`.slice(0, 80) };
    if (args.caller_name && !call?.caller_name) patch.caller_name = String(args.caller_name).slice(0, 80);
    let result;
    if (tried) result = { action: 'take_message', say: 'The transfer did not connect. Apologize once, take a message with urgency high, and say the team will call back soon.' };
    else if (!st.enabled || !number) result = { action: 'take_message', say: 'Take a message with urgency high and say the team will call back soon.' };
    else if (!open) result = { action: 'take_message', say: 'The office is closed. Take a message with urgency high and say the team will call back when the office opens.' };
    else {
      await phi.putRef(callId, 'staff_transfer_tried', true);
      result = { action: 'transfer', transfer_number: number };
    }
    await phi.upsertCall(callId, patch);
    await phi.addEvent(callId, 'tool.transfer_to_staff', result.action, {});
    return { ok: true, ...result };
  },

  async take_message(args, ctx) {
    const { office, callId, phi } = ctx;
    const call = await phi.getCall(callId);
    await phi.addMessage({
      office_id: office.id, retell_call_id: callId, reason: args.reason || 'other', urgency: args.urgency === 'high' ? 'high' : 'normal',
      caller_name: args.name, callback_number: toE164(args.callback_number) || call?.from_number,
      note: String(args.note || '').slice(0, 300), preferred_language: args.preferred_language
    });
    await phi.addEvent(callId, 'tool.take_message', args.reason || 'other', {});
    const patch = { follow_up_status: 'open' };
    if (!call?.outcome) patch.outcome = 'message_taken';
    if (!call?.reason) patch.reason = `Message: ${String(args.reason || 'other').replace(/_/g, ' ')}`;
    if (args.name && !call?.caller_name) patch.caller_name = String(args.name).slice(0, 80);
    await phi.upsertCall(callId, patch);
    // An urgent transfer rang out and Ava took a message instead of escalating again: tell a person now.
    if (call?.emergency_tier && ctx.notifier && await phi.getRef(callId, 'urgent_transfer_tried')) {
      const p = await ctx.notifier.page(office, { kind: 'urgent_dental', callId, phone: toE164(args.callback_number) || toE164(call.from_number), once: true });
      if (p.reached) return { ok: true, say: 'Say the team has been alerted and will call back as soon as they can. If it gets worse, go to urgent care or the ER.' };
      return { ok: true, say: 'Say you marked this urgent for the team. Do not promise a time. If it gets worse, go to urgent care or the ER.' };
    }
    return { ok: true, say: 'Confirm the team will call back, and when (next business day if closed).' };
  },

  // ---- Outbound reactivation tools ----
  async verify_identity(args, ctx) {
    const { office, callId, phi, nex, call, campaigns } = ctx;
    const cid = call?.metadata?.campaign_id; const tid = call?.metadata?.target_id;
    if (cid && tid && campaigns) return verifyCampaignTarget(args, { office, callId, phi, campaigns, cid, tid });
    const pid = call?.metadata?.nexhealth_patient_id;
    if (!pid || !nex) return { ok: false, verified: false };
    const p = await nex.getPatient(nexLoc(office), pid);
    const verified = !!p && p.bio?.date_of_birth === args.date_of_birth;
    await phi.addEvent(callId, 'tool.verify_identity', verified ? 'verified' : 'failed', {});
    if (!verified) return { ok: true, verified: false };
    const ref = newRef('pt');
    await phi.putRef(callId, ref, { patient_id: p.id });
    await phi.upsertCall(callId, { nexhealth_patient_id: String(p.id) });
    return { ok: true, verified: true, patient_ref: ref };
  },

  async record_opt_out(args, ctx) {
    const { office, callId, phi, call } = ctx;
    // Outbound: the patient is to_number. Inbound: from_number.
    const phone = toE164(call?.direction === 'outbound' ? call?.to_number : call?.from_number);
    const source = args.reason === 'left_practice' ? 'left_practice' : args.reason === 'wrong_number' ? 'wrong_number' : 'verbal_on_call';
    if (phone) {
      await phi.addOptOut(office.id, phone, 'all', source);
      await phi.revokeConsent(office.id, phone, source);
    }
    await phi.addEvent(callId, 'tool.record_opt_out', args.reason || 'verbal', {});
    await phi.upsertCall(callId, args.reason === 'wrong_number'
      ? { outcome: 'wrong_person', follow_up_status: 'none', reason: 'Outreach: wrong number', caller_name: null }
      : { outcome: 'opted_out', follow_up_status: 'none', reason: args.reason === 'left_practice' ? 'Outreach: left the practice' : 'Outreach: asked not to be called' });
    return { ok: true };
  },

  async record_callback_time(args, ctx) {
    const { office, callId, phi, call } = ctx;
    const when = String(args.when || '').slice(0, 60);
    await phi.addMessage({ office_id: office.id, retell_call_id: callId, reason: 'callback', urgency: 'normal',
      callback_number: toE164(call?.to_number), note: `Reactivation: call back ${when}` });
    await phi.addEvent(callId, 'tool.record_callback_time', 'ok', {});
    const row = await phi.getCall(callId);
    if (!row?.outcome || row.outcome === 'message_taken') {
      await phi.upsertCall(callId, { outcome: 'callback_requested', follow_up_status: 'open', reason: `Outreach: call back ${when}`.slice(0, 80) });
    }
    return { ok: true, say: 'Thank them and say the team will call at that time.' };
  },

  async record_sms_consent(args, ctx) {
    const { office, callId, phi } = ctx;
    // "This number" = the caller ID unless they gave a different, valid number.
    const phone = toE164(args.phone) || (await phi.getCall(callId))?.from_number || null;
    if (!phone) return { ok: false, say: 'Confirm the mobile number digit by digit.' };
    const scope = args.scope === 'appointments_and_recall' ? 'appointments_and_recall' : 'appointments';
    if (args.consented) {
      await phi.addConsent({
        office_id: office.id, phone_e164: phone, channel: 'sms', scope, consent_type: 'prior_express',
        source: 'inbound_call', evidence_ref: callId, disclosure_text: SMS_CONSENT_TEXT[scope]
      });
    }
    await phi.addEvent(callId, 'tool.record_sms_consent', args.consented ? 'granted' : 'declined', { scope });
    return { ok: true };
  }
};

const normName = (x) => String(x || '').toLowerCase().normalize('NFKD').replace(/[^a-z]/g, '');
function normDob(x) {
  const s = String(x || '').trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s);
  return m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : '';
}

/**
 * Outreach identity check against the campaign target (from the office's PMS export).
 * Birthdate when the export had one; last name only when it didn't. Nothing about the
 * patient is returned to the agent. Two failed tries and the agent stops.
 */
async function verifyCampaignTarget(args, { office, callId, phi, campaigns, cid, tid }) {
  const t = await campaigns.getTarget(cid, tid);
  if (!t || t.office_id !== office.id) return { ok: false, verified: false };
  const tries = Number(await phi.getRef(callId, 'verify_tries') || 0);
  if (tries >= 2) return { ok: true, verified: false, say: 'Do not try again. Use the someone-else line and end the call.' };
  if (!t.dob && !args.last_name) return { ok: true, verified: false, try_last_name: true, say: 'Ask for their last name, then call verify_identity with last_name.' };
  let verified = false; let method = 'dob';
  if (t.dob) verified = !!args.date_of_birth && normDob(args.date_of_birth) === t.dob;
  else { method = 'last_name'; verified = !!t.last_name && normName(args.last_name) === normName(t.last_name); }
  await phi.putRef(callId, 'verify_tries', tries + 1);
  await phi.addEvent(callId, 'tool.verify_identity', verified ? 'verified' : 'failed', { method });
  if (verified) await phi.upsertCall(callId, { identity_verified: method });
  return { ok: true, verified };
}

/**
 * No dead air. A caller is waiting in silence while a tool runs, so:
 *   - schedule reads get a short time budget; past it the agent stops waiting and offers
 *     a callback request (the read keeps running but its answer is not used);
 *   - a schedule read asked for a third time on one call is not run again;
 *   - writes (book_appointment, messages) are never cut short here: the NexHealth client
 *     has its own per-request timeout, and book_appointment turns that into a request.
 */
const SCHEDULE_READS = new Set(['lookup_patient', 'find_open_slots', 'get_upcoming_appointments']);
const MAX_READS_PER_CALL = 2;
const SLOW = {
  ok: false, slow: true,
  say: 'The schedule is slow right now. Don\'t keep the caller waiting or say you are still checking. ' +
    'Offer to send a request so the team calls back with a time, then call book_appointment without slot_id.'
};

function readBudgetMs(env = {}) {
  const n = Number(env.DENTAL_TOOL_BUDGET_MS);
  return Number.isFinite(n) && n > 0 ? n : 4500;
}

async function runTool(name, args, ctx) {
  const h = handlers[name];
  if (!h) return { ok: false, say: 'Sorry, I can\'t do that. Let me take a message.' };
  try {
    if (!SCHEDULE_READS.has(name)) return await h(args || {}, ctx);
    const key = `tool_count:${name}`;
    const n = Number(await ctx.phi.getRef(ctx.callId, key) || 0);
    if (n >= MAX_READS_PER_CALL) {
      await ctx.phi.addEvent(ctx.callId, `tool.${name}`, 'capped', {});
      return { ...SLOW, say: 'You already checked twice. Don\'t check again: offer to send a request so the team calls back, then call book_appointment without slot_id.' };
    }
    await ctx.phi.putRef(ctx.callId, key, n + 1);
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(() => resolve(SLOW), readBudgetMs(ctx.env)); });
    const work = Promise.resolve().then(() => h(args || {}, ctx));
    work.catch(() => {}); // a late failure after we gave up is already answered
    const out = await Promise.race([work, late]).finally(() => clearTimeout(timer));
    if (out === SLOW) {
      log.warn('tool slow', { tool: name, call_id: ctx.callId });
      await report(ctx, 'tool_failed', { office: ctx.office, code: `${name}_slow`, defer: true });
      await ctx.phi.addEvent(ctx.callId, `tool.${name}`, 'timeout', {});
    }
    return out;
  } catch (e) {
    log.error('tool failed', { tool: name, call_id: ctx.callId, error_code: e.code || e.name });
    await report(ctx, name === 'book_appointment' ? 'booking_failed' : 'tool_failed', { office: ctx.office, code: `${name}_${e.code || e.name}`, defer: true });
    if (e.code === 'timeout' && SCHEDULE_READS.has(name)) return SLOW;
    return { ok: false, say: 'Apologize once, then take a message with take_message.' };
  }
}

/** A usable email or null. Spoken forms ("jane at gmail dot com") are normalised by the model; we only validate. */
function cleanEmail(v) {
  const e = String(v || '').trim().toLowerCase().replace(/\s+/g, '');
  return /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/.test(e) ? e : null;
}

/** The first record of a call, from what Retell sends with every request. The patient is always "from". */
function newCallRow(office, call = {}) {
  const out = call.direction === 'outbound';
  return { office_id: office.id, direction: call.direction || 'inbound', from_number: out ? call.to_number : call.from_number, to_number: out ? call.from_number : call.to_number };
}

module.exports = { runTool, newCallRow, handlers, SMS_CONSENT_TEXT, SCHEDULE_READS, bookingRules };
