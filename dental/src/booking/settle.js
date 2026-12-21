/**
 * What happens to a call when its booking finally gets an answer, or doesn't.
 *
 * Ava waits about 3 seconds for the practice system. If the answer comes later, the NexHealth webhook lands here
 * so the call shows what really happened. If none comes, the 5-minute sweep (jobs/housekeeping.js) marks it stuck.
 *
 * A person's own work always wins: once someone set the follow-up or logged a call-back, only the outcome and the
 * stuck flag change, never their status.
 */
const log = require('../lib/log');
const { report } = require('../notify/ops');

const STUCK_AFTER_MS = 15 * 60000;
const IN_CALL_MS = 10000; // younger than this, book_appointment is still on the line and handles the answer itself

const touched = (c) => !!(c.follow_up_at || c.callback_count || c.last_text_out_at);

/** Does this open call have a booking nobody confirmed? Used by the calls list and call page. */
function isStuck(call, now = Date.now()) {
  if (!call || call.follow_up_status !== 'open') return false;
  if (call.booking_stuck_at) return true;
  return call.outcome === 'pending_confirmation' && now - Date.parse(call.ended_at || call.started_at) >= STUCK_AFTER_MS;
}

const isChange = (r) => String(r.nexhealth_appointment_id || '').startsWith('change:');

/** What else on this call still needs someone, apart from `booking`. One call can hold two visits, a message and a text. */
async function rest(call, booking, phi) {
  const d = phi.callDetail ? await phi.callDetail(call.retell_call_id) : { requests: [], messages: [] };
  const others = d.requests.filter((r) => r.id !== booking?.id);
  const visits = others.filter((r) => !isChange(r));
  const out = {
    pending: visits.some((r) => r.status === 'pending'),
    failed: visits.some((r) => r.status === 'failed'),
    flagged: !!call.booking_stuck_at && others.some((r) => r.status === 'pending')
  };
  const text = !!call.last_text_at && (!call.last_text_out_at || call.last_text_at > call.last_text_out_at);
  out.waiting = out.pending || others.some((r) => ['failed', 'requested'].includes(r.status)) || out.flagged || text || !!call.emergency_tier ||
    d.messages.some((m) => m.status === 'new' && !m.send_status && !/^text/.test(m.reason || ''));
  return out;
}

/** The practice system confirmed the visit after Ava stopped waiting. `wasFailed`: it had said no first. */
async function settleConfirmed(booking, deps, { wasFailed = false } = {}) {
  const { phi, officeStore } = deps;
  const call = booking?.retell_call_id ? await phi.getCall(booking.retell_call_id) : null;
  if (!call) return;
  const openWithoutStaff = call.outcome === 'booked' && call.follow_up_status === 'open' && !touched(call); // maybe only waiting for this one
  if (call.outcome !== 'pending_confirmation' && !call.booking_stuck_at && !openWithoutStaff && !(wasFailed && call.outcome === 'failed')) return;
  let recheck = false;
  if (wasFailed) {
    // The team was told to book it by hand. Take that back before someone books it twice.
    const told = phi.closeBookingMessages ? await phi.closeBookingMessages(call.retell_call_id, booking.nexhealth_appointment_id) : [];
    recheck = touched(call) || told.some((m) => m.caller_expects_call);
    if (recheck) {
      await phi.addMessage({ office_id: booking.office_id, retell_call_id: call.retell_call_id, reason: 'callback', urgency: 'high',
        note: 'This visit is in the schedule after all. If someone already booked it by hand, remove the double. Then let the patient know the time.' });
    }
  }
  const more = await rest(call, booking, phi);
  const patch = { booking_stuck_at: more.flagged ? call.booking_stuck_at : null };
  if (['pending_confirmation', 'failed'].includes(call.outcome)) patch.outcome = more.failed ? 'failed' : more.pending ? 'pending_confirmation' : 'booked';
  if (recheck) patch.follow_up_status = 'open';
  else if (call.follow_up_status === 'open' && !touched(call) && !more.waiting) patch.follow_up_status = 'booked';
  const updated = await phi.upsertCall(call.retell_call_id, patch);
  // The confirmation text normally goes out when the call summary arrives. If that already happened, send it now
  // (same switches and once-per-call claim; off unless texting is on for this office).
  if (deps.sms && updated.outcome === 'booked' && updated.ended_at) {
    try {
      const office = await officeStore.getById(updated.office_id);
      if (office) await require('../sms/booking-confirm').maybeBookingText({ office, call: updated, deps, now: deps.now ? deps.now() : new Date() });
    } catch (e) { log.warn('booking text failed', { call_id: updated.retell_call_id, error_code: e.code || e.name }); }
  }
}

/** The practice system refused the visit after Ava told the caller it was sent. `defer`: a caller is still on the line. */
async function settleFailed(booking, deps, reason, { defer = false } = {}) {
  const { phi } = deps;
  await report(deps, 'booking_failed', { officeId: booking?.office_id, code: reason, defer });
  const call = booking?.retell_call_id ? await phi.getCall(booking.retell_call_id) : null;
  if (!call) return;
  const inCall = call.outcome !== 'pending_confirmation' && Date.now() - Date.parse(booking.created_at || 0) < IN_CALL_MS;
  if (inCall) return; // book_appointment sees this answer itself and tells the caller
  await phi.addMessage({ office_id: booking.office_id, retell_call_id: call.retell_call_id, reason: 'callback', urgency: 'high', booking_ref: String(booking.nexhealth_appointment_id),
    note: 'The visit did not reach the schedule, but the caller was told it was sent. Please book it and call the patient.' });
  const more = await rest(call, booking, phi);
  await phi.upsertCall(call.retell_call_id, { outcome: ['pending_confirmation', 'booked'].includes(call.outcome) ? 'failed' : call.outcome,
    follow_up_status: 'open', booking_stuck_at: more.flagged ? call.booking_stuck_at : null });
}

/** It said yes, then no. We can't tell which is true, so a person looks. */
async function settleConflict(booking, deps, reason) {
  const { phi } = deps;
  await report(deps, 'booking_failed', { officeId: booking.office_id, code: `after_confirmed_${reason}` });
  if (!booking.retell_call_id) return;
  await phi.addMessage({ office_id: booking.office_id, retell_call_id: booking.retell_call_id, reason: 'callback', urgency: 'high',
    note: isChange(booking) ? `The practice system confirmed the ${booking.appointment_kind === 'cancel' ? 'cancellation' : 'reschedule'}, then reported a problem with it. Please check the schedule.`
      : 'The practice system confirmed this visit, then reported a problem with it. Please check it is in the schedule.' });
  await phi.upsertCall(booking.retell_call_id, { follow_up_status: 'open' });
}

/** A cancel or move Ava made was confirmed, maybe after it was marked stuck. */
async function settleChangeConfirmed(change, deps, { wasFailed = false } = {}) {
  const { phi } = deps;
  const call = change?.retell_call_id ? await phi.getCall(change.retell_call_id) : null;
  if (!call || (!call.booking_stuck_at && !wasFailed)) return;
  if (wasFailed) { // take back "it did not reach the schedule"; if someone already acted on it, ask them to look once more
    if (phi.closeBookingMessages) await phi.closeBookingMessages(call.retell_call_id, change.nexhealth_appointment_id);
    if (touched(call)) {
      await phi.addMessage({ office_id: change.office_id, retell_call_id: call.retell_call_id, reason: 'callback', urgency: 'normal',
        note: `The ${change.appointment_kind === 'cancel' ? 'cancellation' : 'reschedule'} reached the schedule after all. Please check it is right.` });
      await phi.upsertCall(call.retell_call_id, { follow_up_status: 'open' });
      return;
    }
  }
  const more = await rest(call, change, phi);
  await phi.upsertCall(call.retell_call_id, { booking_stuck_at: more.flagged ? call.booking_stuck_at : null,
    ...(call.follow_up_status === 'open' && !touched(call) && !more.waiting ? { follow_up_status: 'none' } : {}) });
}

/** Every 5 minutes: bookings and changes with no answer after 15 minutes go to the team. */
async function sweepStuck({ deps, now = new Date() }) {
  const { phi, opsStore } = deps;
  const out = { waiting: 0, stuck: 0, settled: 0 };
  for (const p of await opsStore.pendingBookings(new Date(now.getTime() - STUCK_AFTER_MS).toISOString())) {
    out.waiting++;
    const b = await phi.getBookingByAppointment(p.appointment_id, p.retell_call_id);
    if (!b || b.status !== 'pending') { await opsStore.closeBooking(p.sk, b?.status || 'gone'); out.settled++; continue; }
    const call = p.retell_call_id ? await phi.getCall(p.retell_call_id) : null;
    // Someone already closed this one by hand after checking the schedule: leave their answer alone.
    if (call && !(touched(call) && call.follow_up_status !== 'open')) {
      await phi.upsertCall(p.retell_call_id, { booking_stuck_at: now.toISOString(), follow_up_status: 'open' });
    }
    await report(deps, 'booking_stuck', { officeId: p.office_id, code: String(p.appointment_id).startsWith('change:') ? 'change_not_confirmed' : 'visit_not_confirmed' });
    await opsStore.closeBooking(p.sk, 'stuck');
    out.stuck++;
  }
  return out;
}

module.exports = { isStuck, rest, settleConfirmed, settleFailed, settleConflict, settleChangeConfirmed, sweepStuck, STUCK_AFTER_MS };
