/**
 * Recording and transcript cleanup. PERMANENT once it has run.
 *
 * Each office sets how many days to keep them (Settings > Security). Not set = kept, as before. Once a day, for calls older than that:
 *   - the recording is tagged expire=yes; the bucket's own rule deletes it, old versions included, usually within 2 to 3 days
 *   - the transcript and the link to the recording are removed from the call
 * The call itself stays: who called, the summary, notes, requests, texts and history.
 *
 * Backups still hold a copy until they age out (docs/RETENTION.md). Nothing runs until deploy/safety-setup.sh has set
 * up the bucket rule and marked it ready, and a new or changed period waits a day before its first cleanup.
 */
const { report } = require('../notify/ops');
const { localDate } = require('../lib/time');
const log = require('../lib/log');

const MIN_DAYS = 30; const MAX_DAYS = 3650; const SUGGESTED_DAYS = 90; const GRACE_MS = 86400000;
const PAGE = 50; const BUDGET_MS = 15000;

const validDays = (d) => d === null || (Number.isInteger(d) && d >= MIN_DAYS && d <= MAX_DAYS);

async function retentionView(officeId, deps) {
  const s = await deps.opsStore?.getRetention(officeId);
  const ready = !!deps.recordings?.expire && !!deps.opsStore && await deps.opsStore.retentionReady();
  return { ready, days: s?.days ?? null, starts_at: s?.days ? s.starts_at : null, changed_at: s?.changed_at || null, changed_by: s?.changed_by || null,
    last_run: s?.last_run || null, removed: s?.removed || 0, min_days: MIN_DAYS, max_days: MAX_DAYS, suggested_days: SUGGESTED_DAYS };
}

async function setRetention({ officeId, days, by, deps, now }) {
  const cur = await deps.opsStore.getRetention(officeId);
  if ((cur?.days ?? null) === days) return;
  await deps.opsStore.setRetention(officeId, { days, changed_by: by, changed_at: now.toISOString(), starts_at: new Date(now.getTime() + GRACE_MS).toISOString(), last_run: null });
}

async function cleanupOffice({ officeId, state, deps, now, deadline }) {
  const { phi, opsStore, recordings } = deps;
  const cutoff = new Date(now.getTime() - state.days * 86400000).toISOString();
  let from = state.watermark || '0000'; let removed = 0; let failed = 0;
  for (;;) {
    const page = await phi.callsForCleanup(officeId, { from, before: cutoff, limit: PAGE });
    for (const c of page.rows) {
      // Someone may change their mind while this runs, and a deletion can't be undone: look again before each one.
      const cur = await opsStore.getRetention(officeId);
      if (cur?.days !== state.days || cur?.changed_at !== state.changed_at) return { removed, failed, done: false };
      try {
        if (c.recording_s3_key) await recordings.expire({ key: c.recording_s3_key });
        await phi.upsertCall(c.retell_call_id, { transcript: null, recording_s3_key: null, recording_deleted_at: now.toISOString() });
        removed++;
      } catch (e) { failed++; log.warn('cleanup failed', { call_id: c.retell_call_id, office_id: officeId, error_code: e.code || e.name }); }
    }
    const next = page.scanned_to;
    // Remember how far we got only while nothing failed, so a failed one is tried again tomorrow.
    if (next && !failed) await opsStore.setRetention(officeId, { watermark: next });
    if (!page.more || !next || next === from) return { removed, failed, done: true };
    from = next;
    if (Date.now() > deadline) return { removed, failed, done: false };
  }
}

async function runCleanup({ deps, now = new Date() }) {
  const { opsStore, officeStore, phi, recordings } = deps;
  const out = [];
  if (!opsStore || !recordings?.expire || !phi.callsForCleanup || !(await opsStore.retentionReady())) return out;
  const deadline = Date.now() + BUDGET_MS;
  for (const { id } of await officeStore.listDental()) {
    if (Date.now() > deadline) break;
    try {
      const state = await opsStore.getRetention(id);
      if (!state?.days || !validDays(state.days) || !(now.toISOString() >= state.starts_at)) continue;
      const today = localDate(now, 'UTC');
      if (state.last_run === today) continue;
      const r = await cleanupOffice({ officeId: id, state, deps, now, deadline });
      await opsStore.setRetention(id, { removed: (state.removed || 0) + r.removed, ...(r.done ? { last_run: today } : {}) });
      if (r.removed) await phi.logAccess({ actor: 'system', action: 'cleanup_recordings', target_type: 'office', target_id: id, office_id: id });
      if (r.failed) await report(deps, 'cleanup_failed', { officeId: id, code: 'some_not_removed' });
      out.push({ office_id: id, removed: r.removed, failed: r.failed });
    } catch (e) { await report(deps, 'cleanup_failed', { officeId: id, code: e.code || e.name }); }
  }
  return out;
}

module.exports = { runCleanup, retentionView, setRetention, validDays, MIN_DAYS, SUGGESTED_DAYS };
