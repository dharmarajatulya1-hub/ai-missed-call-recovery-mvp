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
const { isSandbox } = require('../lib/sandbox');

const STUCK_AFTER_MS = 15 * 60000;
const IN_CALL_MS = 10000; // younger than this, book_appointment is still on the line and handles the answer itself

const touched = (c) => !!(c.follow_up_at || c.callback_count || c.last_text_out_at);

/** Does this open call have a booking nobody confirmed? Used by the calls list and call page. */
function isStuck(call, now = Date.now()) {
  if (!call || call.follow_up_status !== 'open') return false;
  if (call.booking_stuck_at) return true;
  return call.outcome === 'pending_confirmation' && now - Date.parse(call.ended_at || call.started_at) >= STUCK_AFTER_MS;
}

/** The practice system confirmed the visit after Ava stopped waiting. */
async function settleConfirmed(booking, deps) {
  const { phi, officeStore } = deps;
  const call = booking?.retell_call_id ? await phi.getCall(booking.retell_call_id) : null;
  if (!call || (call.outcome !== 'pending_confirmation' && !call.booking_stuck_at)) return;
  const patch = { booking_stuck_at: null };
  if (call.outcome === 'pending_confirmation') patch.outcome = 'booked';
  if (call.follow_up_status === 'open' && !touched(call)) patch.follow_up_status = 'booked';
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

/** The practice system refused the visit after Ava told the caller it was sent. */
async function settleFailed(booking, deps, reason) {
  const { phi, officeStore } = deps;
  // The demo practice has no schedule behind it, so NexHealth always times out there. That is not a failed booking.
  const office = booking?.office_id ? await officeStore.getById(booking.office_id) : null;
  if (office && isSandbox(office, deps.env)) return;
  await report(deps, 'booking_failed', { officeId: booking?.office_id, code: reason });
  const call = booking?.retell_call_id ? await phi.getCall(booking.retell_call_id) : null;
  if (!call) return;
  const inCall = call.outcome !== 'pending_confirmation' && Date.now() - Date.parse(booking.created_at || 0) < IN_CALL_MS;
  if (inCall) return; // book_appointment sees this answer itself and tells the caller
  await phi.addMessage({ office_id: booking.office_id, retell_call_id: call.retell_call_id, reason: 'callback', urgency: 'high',
    note: 'The visit did not reach the schedule, but the caller was told it was sent. Please book it and call the patient.' });
  await phi.upsertCall(call.retell_call_id, { outcome: ['pending_confirmation', 'booked'].includes(call.outcome) ? 'failed' : call.outcome,
    follow_up_status: 'open', booking_stuck_at: null });
}

/** A cancel or move Ava made was confirmed, maybe after it was marked stuck. */
async function settleChangeConfirmed(change, deps) {
  const { phi } = deps;
  const call = change?.retell_call_id ? await phi.getCall(change.retell_call_id) : null;
  if (!call?.booking_stuck_at) return;
  await phi.upsertCall(call.retell_call_id, { booking_stuck_at: null, ...(call.follow_up_status === 'open' && !touched(call) ? { follow_up_status: 'none' } : {}) });
}

/** Every 5 minutes: bookings and changes with no answer after 15 minutes go to the team. */
async function sweepStuck({ deps, now = new Date() }) {
  const { phi, opsStore } = deps;
  const out = { waiting: 0, stuck: 0, settled: 0 };
  for (const p of await opsStore.pendingBookings(new Date(now.getTime() - STUCK_AFTER_MS).toISOString())) {
    out.waiting++;
    const b = await phi.getBookingByAppointment(p.appointment_id);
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

module.exports = { isStuck, settleConfirmed, settleFailed, settleChangeConfirmed, sweepStuck, STUCK_AFTER_MS };
