/**
 * PHI store interface + in-memory implementation (for tests and local runs).
 * Production: createPostgresPhiStore({ query }) against RDS (sql/001_phi_schema.sql).
 *
 * Interface (all async):
 *   upsertCall(retellCallId, patch)        getCall(retellCallId)
 *   addEvent(retellCallId, type, outcome, payload)
 *   putRef(retellCallId, ref, value)       getRef(retellCallId, ref)
 *   addMessage(msg)                        listMessages(officeId, { since }?)
 *     texts: reason 'text_reply' (patient), 'text_out' (staff, sent_by = email), 'text_auto' (automated);
 *     the outgoing ones carry send_status 'sent' | 'failed' (+ send_error)
 *   saveBooking(b) / updateBookingByAppointment(apptId, patch) / getBookingByAppointment(apptId)
 *   addConsent(c) / activeConsent(officeId, phone, channel, scope) / revokeConsent(officeId, phone, source)
 *   addOptOut(officeId, phone, channel, source) / isOptedOut(officeId, phone, channel)
 *   optBackIn(officeId, phone, channel, source)   (a texted START: lifts the block on that channel only; calls stay blocked)
 *   addOutreach(a) / outreachCount(officeId, phone, sinceIso)
 *   Dashboard: listCalls(officeIds, {status, limit, before}) / getCallById(id) / callDetail(retellCallId)
 *              setFollowUp(id, status, staffId, byEmail) / addNote(id, {by, text}) / staffBySub(sub) / logAccess(entry) / claimAlert(retellCallId)
 *              assignCall(id, {to, by}) / logCallback(id, {result, by})  who is on it; call-back tries (staff emails only)
 *              digestSentOn(officeId) / markDigestSent(officeId, 'YYYY-MM-DD')  daily digest idempotency
 *   Admin:     usageSince(sinceIso)  PHI-free per-call usage rows (cost, tokens, latency) across all offices
 */

const crypto = require('node:crypto');
const SCOPE_RANK = { appointments: 1, appointments_and_recall: 2, marketing: 3 };

const FOLLOW_UP = ['none', 'open', 'booked', 'called_back', 'closed'];
const LIST_COLUMNS = ['id', 'office_id', 'retell_call_id', 'direction', 'from_number', 'started_at', 'duration_seconds', 'caller_name',
  'reason', 'intent', 'outcome', 'emergency_tier', 'summary', 'follow_up_status', 'follow_up_at', 'language', 'sentiment', 'campaign_name', 'campaign_type',
  'assigned_to', 'assigned_at', 'callback_count', 'last_callback_at', 'last_callback_result', 'last_text_at',
  'last_text_out_at', 'last_auto_reply_at', 'ai_paused', 'booking_stuck_at', 'paged_at', 'page_acked_at', 'ended_at'];
// 'texted' is logged by the server when staff send a text from the dashboard (src/sms/conversation.js), never by hand.
const CALLBACK_RESULTS = ['reached', 'no_answer', 'voicemail', 'texted'];
const LIST_CAP = 200; // notes and history are each capped; oldest drop first
const capped = (list, entry) => [...(list || []), entry].slice(-LIST_CAP);
const pick = (o, cols) => Object.fromEntries(cols.map((c) => [c, o[c] ?? null]));
const USAGE_COLUMNS = ['id', 'office_id', 'started_at', 'duration_seconds', 'direction', 'intent', 'outcome', 'disconnection_reason',
  'language', 'emergency_tier', 'follow_up_status', 'cost_cents', 'cost_products', 'llm_tokens', 'llm_requests', 'latency_p50_ms',
  'latency_p90_ms', 'retell_call_id'];

/**
 * The same visit can be changed more than once (a cancel that failed, then another try), so an appointment id can have
 * several rows. An answer from the practice system belongs to the newest one still waiting, else to the newest.
 */
function pickBooking(rows) {
  const newest = (l) => l.reduce((a, b) => (!a || String(b.created_at) >= String(a.created_at) ? b : a), null);
  return newest(rows.filter((r) => r.status === 'pending')) || newest(rows);
}

function createMemoryPhiStore({ staff = [] } = {}) {
  const calls = new Map(); const events = []; const refs = new Map(); const patientNames = new Map();
  const digestDays = new Map(); const messages = []; const bookings = []; const consents = []; const optOuts = []; const outreach = []; const access = [];
  return {
    _dump: () => ({ calls: [...calls.values()], events, messages, bookings, consents, optOuts, outreach, access }),
    async upsertCall(id, patch) {
      const cur = calls.get(id) || { id: crypto.randomUUID(), retell_call_id: id, follow_up_status: 'none', created_at: new Date().toISOString() };
      const next = { ...cur, ...patch, updated_at: new Date().toISOString() };
      calls.set(id, next); return next;
    },
    async getCall(id) { return calls.get(id) || null; },
    async addEvent(id, type, outcome, payload = {}) { events.push({ retell_call_id: id, type, outcome, payload, created_at: new Date().toISOString() }); },
    // Patient names for the schedule, cached so each NexHealth patient is looked up once (paid per call in production).
    async getPatientNames(officeId, ids) { return Object.fromEntries(ids.map((id) => [id, patientNames.get(`${officeId}:${id}`)]).filter(([, v]) => v)); },
    async putPatientName(officeId, id, rec) { patientNames.set(`${officeId}:${id}`, { ...rec, updated_at: new Date().toISOString() }); },
    async putRef(id, ref, value) { refs.set(`${id}:${ref}`, value); },
    async getRef(id, ref) { return refs.get(`${id}:${ref}`) || null; },
    async addMessage(m) { const row = { id: crypto.randomUUID(), status: 'new', created_at: new Date().toISOString(), ...m }; messages.push(row); return row; },
    async listMessages(officeId, { since } = {}) { return messages.filter((m) => m.office_id === officeId && (!since || m.created_at >= since)); },
    async saveBooking(b) { const row = { id: crypto.randomUUID(), created_at: new Date().toISOString(), ...b }; bookings.push(row); return row; },
    async updateBookingByAppointment(apptId, patch) {
      const b = pickBooking(bookings.filter((x) => String(x.nexhealth_appointment_id) === String(apptId)));
      if (b) Object.assign(b, patch); return b || null;
    },
    async getBookingByAppointment(apptId, callId) { return pickBooking(bookings.filter((x) => String(x.nexhealth_appointment_id) === String(apptId) && (!callId || x.retell_call_id === callId))); },
    async closeBookingMessages(callId, ref) {
      const rows = messages.filter((m) => m.retell_call_id === callId && m.booking_ref === String(ref) && m.status !== 'done');
      rows.forEach((m) => { m.status = 'done'; }); return rows;
    },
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
    async addOptOut(officeId, phone, channel = 'all', source = 'unknown') {
      const cur = optOuts.find((o) => o.office_id === officeId && o.phone_e164 === phone && o.channel === channel);
      if (cur) Object.assign(cur, { source, lifted_at: null }); else optOuts.push({ office_id: officeId, phone_e164: phone, channel, source });
    },
    async isOptedOut(officeId, phone, channel) {
      return optOuts.some((o) => o.office_id === officeId && o.phone_e164 === phone && !o.lifted_at && (o.channel === 'all' || o.channel === channel));
    },
    async optBackIn(officeId, phone, channel = 'sms', source = 'unknown') {
      const at = new Date().toISOString();
      const hits = optOuts.filter((o) => o.office_id === officeId && o.phone_e164 === phone && !o.lifted_at && ['all', channel].includes(o.channel));
      for (const o of hits) Object.assign(o, { lifted_at: at, lifted_by: source });
      const other = channel === 'sms' ? 'voice' : 'sms';
      const keep = optOuts.find((o) => o.office_id === officeId && o.phone_e164 === phone && o.channel === other);
      if (hits.some((o) => o.channel === 'all')) {
        if (keep) Object.assign(keep, { lifted_at: null }); else optOuts.push({ office_id: officeId, phone_e164: phone, channel: other, source: 'kept_after_opt_in' });
      }
    },
    async addOutreach(a) { outreach.push({ created_at: new Date().toISOString(), ...a }); },
    async outreachCount(officeId, phone, sinceIso) {
      return outreach.filter((a) => a.office_id === officeId && a.phone_e164 === phone &&
        ['sent', 'delivered', 'answered', 'voicemail'].includes(a.status) && a.created_at >= sinceIso).length;
    },
    async usageSince(sinceIso) {
      return [...calls.values()].filter((c) => c.started_at && c.started_at >= sinceIso).map((c) => pick(c, USAGE_COLUMNS));
    },
    async listCalls(officeIds, { status, limit = 50, before } = {}) {
      const ts = (c) => c.started_at || c.created_at;
      return [...calls.values()]
        .filter((c) => officeIds.includes(c.office_id) && (!status || c.follow_up_status === status) && (!before || ts(c) < before))
        .sort((a, b) => (ts(a) < ts(b) ? 1 : -1)).slice(0, limit).map((c) => pick(c, LIST_COLUMNS));
    },
    async callsForCleanup(officeId, { from, before, limit = 100 }) {
      const all = [...calls.values()].filter((c) => c.office_id === officeId && c.started_at && c.started_at >= (from || '') && c.started_at < before)
        .sort((a, b) => (a.started_at < b.started_at ? -1 : 1));
      const page = all.slice(0, limit);
      return { rows: page.filter((c) => c.recording_s3_key || c.transcript).map((c) => pick(c, ['retell_call_id', 'office_id', 'started_at', 'recording_s3_key'])),
        scanned_to: page.at(-1)?.started_at || null, more: all.length > limit };
    },
    async getCallById(id) { return [...calls.values()].find((c) => c.id === id) || null; },
    async callDetail(retellCallId) {
      return {
        requests: bookings.filter((b) => b.retell_call_id === retellCallId),
        messages: messages.filter((m) => m.retell_call_id === retellCallId)
      };
    },
    async setFollowUp(id, status, staffId, byEmail) {
      if (!FOLLOW_UP.includes(status)) throw new Error('bad status');
      const c = [...calls.values()].find((x) => x.id === id);
      if (!c) return null;
      const at = new Date().toISOString();
      Object.assign(c, { follow_up_status: status, follow_up_by: staffId, follow_up_at: at, history: capped(c.history, { at, by: byEmail || '', action: `status:${status}` }) });
      messages.filter((m) => m.retell_call_id === c.retell_call_id).forEach((m) => { m.status = status === 'open' ? 'new' : 'done'; });
      return c;
    },
    async addNote(id, { by, text }) {
      const c = [...calls.values()].find((x) => x.id === id);
      if (!c) return null;
      const at = new Date().toISOString();
      const note = { id: crypto.randomUUID(), at, by: by || '', text };
      c.notes = capped(c.notes, note);
      c.history = capped(c.history, { at, by: by || '', action: 'note' });
      return note;
    },
    async assignCall(id, { to, by }) {
      const c = [...calls.values()].find((x) => x.id === id);
      if (!c) return null;
      const at = new Date().toISOString();
      Object.assign(c, { assigned_to: to || null, assigned_at: to ? at : null, history: capped(c.history, { at, by: by || '', action: to ? `assign:${to}` : 'unassign' }) });
      return c;
    },
    async logCallback(id, { result, by }) {
      if (!CALLBACK_RESULTS.includes(result)) throw new Error('bad result');
      const c = [...calls.values()].find((x) => x.id === id);
      if (!c) return null;
      const at = new Date().toISOString();
      Object.assign(c, { callback_count: (c.callback_count || 0) + 1, last_callback_at: at, last_callback_result: result,
        history: capped(c.history, { at, by: by || '', action: `callback:${result}` }) });
      return c;
    },
    async staffBySub(sub) { return staff.filter((x) => x.cognito_sub === sub && x.active !== false); },
    async addStaff(s) { staff.push({ id: s.id || crypto.randomUUID(), active: true, role: 'front_desk', created_at: new Date().toISOString(), ...s }); },
    async listStaff(officeId) { return staff.filter((x) => x.office_id === officeId).map((x) => ({ ...x })); },
    async getStaff(sub, officeId) { const x = staff.find((y) => y.cognito_sub === sub && y.office_id === officeId); return x ? { ...x } : null; },
    async updateStaff(sub, officeId, patch) {
      const x = staff.find((y) => y.cognito_sub === sub && y.office_id === officeId);
      if (!x) return null;
      for (const k of ['role', 'active', 'name', 'phone', 'updated_by']) if (patch[k] !== undefined) x[k] = patch[k];
      x.updated_at = new Date().toISOString();
      return { ...x };
    },
    async logAccess(e) { access.push({ created_at: new Date().toISOString(), ...e }); },
    async listAccess({ limit = 500, keep = () => true } = {}) { return [...access].reverse().filter(keep).slice(0, limit); },
    async digestSentOn(officeId) { return digestDays.get(officeId) || null; },
    async markDigestSent(officeId, day) { digestDays.set(officeId, day); },
    async claimAlert(retellCallId) {
      const c = calls.get(retellCallId);
      if (!c || c.alert_sent_at) return false;
      c.alert_sent_at = new Date().toISOString(); return true;
    },
    async claimBookingText(retellCallId) {
      const c = calls.get(retellCallId);
      if (!c || c.booking_text_at) return false;
      c.booking_text_at = new Date().toISOString(); return true;
    },
    async claimStaffText(retellCallId) {
      const c = calls.get(retellCallId);
      if (!c || c.staff_text_sent_at) return false;
      c.staff_text_sent_at = new Date().toISOString(); return true;
    }
  };
}

/**
 * Postgres implementation. `query(text, params)` is any pg-compatible function
 * (e.g. pool.query from `pg`, or the RDS Data API wrapped). Kept dependency-free.
 */
const CALL_COLUMNS = new Set(['office_id', 'direction', 'from_number', 'to_number', 'started_at', 'ended_at', 'duration_seconds',
  'disconnection_reason', 'language', 'intent', 'outcome', 'emergency_tier', 'nexhealth_patient_id', 'summary', 'transcript',
  'recording_s3_key', 'sentiment', 'metrics_counted', 'purge_after', 'caller_name', 'reason', 'follow_up_status', 'notes', 'history', 'last_text_at',
  'last_text_out_at', 'last_auto_reply_at', 'ai_paused', 'auto_reply_count', 'auto_handoff_sent', 'auto_emergency_sent']);

// Append one JSON entry (param $n) to a jsonb array column, keeping the newest LIST_CAP.
const PG_APPEND = (col, n) => `(select coalesce(jsonb_agg(e order by i), '[]'::jsonb) from (select e, i from jsonb_array_elements(
  coalesce(${col}, '[]'::jsonb) || $${n}::jsonb) with ordinality t(e, i) order by i desc limit ${LIST_CAP}) s)`;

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
    addMessage: (m) => one(`insert into phi.messages (office_id, retell_call_id, reason, urgency, caller_name, callback_number, note, preferred_language,
        sent_by, send_status, send_error)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning *`, [m.office_id, m.retell_call_id, m.reason, m.urgency, m.caller_name, m.callback_number, m.note, m.preferred_language,
      m.sent_by || null, m.send_status || null, m.send_error || null]),
    listMessages: async (officeId, { since } = {}) => (await query('select * from phi.messages where office_id=$1 and ($2::timestamptz is null or created_at >= $2) order by created_at desc',
      [officeId, since || null])).rows,
    saveBooking: (b) => one(`insert into phi.booking_attempts (office_id, retell_call_id, nexhealth_appointment_id, nexhealth_patient_id, appointment_kind, start_time, preferred_times, status,
        patient_name, callback_number, is_new_patient, insurance_carrier, reason)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) returning *`, [b.office_id, b.retell_call_id, b.nexhealth_appointment_id, b.nexhealth_patient_id, b.appointment_kind, b.start_time,
      JSON.stringify(b.preferred_times || null), b.status, b.patient_name || null, b.callback_number || null, b.is_new_patient ?? null, b.insurance_carrier || null, b.reason || null]),
    updateBookingByAppointment: (a, p) => one('update phi.booking_attempts set status=coalesce($2,status), failure_reason=$3, updated_at=now() where id = (select id from phi.booking_attempts where nexhealth_appointment_id=$1 order by (status=\'pending\') desc, created_at desc limit 1) returning *', [String(a), p.status, p.failure_reason || null]),
    getBookingByAppointment: (a, callId) => one("select * from phi.booking_attempts where nexhealth_appointment_id=$1 and ($2::text is null or retell_call_id=$2) order by (status='pending') desc, created_at desc limit 1", [String(a), callId || null]),
    addConsent: (c) => one(`insert into phi.contact_consents (office_id, phone_e164, channel, scope, consent_type, source, evidence_ref, disclosure_text)
      values ($1,$2,$3,$4,$5,$6,$7,$8) returning *`, [c.office_id, c.phone_e164, c.channel, c.scope, c.consent_type, c.source, c.evidence_ref, c.disclosure_text]),
    activeConsent: (o, p, ch, scope) => one(`select * from phi.contact_consents where office_id=$1 and phone_e164=$2 and channel=$3 and revoked_at is null
      and case scope when 'appointments' then 1 when 'appointments_and_recall' then 2 else 3 end >=
          case $4::text when 'appointments' then 1 when 'appointments_and_recall' then 2 else 3 end
      order by captured_at desc limit 1`, [o, p, ch, scope]),
    revokeConsent: (o, p, s) => query('update phi.contact_consents set revoked_at=now(), revocation_source=$3 where office_id=$1 and phone_e164=$2 and revoked_at is null', [o, p, s]),
    addOptOut: (o, p, ch, s) => query('insert into phi.opt_outs (office_id, phone_e164, channel, source) values ($1,$2,$3,$4) on conflict do nothing', [o, p, ch || 'all', s]),
    isOptedOut: async (o, p, ch) => !!(await one(`select 1 from phi.opt_outs where office_id=$1 and phone_e164=$2 and channel in ('all',$3)`, [o, p, ch])),
    async optBackIn(o, p, ch = 'sms') {
      const other = ch === 'sms' ? 'voice' : 'sms';
      const had = await one(`select 1 from phi.opt_outs where office_id=$1 and phone_e164=$2 and channel='all'`, [o, p]);
      if (had) await query(`insert into phi.opt_outs (office_id, phone_e164, channel, source) values ($1,$2,$3,'kept_after_opt_in') on conflict do nothing`, [o, p, other]);
      await query(`delete from phi.opt_outs where office_id=$1 and phone_e164=$2 and channel in ('all',$3)`, [o, p, ch]);
    },
    addOutreach: (a) => query('insert into phi.outreach_attempts (office_id, campaign, phone_e164, nexhealth_patient_id, channel, status, block_reason, retell_call_id) values ($1,$2,$3,$4,$5,$6,$7,$8)',
      [a.office_id, a.campaign, a.phone_e164, a.nexhealth_patient_id, a.channel, a.status, a.block_reason, a.retell_call_id]),
    outreachCount: async (o, p, since) => Number((await one(`select count(*)::int n from phi.outreach_attempts where office_id=$1 and phone_e164=$2
      and status in ('sent','delivered','answered','voicemail') and created_at >= $3`, [o, p, since]))?.n || 0),

    // ---- Dashboard ----
    listCalls: async (officeIds, { status, limit = 50, before } = {}) => (await query(
      `select ${LIST_COLUMNS.join(', ')} from phi.call_logs
        where office_id = any($1::uuid[]) and ($2::text is null or follow_up_status = $2)
          and ($3::timestamptz is null or coalesce(started_at, created_at) < $3)
        order by coalesce(started_at, created_at) desc limit $4`,
      [officeIds, status || null, before || null, Math.min(Number(limit) || 50, 200)])).rows,
    getCallById: (id) => one('select * from phi.call_logs where id = $1', [id]),
    callDetail: async (rid) => ({
      requests: (await query('select * from phi.booking_attempts where retell_call_id = $1 order by created_at', [rid])).rows,
      messages: (await query('select * from phi.messages where retell_call_id = $1 order by created_at', [rid])).rows
    }),
    setFollowUp: async (id, status, staffId, byEmail) => {
      if (!FOLLOW_UP.includes(status)) throw new Error('bad status');
      const entry = JSON.stringify({ at: new Date().toISOString(), by: byEmail || '', action: `status:${status}` });
      const c = await one(`update phi.call_logs set follow_up_status=$2, follow_up_by=$3, follow_up_at=now(), updated_at=now(),
        history = ${PG_APPEND('history', 4)} where id=$1 returning *`, [id, status, staffId, entry]);
      if (c) await query(`update phi.messages set status=$2, handled_by=$3, updated_at=now() where retell_call_id=$1`,
        [c.retell_call_id, status === 'open' ? 'new' : 'done', staffId]);
      return c;
    },
    addNote: async (id, { by, text }) => {
      const at = new Date().toISOString();
      const note = { id: crypto.randomUUID(), at, by: by || '', text };
      const c = await one(`update phi.call_logs set notes = ${PG_APPEND('notes', 2)}, history = ${PG_APPEND('history', 3)}, updated_at=now()
        where id=$1 returning id`, [id, JSON.stringify(note), JSON.stringify({ at, by: by || '', action: 'note' })]);
      return c ? note : null;
    },
    // Assign / call-back tries need new columns; the Postgres store (pre-AWS) does not have them.
    assignCall: async () => { const e = new Error('not supported'); e.code = 'unsupported'; throw e; },
    logCallback: async () => { const e = new Error('not supported'); e.code = 'unsupported'; throw e; },
    staffBySub: async (sub) => (await query('select * from phi.staff_members where cognito_sub=$1 and active', [sub])).rows,
    logAccess: (e) => query('insert into phi.access_log (actor, action, target_type, target_id, ip) values ($1,$2,$3,$4,$5)',
      [e.actor, e.action, e.target_type, e.target_id, e.ip || null]),
    claimAlert: async (rid) => !!(await one('update phi.call_logs set alert_sent_at=now() where retell_call_id=$1 and alert_sent_at is null returning id', [rid]))
  };
}

module.exports = { createMemoryPhiStore, createPostgresPhiStore, CALLBACK_RESULTS, pickBooking };
