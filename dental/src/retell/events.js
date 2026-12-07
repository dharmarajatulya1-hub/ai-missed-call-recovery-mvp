/**
 * Retell call lifecycle webhooks: call_started, call_ended, call_analyzed.
 * Idempotent (Retell may retry or duplicate). Return 204 quickly.
 * PHI goes to the PHI store only. Supabase gets PHI-free counters via `metrics`.
 */
const { localDate } = require('../lib/time');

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

async function handleCallEvent(payload, { phi, officeStore, metrics, recordings, alerter }) {
  const { event, call = {} } = payload;
  const id = call.call_id;
  if (!id) return;
  const officeId = call.metadata?.office_id || null;
  const existing = await phi.getCall(id);

  if (event === 'call_started') {
    await phi.upsertCall(id, {
      office_id: officeId, direction: call.direction || 'inbound',
      from_number: call.from_number, to_number: call.to_number,
      started_at: call.start_timestamp ? new Date(call.start_timestamp).toISOString() : new Date().toISOString()
    });
  } else if (event === 'call_ended') {
    const patch = {
      office_id: officeId || existing?.office_id,
      from_number: call.from_number || existing?.from_number,
      to_number: call.to_number || existing?.to_number,
      direction: call.direction || existing?.direction || 'inbound',
      ended_at: call.end_timestamp ? new Date(call.end_timestamp).toISOString() : new Date().toISOString(),
      duration_seconds: call.start_timestamp && call.end_timestamp ? Math.round((call.end_timestamp - call.start_timestamp) / 1000) : null,
      disconnection_reason: call.disconnection_reason || null,
      transcript: call.transcript || null,
      ...usageFrom(call)
    };
    if (!existing?.outcome && (call.transcript || '').length < 20) patch.outcome = 'abandoned';
    await phi.upsertCall(id, patch);
    if (call.recording_url && recordings) {
      // Copy to our encrypted bucket right away; Retell retention may delete its copy.
      const key = await recordings.save({ officeId: patch.office_id, callId: id, url: call.recording_url });
      await phi.upsertCall(id, { recording_s3_key: key });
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
    await sendAlert(updated, { phi, officeStore, alerter });
  }
  await phi.addEvent(id, `webhook.${event}`, null, {});
}

/** PHI-free "New call, view in Svaraa" email, once per call, after the summary exists. */
async function sendAlert(callRow, { phi, officeStore, alerter }) {
  if (!alerter || !callRow?.office_id || callRow.direction === 'outbound' || callRow.outcome === 'abandoned') return;
  const office = await officeStore.getById(callRow.office_id);
  if (!office || !office.alerts_enabled || !office.alert_email) return;
  if (!(await phi.claimAlert(callRow.retell_call_id))) return; // already sent (Retell retries)
  try {
    await alerter.callAlert(office, { callLogId: callRow.id, urgent: !!callRow.emergency_tier });
  } catch (e) {
    require('../lib/log').warn('alert email failed', { office_id: office.id, error_code: e.code || e.name });
  }
}

module.exports = { usageFrom, handleCallEvent };
