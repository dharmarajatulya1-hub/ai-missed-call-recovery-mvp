/**
 * Every 5 minutes (after the outreach tick, or {"job":"housekeeping"}): urgent pages nobody took, held text alerts, stuck bookings, pause timers, recording
 * cleanup, removed lab files, nightly jobs that never ran, and alerts still waiting to be emailed. Safe to run twice at once.
 */
const { sweepStuck } = require('../booking/settle');
const { sweepPauses } = require('../voice/pause');
const { runCleanup } = require('./cleanup');
const { sweepTextAlerts } = require('../sms/text-alerts');
const { sweepLabFiles } = require('../store/lab-files');
const { report } = require('../notify/ops');
const log = require('../lib/log');

const HOUR = 3600000;
const NIGHTLY = ['verify', 'digest'];

/** A nightly job that ran before but not in 26 hours. After 3 days we assume it was switched off on purpose. */
async function checkNightly({ deps, now }) {
  for (const job of NIGHTLY) {
    const last = (await deps.opsStore.getJob(job))?.last_ok;
    const age = last ? now.getTime() - Date.parse(last) : 0;
    if (age > 26 * HOUR && age < 74 * HOUR) await report(deps, 'job_missed', { code: job });
  }
}

async function runHousekeeping({ deps, now = new Date() }) {
  const out = {};
  if (!deps.opsStore) return out;
  const sweepPages = async () => (deps.notifier?.sweep ? deps.notifier.sweep({ now }) : null);
  for (const [name, fn] of [['pages', sweepPages], ['texts', sweepTextAlerts], ['bookings', sweepStuck], ['pauses', sweepPauses], ['nightly', checkNightly], ['cleanup', runCleanup], ['lab_files', sweepLabFiles]]) {
    try { out[name] = await fn({ deps, now }); }
    catch (e) { log.error('job failed', { reason: name, error_code: e.code || e.name }); await report(deps, 'job_failed', { code: `${name}_${e.code || e.name}` }); }
  }
  if (out.pauses) await deps.opsStore.setJob('housekeeping', { last_ok: now.toISOString() }).catch(() => {}); // pause timers rely on this (voice/pause.js)
  out.alerts = await deps.ops.flush();
  return out;
}

/** Run a scheduled job; tell us when it throws, or when some offices failed inside it. The error still reaches Lambda. */
async function watched(job, deps, fn) {
  try {
    const res = await fn();
    for (const r of Array.isArray(res) ? res : []) {
      if (r?.error) await report(deps, 'job_failed', { officeId: r.office_id, code: `${job}_${r.error}` });
      else if (r?.failed) await report(deps, 'job_failed', { officeId: r.office_id, code: `${job}_some_checks_failed` });
    }
    if (deps.opsStore) await deps.opsStore.setJob(job, { last_ok: new Date().toISOString() }).catch(() => {});
    return res;
  } catch (e) {
    await report(deps, 'job_failed', { code: `${job}_${e.code || e.name}` });
    throw e;
  }
}

module.exports = { runHousekeeping, watched };
