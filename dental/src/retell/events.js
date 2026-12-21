/**
 * Retell call lifecycle webhooks: call_started, call_ended, call_analyzed.
 * Idempotent (Retell may retry or duplicate). Return 204 quickly.
 * PHI goes to the PHI store only. Supabase gets PHI-free counters via `metrics`.
 */
const { localDate } = require('../lib/time');
const { toE164 } = require('../lib/phone');
const { isSpamCall } = require('../lib/spam');
const { handleOutreachCallEnded } = require('../outbound/runner');
const { maybeTextBack } = require('../sms/texting');
const { maybeStaffText } = require('../sms/staff-alerts');
const { maybeBookingText } = require('../sms/booking-confirm');
const { report } = require('../notify/ops');

// Retell's reasons for a call that broke rather than ended (docs: "disconnection_reason").
const BROKEN = new Set(['concurrency_limit_reached', 'no_concurrency_fallback', 'no_valid_payment', 'credit_exhausted', 'budget_reached', 'scam_detected',
  'registered_call_timeout', 'dial_failed', 'invalid_destination', 'sip_routing_error']);
const isBroken = (reason) => !!reason && (BROKEN.has(reason) || /^(error_|telephony_provider_)/.test(reason));

// Stored from_number is always the patient / other party (inbound: caller; outbound: who we dialed).
function party(call) {
  return call.direction === 'outbound' ? { from_number: call.to_number, to_number: call.from_number } : { from_number: call.from_number, to_number: call.to_number };
}

/**
 * PHI-free usage numbers from a Retell call object (present on call_ended /
 * call_analyzed and on GET /v2/get-call). call_cost.combined_cost is in cents.
 */
function usageFrom(call) {
  const out = {};
  const cost = call.call_cost;
  if (cost && typeof cost.combined_cost === 'number') {
    out.cost_cents = Math.round(cost.combined_cost * 1000) / 1000;
    out.cost_products = (cost.product_costs || []).map((p) => ({ product: String(p.product), cents: Number(p.cost) || 0 }));
  }
  const tok = call.llm_token_usage;
  if (tok && Array.isArray(tok.values)) {
    out.llm_tokens = tok.values.reduce((a, b) => a + (Number(b) || 0), 0);
    out.llm_requests = tok.num_requests ?? tok.values.length;
  }
  const e2e = call.latency?.e2e;
  if (e2e && typeof e2e.p50 === 'number') {
    out.latency_p50_ms = Math.round(e2e.p50);
    if (typeof e2e.p90 === 'number') out.latency_p90_ms = Math.round(e2e.p90);
  }
  return out;
}

const ACTIONABLE_INTENTS = new Set(['new_patient', 'existing_booking', 'reschedule_cancel', 'insurance', 'emergency', 'billing', 'records']);

async function handleCallEvent(payload, deps) {
  const { phi, officeStore, metrics, recordings, alerter } = deps;
  const { event, call = {} } = payload;
  const id = call.call_id;
  if (!id) return;
  const officeId = call.metadata?.office_id || null;
  const existing = await phi.getCall(id);

  if (event === 'call_started') {
    await phi.upsertCall(id, {
      office_id: officeId, direction: call.direction || 'inbound',
      ...party(call),
      started_at: call.start_timestamp ? new Date(call.start_timestamp).toISOString() : new Date().toISOString()
    });
  } else if (event === 'call_ended') {
    const patch = {
      office_id: officeId || existing?.office_id,
      from_number: party(call).from_number || existing?.from_number,
      to_number: party(call).to_number || existing?.to_number,
      direction: call.direction || existing?.direction || 'inbound',
      ended_at: call.end_timestamp ? new Date(call.end_timestamp).toISOString() : new Date().toISOString(),
      duration_seconds: call.start_timestamp && call.end_timestamp ? Math.round((call.end_timestamp - call.start_timestamp) / 1000) : null,
      disconnection_reason: call.disconnection_reason || null,
      transcript: call.transcript || null,
      ...usageFrom(call)
    };
    if (!existing?.outcome && (call.transcript || '').length < 20) {
      patch.outcome = call.direction === 'outbound' ? (call.disconnection_reason === 'voicemail_reached' ? 'voicemail' : 'no_answer') : 'abandoned';
    } else if (!existing?.outcome && call.disconnection_reason === 'voicemail_reached') patch.outcome = 'voicemail';
    // A completed warm transfer: the team took the call live.
    if (call.disconnection_reason === 'call_transfer' && (!existing?.outcome || existing.outcome === 'transferred' || (existing.outcome === 'message_taken' && existing.emergency_tier))) {
      patch.outcome = 'transferred';
      if (!existing?.follow_up_status || existing.follow_up_status === 'none') patch.follow_up_status = 'none';
    }
    // An urgent transfer that never connected: the caller is still waiting for a person, so page someone.
    const unmet = call.disconnection_reason !== 'call_transfer' && existing?.emergency_tier
      && (await phi.getRef(id, 'urgent_transfer_tried') || (existing.outcome === 'transferred' ? {} : null));
    if (unmet && existing.outcome === 'transferred') { patch.outcome = 'message_taken'; patch.follow_up_status = 'open'; }
    const row = await phi.upsertCall(id, patch);
    if (unmet && deps.notifier && row.office_id) {
      const office = await officeStore.getById(row.office_id);
      if (office) await deps.notifier.page(office, { kind: 'urgent_dental', callId: id, phone: unmet.phone || toE164(row.from_number), once: true });
    }
    if (call.disconnection_reason === 'call_transfer' && existing?.emergency_tier) await deps.notifier?.settle?.(id, deps.now ? deps.now() : new Date());
    if (isBroken(call.disconnection_reason)) await report(deps, 'call_failed', { officeId: row.office_id, code: call.disconnection_reason });
    // Missed-call text-back (off unless SMS_SENDING=1 and the office switched it on; src/sms/texting.js).
    if (row?.outcome === 'abandoned' && row.office_id && deps.sms) {
      try {
        const office = await officeStore.getById(row.office_id);
        if (office) await maybeTextBack({ office, call: row, deps, now: deps.now ? deps.now() : new Date() });
      } catch (e) {
        require('../lib/log').warn('text-back failed', { call_id: id, error_code: e.code || e.name });
        await report(deps, 'text_failed', { officeId: row.office_id, code: `text_back_${e.code || e.name}` });
      }
    }
    if (call.metadata?.campaign_id) {
      try { await handleOutreachCallEnded(call, row, deps, deps.now ? deps.now() : new Date()); }
      catch (e) {
        require('../lib/log').warn('outreach result failed', { call_id: id, error_code: e.code || e.name });
        await report(deps, 'webhook_failed', { officeId: row?.office_id, code: `outreach_result_${e.code || e.name}` });
      }
    }
    if (call.recording_url && recordings) {
      // Copy to our encrypted bucket right away; Retell retention may delete its copy.
      const key = await recordings.save({ officeId: patch.office_id, callId: id, url: call.recording_url });
      await phi.upsertCall(id, { recording_s3_key: key });
      if (!key) await report(deps, 'recording_failed', { officeId: patch.office_id, code: 'recording_copy' });
    }
  } else if (event === 'call_analyzed') {
    const a = call.call_analysis || {};
    const c = a.custom_analysis_data || {};
    const sentiment = { Positive: 'positive', Negative: 'negative', Neutral: 'neutral' }[a.user_sentiment] || null;
    const intent = existing?.intent || c.intent || null;
    const patch = { summary: a.call_summary || null, sentiment, intent, language: c.language || null, ...usageFrom(call) };
    // Safety net: a caller who wanted something but got no tool-backed outcome
    // (e.g. the agent said "sent" without calling book_appointment) must still
    // land in the team's follow-up queue, never as "no action needed".
    if (ACTIONABLE_INTENTS.has(intent) && !existing?.outcome && (!existing?.follow_up_status || existing.follow_up_status === 'none')) {
      patch.follow_up_status = 'open';
      patch.outcome = 'needs_review';
    }
    // Same safety net for outreach: the patient wanted a visit or a call back, but no tool recorded it.
    const rr = c.reactivation_result;
    if (existing?.direction === 'outbound' && ['wants_appointment', 'callback_later'].includes(rr) &&
        !['requested', 'callback_requested', 'opted_out', 'wrong_person'].includes(existing.outcome) &&
        (!existing.follow_up_status || existing.follow_up_status === 'none')) {
      patch.follow_up_status = 'open';
      patch.outcome = 'needs_review';
    }
    const updated = await phi.upsertCall(id, patch);
    if (metrics && !existing?.metrics_counted) {
      const office = updated.office_id ? await officeStore.getById(updated.office_id) : null;
      if (office) {
        const day = localDate(new Date(updated.started_at || Date.now()), office.timezone);
        await metrics.increment(office.id, day, {
          calls: 1,
          booked: updated.outcome === 'booked' ? 1 : 0,
          requested: ['requested', 'pending_confirmation'].includes(updated.outcome) ? 1 : 0,
          messages: updated.outcome === 'message_taken' ? 1 : 0,
          emergencies: updated.emergency_tier ? 1 : 0,
          spanish_calls: updated.language === 'es' ? 1 : 0
        });
        await phi.upsertCall(id, { metrics_counted: true });
      }
    }
    await sendAlert(updated, { phi, officeStore, alerter, ops: deps.ops });
    // After-call text to the office's own staff (off unless STAFF_TEXT_ALERTS=1 and the office listed numbers).
    if ((deps.staffSms || alerter) && updated?.office_id) {
      try {
        const office = await officeStore.getById(updated.office_id);
        if (office) await maybeStaffText({ office, call: updated, deps });
      } catch (e) {
        require('../lib/log').warn('staff text failed', { call_id: id, error_code: e.code || e.name });
        await report(deps, 'text_failed', { officeId: updated.office_id, code: `staff_${e.code || e.name}` });
      }
    }
    // Booking confirmation text to the patient (off unless SMS_SENDING=1 and the office switch; src/sms/booking-confirm.js).
    if (deps.sms && updated?.outcome === 'booked' && updated.office_id) {
      try {
        const office = await officeStore.getById(updated.office_id);
        if (office) await maybeBookingText({ office, call: updated, deps, now: deps.now ? deps.now() : new Date() });
      } catch (e) { require('../lib/log').warn('booking text failed', { call_id: id, error_code: e.code || e.name }); }
    }
  }
  await phi.addEvent(id, `webhook.${event}`, null, {});
  // Alerts queued while the caller was on the line go out now.
  if (event === 'call_ended' && deps.ops) await deps.ops.flush();
}

/** PHI-free "New call, view in Svaraa" email, once per call, after the summary exists. */
async function sendAlert(callRow, { phi, officeStore, alerter, ops }) {
  if (!alerter || !callRow?.office_id || callRow.outcome === 'abandoned') return;
  if (isSpamCall(callRow)) return; // spam / robocall: nothing for the team to do
  // Outreach calls alert only when the patient asked for something (a visit request, a call back, a review).
  if (callRow.direction === 'outbound' && callRow.follow_up_status !== 'open') return;
  const office = await officeStore.getById(callRow.office_id);
  if (!office || !office.alerts_enabled || !office.alert_email) return;
  if (!(await phi.claimAlert(callRow.retell_call_id))) return; // already sent (Retell retries)
  try {
    await alerter.callAlert(office, { callLogId: callRow.id, urgent: !!callRow.emergency_tier, call: callRow, waiting: await waitingCount(phi, office.id) });
  } catch (e) {
    require('../lib/log').warn('alert email failed', { office_id: office.id, error_code: e.code || e.name });
    await report({ ops }, 'email_failed', { office, code: `new_call_${e.code || e.name}` });
  }
}

/** Open call-backs for the office (counted for the alert email; a number only, no patient data). */
async function waitingCount(phi, officeId) {
  try { return (await phi.listCalls([officeId], { status: 'open', limit: 200 })).length; } catch { return undefined; }
}

module.exports = { usageFrom, handleCallEvent, waitingCount };
