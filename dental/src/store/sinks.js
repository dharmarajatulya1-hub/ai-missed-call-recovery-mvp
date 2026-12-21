/**
 * Side-effect sinks with memory implementations for local runs/tests.
 *
 * notifier.page(office, {kind, callId})
 *   Production: SMS to the on-call phone via a BAA-covered sender (Retell SMS if
 *   its BAA covers SMS, or Twilio with a HIPAA account). The text carries NO PHI:
 *   "Svaraa: urgent dental call for <office>. Details: https://app.svaraa.co/c/<id>"
 *   (portal requires login + MFA).
 *
 * recordings.save({officeId, callId, url}) -> s3 key
 *   Production: stream Retell's recording_url into s3://<phi-bucket>/recordings/...
 *   with SSE-KMS, then let Retell's retention delete its copy.
 *
 * metrics.increment(officeId, day, counts)
 *   Production: upsert into Supabase public.dental_daily_metrics (PHI-free).
 */
function createMemorySinks() {
  const pages = []; const saved = []; const expired = []; const counters = new Map(); const alerts = []; const digests = [];
  return {
    alerter: {
      alerts, digests,
      async callAlert(office, evt) { alerts.push({ office_id: office.id, to: office.alert_email, ...evt }); return true; },
      async sendDigest(office, mail) { digests.push({ office_id: office.id, to: [office.alert_email], ...mail }); return true; }
    },
    notifier: { pages, async page(office, evt) { pages.push({ office_id: office.id, ...evt }); } },
    recordings: { saved, expired, async expire({ key }) { expired.push(key); }, async save({ officeId, callId }) { const key = `recordings/${officeId}/${callId}.wav`; saved.push(key); return key; } },
    metrics: {
      counters,
      async increment(officeId, day, counts) {
        const k = `${officeId}:${day}`; const cur = counters.get(k) || {};
        for (const [f, n] of Object.entries(counts)) cur[f] = (cur[f] || 0) + n;
        counters.set(k, cur);
      }
    }
  };
}
module.exports = { createMemorySinks };
