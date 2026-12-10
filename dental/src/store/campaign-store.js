/**
 * Reactivation campaigns and their call targets, in the <prefix>-items DynamoDB table
 * (KMS-encrypted, PITR, AWS Backup). Same kv interface as the PHI store (store/kv.js),
 * so tests run against createMemoryKv.
 *
 *   CAMPAIGN#<id>   META        campaign: office_id, name, status, source files, consent attestation, counts cache
 *                               gsi1: OFFICE#<office>#CAMPAIGN / <created_at>
 *   CAMPAIGN#<id>   T#<00001>   one patient to call (PHI: first/last name, phone, birthdate, provider name,
 *                               campaign type, due date, PMS id) + status, attempts, next_attempt_at, results
 *
 * Campaign status: draft -> running <-> paused -> completed | cancelled
 * Target status:   queued -> dialing -> (requeued) | requested | callback | answered | voicemail | no_answer
 *                  | opted_out | wrong_person | failed | blocked
 */
const crypto = require('node:crypto');

const CAMPAIGN_STATUS = ['draft', 'running', 'paused', 'completed', 'cancelled'];
const TARGET_TYPES = ['hygiene_recall', 'unscheduled_treatment', 'lapsed_patient'];
const CHANNELS = ['sms', 'voice']; // sms: texting-first outreach (campaign texts not sent yet; A2P is approved, texting is off)
const nowIso = () => new Date().toISOString();
const strip = (o) => { if (!o) return o; const out = { ...o }; delete out.pk; delete out.sk; delete out.gsi1pk; delete out.gsi1sk; return out; };

/** Run fn over items with at most `limit` in flight (DynamoDB writes from one Lambda request). */
async function eachLimit(items, limit, fn) {
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) { const k = i++; await fn(items[k], k); }
  });
  await Promise.all(workers);
}

function createCampaignStore({ kv, prefix = 'svaraa-dental' }) {
  const ITEMS = `${prefix}-items`;
  const pk = (id) => `CAMPAIGN#${id}`;

  async function queryAll(q) {
    const out = []; let startKey;
    do { const page = await kv.query(ITEMS, { ...q, startKey }); out.push(...page.items); startKey = page.lastKey; } while (startKey);
    return out;
  }

  const store = {
    async createCampaign({ office_id, name, created_by, sources = [], attestation = null, max_attempts = 2, channel = 'sms' }) {
      const id = crypto.randomUUID(); const ts = nowIso();
      const row = { id, office_id, name: String(name || 'Reactivation').slice(0, 80), status: 'draft', created_by: created_by || '', created_at: ts, updated_at: ts,
        sources, attestation, max_attempts, target_count: 0, channel: CHANNELS.includes(channel) ? channel : 'sms' };
      await kv.put(ITEMS, { ...row, pk: pk(id), sk: 'META', gsi1pk: `OFFICE#${office_id}#CAMPAIGN`, gsi1sk: ts });
      return row;
    },
    async getCampaign(id) { return strip(await kv.get(ITEMS, { pk: pk(id), sk: 'META' })); },
    async listCampaigns(officeId) {
      return (await queryAll({ index: 'gsi1', pk: ['gsi1pk', `OFFICE#${officeId}#CAMPAIGN`], desc: true })).map(strip);
    },
    async updateCampaign(id, set) {
      return strip(await kv.update(ITEMS, { pk: pk(id), sk: 'META' }, { set: { ...set, updated_at: nowIso() } }));
    },
    async setStatus(id, status, by) {
      if (!CAMPAIGN_STATUS.includes(status)) throw new Error('bad status');
      const extra = status === 'running' ? { started_at: nowIso(), started_by: by || '' } : {};
      return store.updateCampaign(id, { status, ...extra });
    },
    /** Append targets after any already in the campaign. Returns how many were written. */
    async addTargets(id, targets, { now = new Date() } = {}) {
      const c = await store.getCampaign(id);
      if (!c) return 0;
      const start = c.target_count || 0;
      const ts = now.toISOString();
      await eachLimit(targets, 20, (t, i) => {
        const n = start + i + 1;
        const tid = `T${String(n).padStart(5, '0')}`;
        return kv.put(ITEMS, {
          pk: pk(id), sk: `T#${tid}`, id: tid, campaign_id: id, office_id: c.office_id,
          first_name: t.first_name, last_name: t.last_name || '', phone: t.phone, dob: t.dob || null,
          provider_last_name: t.provider_last_name || null, campaign: TARGET_TYPES.includes(t.campaign) ? t.campaign : 'hygiene_recall',
          due_date: t.due_date || null, pms_ref: t.pms_ref || null, source_row: t.row || null, source_file: t.source_file || null,
          status: 'queued', attempts: 0, next_attempt_at: ts, created_at: ts
        });
      });
      await store.updateCampaign(id, { target_count: start + targets.length });
      return targets.length;
    },
    async listTargets(id) {
      return (await queryAll({ pk: ['pk', pk(id)], sk: ['sk', 'begins_with', 'T#'] })).map(strip);
    },
    async getTarget(id, tid) { return strip(await kv.get(ITEMS, { pk: pk(id), sk: `T#${tid}` })); },
    async updateTarget(id, tid, set) {
      return strip(await kv.update(ITEMS, { pk: pk(id), sk: `T#${tid}` }, { set: { ...set, updated_at: nowIso() } }));
    }
  };
  return store;
}

/** Roll targets up into the numbers the dashboard shows. */
function summarize(targets) {
  const by = {}; const blocked = {};
  for (const t of targets) {
    by[t.status] = (by[t.status] || 0) + 1;
    if (t.status === 'blocked') blocked[t.block_reason || 'other'] = (blocked[t.block_reason || 'other'] || 0) + 1;
  }
  const reached = (by.requested || 0) + (by.callback || 0) + (by.answered || 0) + (by.opted_out || 0) + (by.wrong_person || 0);
  const called = targets.filter((t) => (t.attempts || 0) > 0).length;
  return {
    total: targets.length,
    queued: by.queued || 0,
    dialing: by.dialing || 0,
    called,
    reached,
    requested: by.requested || 0,
    callback: by.callback || 0,
    // Includes patients queued for a retry after a voicemail / no answer.
    voicemail: targets.filter((t) => t.status === 'voicemail' || (t.status === 'queued' && t.last_result === 'voicemail')).length,
    no_answer: targets.filter((t) => t.status === 'no_answer' || (t.status === 'queued' && t.last_result === 'no_answer')).length,
    retrying: targets.filter((t) => t.status === 'queued' && (t.attempts || 0) > 0).length,
    opted_out: by.opted_out || 0,
    failed: (by.failed || 0) + (by.wrong_person || 0),
    blocked: by.blocked || 0,
    blocked_reasons: blocked,
    by_status: by
  };
}

module.exports = { createCampaignStore, summarize, eachLimit, CAMPAIGN_STATUS, TARGET_TYPES, CHANNELS };
