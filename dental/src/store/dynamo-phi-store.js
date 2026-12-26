/**
 * PHI store on Amazon DynamoDB (HIPAA-eligible under the AWS BAA). Same interface
 * as createMemoryPhiStore / createPostgresPhiStore. Chosen for the pilot because it
 * costs ~$0 at low volume (on-demand, no instance) and needs no npm dependency.
 *
 * Tables (created by deploy/aws-deploy.sh, KMS encryption at rest, PITR on):
 *   <prefix>-calls   PK retell_call_id
 *                    GSI by_office (office_id, started_at)   GSI by_id (id)
 *   <prefix>-items   PK pk, SK sk, GSI gsi1 (gsi1pk, gsi1sk), TTL attribute "ttl"
 *     CALL#<rid>              EVT#<ts>#<n> | REF#<ref> | MSG#<ts>#<id> | BOOK#<ts>#<id>
 *     CONTACT#<office>#<phone> CONSENT#<ts>#<id> | OPTOUT#<channel> | OUTREACH#<ts>#<n>
 *     STAFF#<cognito sub>     OFFICE#<office id>     (gsi1: STAFFOF#<office id> / email, for the office's Users list)
 *     ACCESS#<yyyy-mm-dd>     <ts>#<n>
 *   gsi1: APPT#<nexhealth appt id> -> booking;  OFFICE#<id>#MSG -> messages by time
 */
const crypto = require('node:crypto');

const CALL_COLUMNS = new Set(['office_id', 'direction', 'from_number', 'to_number', 'started_at', 'ended_at', 'duration_seconds',
  'disconnection_reason', 'language', 'intent', 'outcome', 'emergency_tier', 'nexhealth_patient_id', 'summary', 'transcript',
  'recording_s3_key', 'sentiment', 'metrics_counted', 'purge_after', 'caller_name', 'reason', 'follow_up_status',
  'notes', 'history', 'cost_cents', 'cost_products', 'llm_tokens', 'llm_requests', 'latency_p50_ms', 'latency_p90_ms',
  'campaign_id', 'campaign_name', 'campaign_type', 'campaign_target_id', 'identity_verified',
  'assigned_to', 'assigned_at', 'callback_count', 'last_callback_at', 'last_callback_result', 'last_text_at',
  'last_text_out_at', 'last_auto_reply_at', 'ai_paused', 'booking_stuck_at', 'paged_at', 'page_acked_at', 'recording_deleted_at', 'auto_reply_count', 'auto_handoff_sent', 'auto_emergency_sent']);
// PHI-free columns for Svaraa admin analytics (no numbers, names, summaries or transcripts).
const USAGE_COLUMNS = ['id', 'office_id', 'started_at', 'duration_seconds', 'direction', 'intent', 'outcome', 'disconnection_reason',
  'language', 'emergency_tier', 'follow_up_status', 'cost_cents', 'cost_products', 'llm_tokens', 'llm_requests', 'latency_p50_ms',
  'latency_p90_ms', 'retell_call_id'];
const LIST_COLUMNS = ['id', 'office_id', 'retell_call_id', 'direction', 'from_number', 'started_at', 'duration_seconds', 'caller_name',
  'reason', 'intent', 'outcome', 'emergency_tier', 'summary', 'follow_up_status', 'follow_up_at', 'language', 'sentiment', 'campaign_name', 'campaign_type',
  'assigned_to', 'assigned_at', 'callback_count', 'last_callback_at', 'last_callback_result', 'last_text_at',
  'last_text_out_at', 'last_auto_reply_at', 'ai_paused', 'booking_stuck_at', 'paged_at', 'page_acked_at', 'ended_at'];
const CALLBACK_RESULTS = ['reached', 'no_answer', 'voicemail', 'texted'];
const { pickBooking } = require('./phi-store');
const FOLLOW_UP = ['none', 'open', 'booked', 'called_back', 'closed'];
const SCOPE_RANK = { appointments: 1, appointments_and_recall: 2, marketing: 3 };
const SIX_YEARS_S = 6 * 365 * 86400;

const LIST_CAP = 200; // notes and history are each capped; oldest drop first
const capped = (list, entry) => [...(list || []), entry].slice(-LIST_CAP);
const nowIso = () => new Date().toISOString();
const n = () => crypto.randomBytes(4).toString('hex');
const pick = (o, cols) => Object.fromEntries(cols.map((c) => [c, o[c] ?? null]));
const strip = (o) => { const out = { ...o }; delete out.pk; delete out.sk; delete out.gsi1pk; delete out.gsi1sk; delete out.ttl; return out; };

const DYNAMO_SCHEMA = (prefix) => ({
  [`${prefix}-calls`]: { key: ['retell_call_id'], indexes: { by_office: ['office_id', 'started_at'], by_id: ['id'] } },
  [`${prefix}-items`]: { key: ['pk', 'sk'], indexes: { gsi1: ['gsi1pk', 'gsi1sk'] } }
});

function createDynamoPhiStore({ kv, prefix = 'svaraa-dental' }) {
  const CALLS = `${prefix}-calls`; const ITEMS = `${prefix}-items`;
  const callPk = (rid) => `CALL#${rid}`;
  const contactPk = (o, p) => `CONTACT#${o}#${p}`;

  async function queryAll(table, q) {
    const out = []; let startKey;
    do {
      const page = await kv.query(table, { ...q, startKey });
      out.push(...page.items); startKey = page.lastKey;
    } while (startKey);
    return out;
  }

  async function callItems(rid, prefixSk) {
    return (await queryAll(ITEMS, { pk: ['pk', callPk(rid)], sk: ['sk', 'begins_with', prefixSk] })).map(strip);
  }

  const store = {
    async upsertCall(rid, patch) {
      const set = {};
      for (const [k, v] of Object.entries(patch)) {
        if (!CALL_COLUMNS.has(k) || v === undefined) continue;
        if (v === null && ['office_id', 'started_at'].includes(k)) continue; // index keys can't be null
        set[k] = v;
      }
      set.updated_at = nowIso();
      return kv.update(CALLS, { retell_call_id: rid }, {
        set,
        setIfMissing: { id: crypto.randomUUID(), created_at: set.updated_at, started_at: set.updated_at, follow_up_status: 'none',
          purge_after_epoch: Math.floor(Date.now() / 1000) + SIX_YEARS_S }
      });
    },
    getCall: (rid) => kv.get(CALLS, { retell_call_id: rid }),
    async addEvent(rid, type, outcome, payload = {}) {
      const ts = nowIso();
      await kv.put(ITEMS, { pk: callPk(rid), sk: `EVT#${ts}#${n()}`, retell_call_id: rid, type, outcome, payload, created_at: ts });
    },
    async putRef(rid, ref, value) {
      await kv.put(ITEMS, { pk: callPk(rid), sk: `REF#${ref}`, value, ttl: Math.floor(Date.now() / 1000) + 86400 });
    },
    async getRef(rid, ref) {
      const r = await kv.get(ITEMS, { pk: callPk(rid), sk: `REF#${ref}` });
      return r && (!r.ttl || r.ttl > Date.now() / 1000) ? r.value : null; // TTL deletion is lazy
    },
    // Patient names for the schedule (PHI, so here under the KMS key, never in Supabase). One partition per office.
    async getPatientNames(officeId, ids) {
      if (!ids.length) return {};
      const want = new Set(ids.map(String));
      const rows = await queryAll(ITEMS, { pk: ['pk', `PTNAME#${officeId}`] });
      return Object.fromEntries(rows.filter((r) => want.has(String(r.sk))).map((r) => [String(r.sk), { name: r.name, is_new: !!r.is_new }]));
    },
    async putPatientName(officeId, id, rec) {
      await kv.put(ITEMS, { pk: `PTNAME#${officeId}`, sk: String(id), name: String(rec.name || '').slice(0, 80), is_new: !!rec.is_new, updated_at: nowIso() });
    },
    async addMessage(m) {
      const ts = m.created_at || nowIso(); const id = crypto.randomUUID();
      const row = { id, status: 'new', created_at: ts, updated_at: ts, urgency: 'normal', ...m };
      await kv.put(ITEMS, { ...row, pk: m.retell_call_id ? callPk(m.retell_call_id) : `NOCALL#${id}`, sk: `MSG#${ts}#${id}`,
        gsi1pk: `OFFICE#${m.office_id}#MSG`, gsi1sk: ts });
      return row;
    },
    async listMessages(officeId, { since } = {}) {
      return (await queryAll(ITEMS, { index: 'gsi1', pk: ['gsi1pk', `OFFICE#${officeId}#MSG`], sk: since ? ['gsi1sk', '>=', since] : undefined, desc: true })).map(strip);
    },
    async saveBooking(b) {
      const ts = nowIso(); const id = crypto.randomUUID();
      const row = { id, created_at: ts, updated_at: ts, ...b };
      const item = { ...row, pk: callPk(b.retell_call_id || `none-${id}`), sk: `BOOK#${ts}#${id}` };
      if (b.nexhealth_appointment_id) { item.gsi1pk = `APPT#${b.nexhealth_appointment_id}`; item.gsi1sk = 'BOOK'; }
      await kv.put(ITEMS, item);
      return row;
    },
    async getBookingByAppointment(apptId, callId) {
      const rows = (await queryAll(ITEMS, { index: 'gsi1', pk: ['gsi1pk', `APPT#${apptId}`] })).filter((r) => !callId || r.retell_call_id === callId);
      const row = pickBooking(rows);
      return row ? strip(row) : null;
    },
    /** The "please book it" notes about one booking, once it turned out fine. Returns the ones it closed. */
    async closeBookingMessages(rid, ref) {
      const rows = (await queryAll(ITEMS, { pk: ['pk', callPk(rid)], sk: ['sk', 'begins_with', 'MSG#'] })).filter((m) => m.booking_ref === String(ref) && m.status !== 'done');
      for (const m of rows) await kv.update(ITEMS, { pk: m.pk, sk: m.sk }, { set: { status: 'done', updated_at: nowIso() } });
      return rows.map(strip);
    },
    async updateBookingByAppointment(apptId, patch) {
      const row = pickBooking(await queryAll(ITEMS, { index: 'gsi1', pk: ['gsi1pk', `APPT#${apptId}`] }));
      if (!row) return null;
      const set = { updated_at: nowIso() };
      if (patch.status) set.status = patch.status;
      if (patch.failure_reason) set.failure_reason = patch.failure_reason;
      if (patch.conflict_reason) set.conflict_reason = patch.conflict_reason;
      return strip(await kv.update(ITEMS, { pk: row.pk, sk: row.sk }, { set }));
    },
    async addConsent(c) {
      const ts = nowIso(); const id = crypto.randomUUID();
      const row = { id, captured_at: ts, revoked_at: null, ...c };
      await kv.put(ITEMS, { ...row, pk: contactPk(c.office_id, c.phone_e164), sk: `CONSENT#${ts}#${id}` });
      return row;
    },
    async activeConsent(officeId, phone, channel, scope) {
      const rows = await queryAll(ITEMS, { pk: ['pk', contactPk(officeId, phone)], sk: ['sk', 'begins_with', 'CONSENT#'], desc: true });
      const hit = rows.find((c) => c.channel === channel && !c.revoked_at && c.consented !== false && SCOPE_RANK[c.scope] >= SCOPE_RANK[scope]);
      return hit ? strip(hit) : null;
    },
    async revokeConsent(officeId, phone, source) {
      const rows = await queryAll(ITEMS, { pk: ['pk', contactPk(officeId, phone)], sk: ['sk', 'begins_with', 'CONSENT#'] });
      const ts = nowIso();
      for (const r of rows.filter((x) => !x.revoked_at)) await kv.update(ITEMS, { pk: r.pk, sk: r.sk }, { set: { revoked_at: ts, revocation_source: source } });
    },
    async addOptOut(officeId, phone, channel = 'all', source = 'unknown') {
      await kv.put(ITEMS, { pk: contactPk(officeId, phone), sk: `OPTOUT#${channel}`, office_id: officeId, phone_e164: phone, channel, source, created_at: nowIso() });
    },
    async isOptedOut(officeId, phone, channel) {
      const rows = await queryAll(ITEMS, { pk: ['pk', contactPk(officeId, phone)], sk: ['sk', 'begins_with', 'OPTOUT#'] });
      return rows.some((o) => !o.lifted_at && (o.channel === 'all' || o.channel === channel));
    },
    // A texted START. Rows are marked lifted, not deleted (the Lambda role needs no new DynamoDB permission),
    // and a later STOP's put() replaces the row, clearing lifted_at.
    async optBackIn(officeId, phone, channel = 'sms', source = 'unknown') {
      const rows = await queryAll(ITEMS, { pk: ['pk', contactPk(officeId, phone)], sk: ['sk', 'begins_with', 'OPTOUT#'] });
      const hits = rows.filter((o) => !o.lifted_at && ['all', channel].includes(o.channel));
      const at = nowIso();
      for (const o of hits) await kv.update(ITEMS, { pk: o.pk, sk: o.sk }, { set: { lifted_at: at, lifted_by: source } });
      const other = channel === 'sms' ? 'voice' : 'sms';
      if (hits.some((o) => o.channel === 'all')) await store.addOptOut(officeId, phone, other, 'kept_after_opt_in');
    },
    async addOutreach(a) {
      const ts = a.created_at || nowIso();
      await kv.put(ITEMS, { ...a, created_at: ts, pk: contactPk(a.office_id, a.phone_e164), sk: `OUTREACH#${ts}#${n()}` });
    },
    async outreachCount(officeId, phone, sinceIso) {
      const rows = await queryAll(ITEMS, { pk: ['pk', contactPk(officeId, phone)], sk: ['sk', '>=', `OUTREACH#${sinceIso}`] });
      return rows.filter((a) => String(a.sk).startsWith('OUTREACH#') && ['sent', 'delivered', 'answered', 'voicemail'].includes(a.status)).length;
    },

    // ---- Dashboard ----
    async usageSince(sinceIso) {
      const out = []; let startKey;
      do {
        const page = await kv.scan(CALLS, { attrs: USAGE_COLUMNS, since: ['started_at', sinceIso], startKey });
        out.push(...page.items); startKey = page.lastKey;
      } while (startKey);
      return out.map((c) => pick(c, USAGE_COLUMNS));
    },
    async listCalls(officeIds, { status, limit = 50, before } = {}) {
      const per = [];
      for (const officeId of officeIds) {
        const got = []; let startKey;
        do {
          const page = await kv.query(CALLS, { index: 'by_office', pk: ['office_id', officeId], sk: before ? ['started_at', '<', before] : undefined,
            desc: true, limit: Math.max(limit, 25), filter: status ? ['follow_up_status', status] : undefined, startKey });
          got.push(...page.items); startKey = page.lastKey;
        } while (startKey && got.length < limit);
        per.push(...got);
      }
      return per.sort((a, b) => (a.started_at < b.started_at ? 1 : -1)).slice(0, limit).map((c) => pick(c, LIST_COLUMNS));
    },
    /** Oldest first: calls that still hold a recording or transcript, for the cleanup job. `scanned_to` = how far this page got. */
    async callsForCleanup(officeId, { from, before, limit = 100 }) {
      const page = await kv.query(CALLS, { index: 'by_office', pk: ['office_id', officeId], sk: ['started_at', '>=', from || '0000'], limit });
      const old = page.items.filter((c) => c.started_at < before);
      return { rows: old.filter((c) => c.recording_s3_key || c.transcript).map((c) => pick(c, ['retell_call_id', 'office_id', 'started_at', 'recording_s3_key'])),
        scanned_to: old.at(-1)?.started_at || null, more: !!page.lastKey && old.length === page.items.length };
    },
    async getCallById(id) {
      const { items } = await kv.query(CALLS, { index: 'by_id', pk: ['id', id], limit: 1 });
      return items[0] ? kv.get(CALLS, { retell_call_id: items[0].retell_call_id }) : null; // GSI may project keys only
    },
    async callDetail(rid) {
      return { requests: await callItems(rid, 'BOOK#'), messages: await callItems(rid, 'MSG#') };
    },
    async setFollowUp(id, status, staffId, byEmail) {
      if (!FOLLOW_UP.includes(status)) throw new Error('bad status');
      const c = await store.getCallById(id);
      if (!c) return null;
      const ts = nowIso();
      const history = capped(c.history, { at: ts, by: byEmail || '', action: `status:${status}` });
      const updated = await kv.update(CALLS, { retell_call_id: c.retell_call_id }, { set: { follow_up_status: status, follow_up_by: staffId, follow_up_at: ts, updated_at: ts, history } });
      const msgs = await queryAll(ITEMS, { pk: ['pk', callPk(c.retell_call_id)], sk: ['sk', 'begins_with', 'MSG#'] });
      for (const m of msgs) await kv.update(ITEMS, { pk: m.pk, sk: m.sk }, { set: { status: status === 'open' ? 'new' : 'done', handled_by: staffId, updated_at: ts } });
      return updated;
    },
    async addNote(id, { by, text }) {
      const c = await store.getCallById(id);
      if (!c) return null;
      const at = nowIso();
      const note = { id: crypto.randomUUID(), at, by: by || '', text };
      await kv.update(CALLS, { retell_call_id: c.retell_call_id }, { set: { notes: capped(c.notes, note), history: capped(c.history, { at, by: by || '', action: 'note' }), updated_at: at } });
      return note;
    },
    async assignCall(id, { to, by }) {
      const c = await store.getCallById(id);
      if (!c) return null;
      const at = nowIso();
      return kv.update(CALLS, { retell_call_id: c.retell_call_id }, { set: { assigned_to: to || null, assigned_at: to ? at : null, updated_at: at,
        history: capped(c.history, { at, by: by || '', action: to ? `assign:${to}` : 'unassign' }) } });
    },
    async logCallback(id, { result, by }) {
      if (!CALLBACK_RESULTS.includes(result)) throw new Error('bad result');
      const c = await store.getCallById(id);
      if (!c) return null;
      const at = nowIso();
      return kv.update(CALLS, { retell_call_id: c.retell_call_id }, { set: { callback_count: (Number(c.callback_count) || 0) + 1, last_callback_at: at,
        last_callback_result: result, updated_at: at, history: capped(c.history, { at, by: by || '', action: `callback:${result}` }) } });
    },
    async staffBySub(sub) {
      const rows = (await queryAll(ITEMS, { pk: ['pk', `STAFF#${sub}`], sk: ['sk', 'begins_with', 'OFFICE#'] }));
      // Rows written before the Users tab have no office index; add it so they show in Settings > Users.
      for (const r of rows.filter((x) => !x.gsi1pk && x.office_id)) {
        await kv.update(ITEMS, { pk: r.pk, sk: r.sk }, { set: { gsi1pk: `STAFFOF#${r.office_id}`, gsi1sk: String(r.email || r.cognito_sub) } }).catch(() => null);
      }
      return rows.map(strip).filter((s) => s.active !== false);
    },
    async addStaff(s) {
      await kv.put(ITEMS, { id: s.id || crypto.randomUUID(), active: true, role: 'front_desk', created_at: nowIso(), ...s,
        pk: `STAFF#${s.cognito_sub}`, sk: `OFFICE#${s.office_id}`, gsi1pk: `STAFFOF#${s.office_id}`, gsi1sk: String(s.email || s.cognito_sub) });
    },
    /** Everyone on an office's team, active or not (Settings > Users). */
    async listStaff(officeId) {
      return (await queryAll(ITEMS, { index: 'gsi1', pk: ['gsi1pk', `STAFFOF#${officeId}`] })).map(strip);
    },
    async getStaff(sub, officeId) {
      const r = await kv.get(ITEMS, { pk: `STAFF#${sub}`, sk: `OFFICE#${officeId}` });
      return r ? strip(r) : null;
    },
    /** Change role / active / name / phone on one membership. */
    async updateStaff(sub, officeId, patch) {
      const cur = await kv.get(ITEMS, { pk: `STAFF#${sub}`, sk: `OFFICE#${officeId}` });
      if (!cur) return null;
      const set = { updated_at: nowIso(), gsi1pk: `STAFFOF#${officeId}`, gsi1sk: String(cur.email || sub) };
      for (const k of ['role', 'active', 'name', 'phone', 'updated_by']) if (patch[k] !== undefined) set[k] = patch[k];
      return strip(await kv.update(ITEMS, { pk: cur.pk, sk: cur.sk }, { set }));
    },
    /** Newest access-log entries over the last `days` days (one partition per day). */
    // Newest first. `keep` picks rows while reading, so one busy office can't push another's out; `scan` caps the reading.
    async listAccess({ days = 7, limit = 500, now = new Date(), keep = () => true, scan = 40000 } = {}) {
      const out = []; let read = 0;
      for (let i = 0; i < days && out.length < limit && read < scan; i++) {
        const day = new Date(now.getTime() - i * 86400000).toISOString().slice(0, 10);
        let startKey;
        do {
          const page = await kv.query(ITEMS, { pk: ['pk', `ACCESS#${day}`], desc: true, limit: 1000, startKey });
          read += page.items.length; startKey = page.lastKey;
          for (const r of page.items.map(strip)) if (out.length < limit && keep(r)) out.push(r);
        } while (startKey && out.length < limit && read < scan);
      }
      return out;
    },
    async logAccess(e) {
      const ts = nowIso();
      await kv.put(ITEMS, { ...e, created_at: ts, pk: `ACCESS#${ts.slice(0, 10)}`, sk: `${ts}#${n()}` });
    },
    // Daily digest idempotency: one item per office in the existing items table (no new table).
    async digestSentOn(officeId) {
      return (await kv.get(ITEMS, { pk: `DIGEST#${officeId}`, sk: 'STATE' }))?.last_sent_day || null;
    },
    async markDigestSent(officeId, day) {
      await kv.put(ITEMS, { pk: `DIGEST#${officeId}`, sk: 'STATE', office_id: officeId, last_sent_day: day, updated_at: nowIso() });
    },
    async claimAlert(rid) {
      return !!(await kv.update(CALLS, { retell_call_id: rid }, { set: { alert_sent_at: nowIso() }, condition: { notExists: 'alert_sent_at' } }));
    },
    async claimBookingText(rid) {
      return !!(await kv.update(CALLS, { retell_call_id: rid }, { set: { booking_text_at: nowIso() }, condition: { notExists: 'booking_text_at' } }));
    },
    async claimStaffText(rid) {
      return !!(await kv.update(CALLS, { retell_call_id: rid }, { set: { staff_text_sent_at: nowIso() }, condition: { notExists: 'staff_text_sent_at' } }));
    }
  };
  return store;
}

module.exports = { createDynamoPhiStore, DYNAMO_SCHEMA };
