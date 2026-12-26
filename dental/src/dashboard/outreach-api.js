/**
 * Outreach (reactivation campaigns) API for the dashboard. Mounted by dashboard/api.js after sign-in.
 *
 *   GET  /api/outreach?office_id=          switches (enabled / test mode) + campaigns with counts
 *   POST /api/campaigns                    { office_id, name, attest, files: [{ name, text }] } -> import a PMS export
 *   GET  /api/campaigns/:id                campaign, counts, and every patient on it with status
 *   POST /api/campaigns/:id/status         { status: "running" | "paused" | "cancelled" }
 *
 * Who: anyone on the office's staff can view; roles with "Launch campaigns" (and Svaraa admins) create and start/stop.
 * Every action is written to the access log.
 */
const { importCsv, MAX_ROWS } = require('../outbound/csv-import');
const { summarize } = require('../store/campaign-store');
const { outreachStatus } = require('../outbound/runner');
const { outreachChannels } = require('./settings');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_BODY = 5 * 1024 * 1024; // Lambda Function URL payloads cap at 6 MB
const MAX_FILES = 6;

// Shown on the upload form and stored, word for word, with who ticked it and when.
const ATTESTATION_TEXT = 'Our office collected these phone numbers from the patients themselves, and our intake paperwork tells patients we may call them, including with automated or AI-assisted calls, about appointments and recall reminders. We will remove anyone who has asked us not to call.';

const TRANSITIONS = { running: ['draft', 'paused'], paused: ['running'], cancelled: ['draft', 'running', 'paused'] };

function createOutreachApi({ env, campaigns, officeStore, now }) {
  const clock = () => (now ? now() : new Date());
  return async function handle(req, path, user, { json, audit, parseQuery }) {
    if (!campaigns) return null;
    const memberOf = (officeId) => user.memberships.some((m) => m.office_id === officeId);
    const canManage = (officeId) => user.isAdmin || !!user.perms?.[officeId]?.has('launch_campaigns'); // role permission (rbac.js)

    if (req.method === 'GET' && path === '/api/outreach') {
      const q = parseQuery(req.path);
      const officeIds = q.office_id ? [q.office_id] : user.memberships.map((m) => m.office_id);
      if (officeIds.some((id) => !memberOf(id) && !user.isAdmin)) return json(403, { error: 'forbidden' });
      const list = []; const channels = {};
      for (const officeId of officeIds) {
        channels[officeId] = { ...outreachChannels(await officeStore.getById(officeId)), sms_sender_ready: false };
        for (const c of await campaigns.listCampaigns(officeId)) {
          list.push({ ...publicCampaign(c), summary: summarize(await campaigns.listTargets(c.id)) });
        }
      }
      await audit(user, 'list_campaigns', 'office', officeIds.join(','), req);
      return json(200, { status: outreachStatus(env), attestation_text: ATTESTATION_TEXT, max_rows: MAX_ROWS,
        can_manage: officeIds.filter(canManage), channels, campaigns: list.sort((a, b) => (a.created_at < b.created_at ? 1 : -1)) });
    }

    if (req.method === 'POST' && path === '/api/campaigns') {
      if ((req.rawBody || '').length > MAX_BODY) return json(413, { error: 'too_large', message: 'Files are over 5 MB. Split the export.' });
      let body;
      try { body = JSON.parse(req.rawBody || '{}'); } catch { return json(400, { error: 'bad_json' }); }
      const officeId = body.office_id;
      if (!UUID.test(officeId || '') || !canManage(officeId)) return json(403, { error: 'forbidden' });
      const office = await officeStore.getById(officeId);
      if (!office) return json(404, { error: 'not_found' });
      const channel = body.channel === 'voice' ? 'voice' : 'sms';
      if (channel === 'voice' && !outreachChannels(office).voice) return json(403, { error: 'voice_disabled', message: 'AI calls are not turned on for this office.' });
      const files = Array.isArray(body.files) ? body.files.slice(0, MAX_FILES) : [];
      if (!files.length || files.some((f) => typeof f.text !== 'string')) return json(400, { error: 'no_files' });

      const reports = []; const all = []; const seen = new Set();
      for (const f of files) {
        const name = String(f.name || 'export.csv').slice(0, 120);
        const r = importCsv(f.text, { fileName: name, now: clock() });
        if (r.error) { reports.push({ file: name, error: r.error }); continue; }
        let dup = 0;
        for (const t of r.targets) {
          const k = `${t.phone}|${t.first_name.toLowerCase()}`;
          if (seen.has(k)) { dup++; continue; }
          seen.add(k); all.push({ ...t, source_file: name });
        }
        reports.push({ file: name, vendor: r.vendor, report: r.report, kind: r.kind, rows: r.rows, added: r.targets.length - dup,
          skipped: { ...r.skipped, duplicate: r.skipped.duplicate + dup }, columns: Object.keys(r.mapping) });
      }
      if (!all.length) return json(400, { error: 'no_patients', files: reports });
      if (all.length > MAX_ROWS) return json(400, { error: 'too_many_rows', max: MAX_ROWS, files: reports });

      const attestation = body.attest === true ? { text: ATTESTATION_TEXT, by: user.email, by_staff_id: user.staffId, at: clock().toISOString() } : null;
      const c = await campaigns.createCampaign({
        office_id: officeId, name: String(body.name || '').trim() || defaultName(reports), created_by: user.email,
        sources: reports.filter((r) => !r.error).map(({ file, vendor, report, rows, added }) => ({ file, vendor, report, rows, added })), attestation, channel
      });
      await campaigns.addTargets(c.id, all, { now: clock() });
      await audit(user, 'create_campaign', 'campaign', c.id, req, officeId);
      return json(200, { campaign: publicCampaign(await campaigns.getCampaign(c.id)), files: reports, added: all.length,
        warning: attestation ? null : 'Without the consent confirmation, only patients with a recorded consent will be called.' });
    }

    const one = /^\/api\/campaigns\/([^/]+)(\/status)?$/.exec(path);
    if (!one) return null;
    const [, id, sub] = one;
    if (!UUID.test(id)) return json(404, { error: 'not_found' });
    const c = await campaigns.getCampaign(id);
    if (!c || (!memberOf(c.office_id) && !user.isAdmin)) return json(404, { error: 'not_found' });

    if (req.method === 'GET' && !sub) {
      const targets = await campaigns.listTargets(id);
      await audit(user, 'view_campaign', 'campaign', id, req, c.office_id);
      return json(200, {
        campaign: publicCampaign(c), summary: summarize(targets), can_manage: canManage(c.office_id),
        targets: targets.map((t) => ({ id: t.id, first_name: t.first_name, last_name: t.last_name, phone: t.phone, campaign: t.campaign,
          due_date: t.due_date, pms_ref: t.pms_ref, status: t.status, attempts: t.attempts || 0, last_result: t.last_result || null,
          block_reason: t.block_reason || null, next_attempt_at: t.next_attempt_at, last_attempt_at: t.last_attempt_at || null, has_dob: !!t.dob }))
      });
    }
    if (req.method === 'POST' && sub === '/status') {
      if (!canManage(c.office_id)) return json(403, { error: 'forbidden' });
      let body;
      try { body = JSON.parse(req.rawBody || '{}'); } catch { return json(400, { error: 'bad_json' }); }
      const allowed = TRANSITIONS[body.status];
      if (!allowed) return json(400, { error: 'bad_status' });
      if (!allowed.includes(c.status)) return json(409, { error: 'bad_transition', from: c.status });
      if (body.status === 'running' && (c.channel || 'voice') === 'voice' && !outreachChannels(await officeStore.getById(c.office_id)).voice) {
        return json(403, { error: 'voice_disabled', message: 'AI calls are not turned on for this office.' });
      }
      const updated = await campaigns.setStatus(id, body.status, user.email);
      await audit(user, `campaign_${body.status}`, 'campaign', id, req, c.office_id);
      return json(200, { campaign: publicCampaign(updated) });
    }
    return json(405, { error: 'method_not_allowed' });
  };
}

function defaultName(reports) {
  const r = reports.find((x) => !x.error);
  const month = new Date().toLocaleString('en-US', { month: 'short', year: 'numeric' });
  return `${r?.kind === 'treatment' ? 'Unscheduled treatment' : 'Recall'} · ${month}`;
}

function publicCampaign(c) {
  return { id: c.id, office_id: c.office_id, name: c.name, status: c.status, created_at: c.created_at, created_by: c.created_by,
    started_at: c.started_at || null, sources: c.sources || [], consent_attested: !!c.attestation, attested_by: c.attestation?.by || null,
    max_attempts: c.max_attempts, target_count: c.target_count || 0, channel: c.channel || 'voice' };
}

module.exports = { createOutreachApi, ATTESTATION_TEXT };
