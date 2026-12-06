/**
 * PHI store interface + in-memory implementation (for tests and local runs).
 * Production: createPostgresPhiStore({ query }) against RDS (sql/001_phi_schema.sql).
 *
 * Interface (all async):
 *   upsertCall(retellCallId, patch)        getCall(retellCallId)
 *   addEvent(retellCallId, type, outcome, payload)
 *   putRef(retellCallId, ref, value)       getRef(retellCallId, ref)
 *   addMessage(msg)                        listMessages(officeId)
 *   saveBooking(b) / updateBookingByAppointment(apptId, patch) / getBookingByAppointment(apptId)
 *   addConsent(c) / activeConsent(officeId, phone, channel, scope) / revokeConsent(officeId, phone, source)
 *   addOptOut(officeId, phone, channel, source) / isOptedOut(officeId, phone, channel)
 *   addOutreach(a) / outreachCount(officeId, phone, sinceIso)
 */

const crypto = require('node:crypto');
const SCOPE_RANK = { appointments: 1, appointments_and_recall: 2, marketing: 3 };

function createMemoryPhiStore() {
  const calls = new Map(); const events = []; const refs = new Map();
  const messages = []; const bookings = []; const consents = []; const optOuts = []; const outreach = [];
  return {
    _dump: () => ({ calls: [...calls.values()], events, messages, bookings, consents, optOuts, outreach }),
    async upsertCall(id, patch) {
      const cur = calls.get(id) || { retell_call_id: id, created_at: new Date().toISOString() };
      const next = { ...cur, ...patch, updated_at: new Date().toISOString() };
      calls.set(id, next); return next;
    },
    async getCall(id) { return calls.get(id) || null; },
    async addEvent(id, type, outcome, payload = {}) { events.push({ retell_call_id: id, type, outcome, payload, created_at: new Date().toISOString() }); },
    async putRef(id, ref, value) { refs.set(`${id}:${ref}`, value); },
    async getRef(id, ref) { return refs.get(`${id}:${ref}`) || null; },
    async addMessage(m) { const row = { id: crypto.randomUUID(), status: 'new', created_at: new Date().toISOString(), ...m }; messages.push(row); return row; },
    async listMessages(officeId) { return messages.filter((m) => m.office_id === officeId); },
    async saveBooking(b) { const row = { id: crypto.randomUUID(), ...b }; bookings.push(row); return row; },
    async updateBookingByAppointment(apptId, patch) {
      const b = bookings.find((x) => String(x.nexhealth_appointment_id) === String(apptId));
      if (b) Object.assign(b, patch); return b || null;
    },
    async getBookingByAppointment(apptId) { return bookings.find((x) => String(x.nexhealth_appointment_id) === String(apptId)) || null; },
    async addConsent(c) { const row = { id: crypto.randomUUID(), captured_at: new Date().toISOString(), revoked_at: null, ...c }; consents.push(row); return row; },
    async activeConsent(officeId, phone, channel, scope) {
      return consents.find((c) => c.office_id === officeId && c.phone_e164 === phone && c.channel === channel &&
        !c.revoked_at && c.consented !== false && SCOPE_RANK[c.scope] >= SCOPE_RANK[scope]) || null;
    },
    async revokeConsent(officeId, phone, source) {
      const now = new Date().toISOString();
      consents.filter((c) => c.office_id === officeId && c.phone_e164 === phone && !c.revoked_at)
        .forEach((c) => { c.revoked_at = now; c.revocation_source = source; });
    },
    async addOptOut(officeId, phone, channel = 'all', source = 'unknown') { optOuts.push({ office_id: officeId, phone_e164: phone, channel, source }); },
    async isOptedOut(officeId, phone, channel) {
      return optOuts.some((o) => o.office_id === officeId && o.phone_e164 === phone && (o.channel === 'all' || o.channel === channel));
    },
    async addOutreach(a) { outreach.push({ created_at: new Date().toISOString(), ...a }); },
    async outreachCount(officeId, phone, sinceIso) {
      return outreach.filter((a) => a.office_id === officeId && a.phone_e164 === phone &&
        ['sent', 'delivered', 'answered', 'voicemail'].includes(a.status) && a.created_at >= sinceIso).length;
    }
  };
}

/**
 * Postgres implementation. `query(text, params)` is any pg-compatible function
 * (e.g. pool.query from `pg`, or the RDS Data API wrapped). Kept dependency-free.
 */
const CALL_COLUMNS = new Set(['office_id', 'direction', 'from_number', 'to_number', 'started_at', 'ended_at', 'duration_seconds',
  'disconnection_reason', 'language', 'intent', 'outcome', 'emergency_tier', 'nexhealth_patient_id', 'summary', 'transcript',
  'recording_s3_key', 'sentiment', 'metrics_counted', 'purge_after']);

function createPostgresPhiStore({ query }) {
  const one = async (sql, p) => (await query(sql, p)).rows[0] || null;
  return {
    async upsertCall(id, patch) {
      const cols = Object.keys(patch).filter((c) => CALL_COLUMNS.has(c)); // never interpolate unknown keys
      const sets = cols.map((c, i) => `${c} = $${i + 2}`).join(', ');
      const insertCols = ['retell_call_id', ...cols].join(', ');
      const vals = cols.map((_, i) => `$${i + 2}`).join(', ');
      return one(`insert into phi.call_logs (${insertCols}) values ($1${cols.length ? ', ' + vals : ''})
        on conflict (retell_call_id) do update set ${sets || 'updated_at = now()'}, updated_at = now() returning *`,
      [id, ...cols.map((c) => patch[c])]);
    },
    getCall: (id) => one('select * from phi.call_logs where retell_call_id = $1', [id]),
    addEvent: (id, type, outcome, payload) => query('insert into phi.call_events (retell_call_id, type, outcome, payload) values ($1,$2,$3,$4)', [id, type, outcome, payload]),
    putRef: (id, ref, value) => query('insert into phi.call_refs (retell_call_id, ref, value) values ($1,$2,$3) on conflict do nothing', [id, ref, value]),
    getRef: async (id, ref) => (await one('select value from phi.call_refs where retell_call_id=$1 and ref=$2 and expires_at > now()', [id, ref]))?.value || null,
    addMessage: (m) => one(`insert into phi.messages (office_id, retell_call_id, reason, urgency, caller_name, callback_number, note, preferred_language)
      values ($1,$2,$3,$4,$5,$6,$7,$8) returning *`, [m.office_id, m.retell_call_id, m.reason, m.urgency, m.caller_name, m.callback_number, m.note, m.preferred_language]),
    listMessages: async (officeId) => (await query('select * from phi.messages where office_id=$1 order by created_at desc', [officeId])).rows,
    saveBooking: (b) => one(`insert into phi.booking_attempts (office_id, retell_call_id, nexhealth_appointment_id, nexhealth_patient_id, appointment_kind, start_time, preferred_times, status)
      values ($1,$2,$3,$4,$5,$6,$7,$8) returning *`, [b.office_id, b.retell_call_id, b.nexhealth_appointment_id, b.nexhealth_patient_id, b.appointment_kind, b.start_time, JSON.stringify(b.preferred_times || null), b.status]),
    updateBookingByAppointment: (a, p) => one('update phi.booking_attempts set status=coalesce($2,status), failure_reason=$3, updated_at=now() where nexhealth_appointment_id=$1 returning *', [String(a), p.status, p.failure_reason || null]),
    getBookingByAppointment: (a) => one('select * from phi.booking_attempts where nexhealth_appointment_id=$1', [String(a)]),
    addConsent: (c) => one(`insert into phi.contact_consents (office_id, phone_e164, channel, scope, consent_type, source, evidence_ref, disclosure_text)
      values ($1,$2,$3,$4,$5,$6,$7,$8) returning *`, [c.office_id, c.phone_e164, c.channel, c.scope, c.consent_type, c.source, c.evidence_ref, c.disclosure_text]),
    activeConsent: (o, p, ch, scope) => one(`select * from phi.contact_consents where office_id=$1 and phone_e164=$2 and channel=$3 and revoked_at is null
      and case scope when 'appointments' then 1 when 'appointments_and_recall' then 2 else 3 end >=
          case $4::text when 'appointments' then 1 when 'appointments_and_recall' then 2 else 3 end
      order by captured_at desc limit 1`, [o, p, ch, scope]),
    revokeConsent: (o, p, s) => query('update phi.contact_consents set revoked_at=now(), revocation_source=$3 where office_id=$1 and phone_e164=$2 and revoked_at is null', [o, p, s]),
    addOptOut: (o, p, ch, s) => query('insert into phi.opt_outs (office_id, phone_e164, channel, source) values ($1,$2,$3,$4) on conflict do nothing', [o, p, ch || 'all', s]),
    isOptedOut: async (o, p, ch) => !!(await one(`select 1 from phi.opt_outs where office_id=$1 and phone_e164=$2 and channel in ('all',$3)`, [o, p, ch])),
    addOutreach: (a) => query('insert into phi.outreach_attempts (office_id, campaign, phone_e164, nexhealth_patient_id, channel, status, block_reason, retell_call_id) values ($1,$2,$3,$4,$5,$6,$7,$8)',
      [a.office_id, a.campaign, a.phone_e164, a.nexhealth_patient_id, a.channel, a.status, a.block_reason, a.retell_call_id]),
    outreachCount: async (o, p, since) => Number((await one(`select count(*)::int n from phi.outreach_attempts where office_id=$1 and phone_e164=$2
      and status in ('sent','delivered','answered','voicemail') and created_at >= $3`, [o, p, since]))?.n || 0)
  };
}

module.exports = { createMemoryPhiStore, createPostgresPhiStore };
