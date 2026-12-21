/**
 * Operational state (no patient names, numbers or messages, except the paused line's staff number):
 * kept in the existing <prefix>-items table over the kv interface, so it needs no new table or permission.
 *
 *   OPSALERT    <kind>#<office>#<code>#<window>   alert de-dupe + send queue (ttl 2 days)
 *   PENDINGBOOK <created_at>#<appointment id>     bookings and changes still waiting for the practice system (ttl)
 *   AIPAUSE     <office id>                       is Ava paused, who takes the calls, until when, how to put it back
 *   RETENTION   <office id>                       how long we keep recordings and transcripts + how far cleanup got
 *   JOBRUN      <job>                             last time a scheduled job finished
 *   PAUSELOCK   <office id>                       one pause / resume at a time: { owner, until }
 *   RINGING     <office id>#<caller key>          loop guard while Ava is paused (ttl)
 *   OPSCONFIG   retention                         { ready: true } once deploy/safety-setup.sh set up the bucket rule
 */
const crypto = require('node:crypto');

const DAY_S = 86400;

function createOpsStore({ kv, prefix = 'svaraa-dental' }) {
  const ITEMS = `${prefix}-items`;
  const get = (pk, sk, opts) => kv.get(ITEMS, { pk, sk }, opts);
  const set = (pk, sk, patch) => kv.update(ITEMS, { pk, sk }, { set: patch });
  const ttl = (days) => Math.floor(Date.now() / 1000) + Math.round(days * DAY_S);
  async function all(pk, sk) {
    const out = []; let startKey;
    do {
      const page = await kv.query(ITEMS, { pk: ['pk', pk], sk, startKey });
      out.push(...page.items); startKey = page.lastKey;
    } while (startKey);
    return out;
  }

  return {
    // ---- Alerts ----
    /** True for exactly one caller per key: the row keeps the first caller's nonce. */
    async claimAlert(key, row) {
      const nonce = crypto.randomUUID();
      const got = await kv.update(ITEMS, { pk: 'OPSALERT', sk: key }, { setIfMissing: { nonce, ...row, ttl: ttl(2) } });
      return got?.nonce === nonce;
    },
    markAlert: (key, patch) => set('OPSALERT', key, patch),
    listAlerts: () => all('OPSALERT'),
    /** True for one caller per try, so two overlapping ticks never send the same alert twice. The try is counted here, so a crash mid-send only loses that one. */
    async claimAlertTry(key, n, at) {
      return !!(await kv.update(ITEMS, { pk: 'OPSALERT', sk: key }, { set: { [`try_${n}`]: at, tries: n, status: 'sending', try_at: at }, condition: { notExists: `try_${n}` } }));
    },

    // ---- Bookings waiting for the practice system ----
    async trackBooking({ appointmentId, officeId, callId, at = new Date().toISOString() }) {
      await kv.put(ITEMS, { pk: 'PENDINGBOOK', sk: `${at}#${appointmentId}`, appointment_id: String(appointmentId), office_id: officeId, retell_call_id: callId, created_at: at, ttl: ttl(14) });
    },
    async pendingBookings(beforeIso) { return (await all('PENDINGBOOK', ['sk', '<', beforeIso])).filter((x) => !x.done_at); },
    closeBooking: (sk, result) => set('PENDINGBOOK', sk, { done_at: new Date().toISOString(), result, ttl: ttl(1) }),

    // ---- Pause ----
    getPause: (officeId) => get('AIPAUSE', officeId, { consistent: true }),
    setPause: (officeId, patch) => set('AIPAUSE', officeId, { ...patch, office_id: officeId, updated_at: new Date().toISOString() }),
    listPaused: async () => (await all('AIPAUSE')).filter((x) => x.paused === true || x.unsure === true),
    /** One holder at a time per office, on the real clock. Frees itself if the holder dies. */
    async leasePause(officeId, owner, ms) {
      const t = Date.now();
      return !!(await kv.update(ITEMS, { pk: 'PAUSELOCK', sk: officeId }, { set: { owner, until: t + ms }, condition: { before: ['until', t] } }));
    },
    releasePause: (officeId, owner) => kv.update(ITEMS, { pk: 'PAUSELOCK', sk: officeId }, { set: { until: 0 }, condition: { equals: ['owner', owner] } }),
    getRinging: (key) => get('RINGING', key),
    listRinging: async (officeId, nowIso) => (await all('RINGING', ['sk', 'begins_with', `${officeId}#`])).filter((x) => x.until > nowIso),
    setRinging: (key, until, patch = {}) => set('RINGING', key, { until, ...patch, ttl: ttl(1) }),

    // ---- Retention ----
    getRetention: (officeId) => get('RETENTION', officeId, { consistent: true }),
    setRetention: (officeId, patch) => set('RETENTION', officeId, { ...patch, office_id: officeId }),
    retentionReady: async () => (await get('OPSCONFIG', 'retention'))?.ready === true,
    setRetentionReady: (ready) => set('OPSCONFIG', 'retention', { ready, at: new Date().toISOString() }),

    // ---- Job heartbeats ----
    getJob: (job) => get('JOBRUN', job),
    setJob: (job, patch) => set('JOBRUN', job, patch)
  };
}

module.exports = { createOpsStore };
