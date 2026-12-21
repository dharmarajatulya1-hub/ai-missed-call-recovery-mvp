/**
 * Reactivation dialer. EventBridge invokes the Lambda every 5 minutes with {"job":"outreach"}
 * (deploy/aws-deploy.sh, ENABLE_OUTREACH=1); src/lambda.js calls runOutreach().
 *
 * Safety switches (all default to "nothing gets dialed"):
 *   office.dental.outreach.channels.voice   per-office switch in DynamoDB (Svaraa admins, Office settings). Default off.
 *   campaign.channel === 'voice'            SMS campaigns are stored and queued but not sent yet.
 *   OUTREACH_ENABLED=1        master switch. Anything else: the tick does nothing.
 *   OUTREACH_TEST_NUMBERS     comma-separated E.164 allowlist. Until OUTREACH_LIVE=1, ONLY these
 *                             numbers are dialed; every other target stays queued ("held").
 *   OUTREACH_LIVE=1           dial real patients. Only after the AWS + Retell (+ carrier) BAAs are signed.
 *   OUTREACH_MAX_PER_TICK     calls started per office per tick (default 2), i.e. ~24/hour/office.
 *   OUTREACH_RETRY_HOURS      wait before retrying no-answer / voicemail (default 48).
 *   RETELL_OUTBOUND_AGENT_ID  the outreach agent (scripts/retell-setup.js creates it).
 *   OUTREACH_FROM_NUMBER      default caller ID when the office has no dental.outreach.from_number.
 *
 * Every dial passes checkOutreach() (consent, opt-out, 9am-8pm local, Mon-Sat, holidays,
 * 1/day and 3/week caps) at the moment of dialing, not at upload.
 */
const { checkOutreach } = require('./eligibility');
const { buildOutboundCallRequest } = require('../prompts/reactivation');
const { toE164 } = require('../lib/phone');
const { summarize } = require('../store/campaign-store');
const { outreachChannels } = require('../dashboard/settings');
const log = require('../lib/log');
const { report } = require('../notify/ops');

// Gate results that won't change by waiting: the target is closed out as blocked.
const PERMANENT_BLOCKS = new Set(['invalid_phone', 'already_scheduled', 'inactive_patient', 'opted_out', 'no_consent', 'no_written_consent', 'invalid_channel']);
// Gate results that clear with time: leave queued, try again later.
const WAIT_BLOCKS = { quiet_hours: 0, quiet_day: 0, holiday: 0, daily_cap: 24, weekly_cap: 72 };
const STUCK_MS = 30 * 60 * 1000;

function settings(env) {
  return {
    enabled: env.OUTREACH_ENABLED === '1',
    live: env.OUTREACH_LIVE === '1',
    testNumbers: new Set(String(env.OUTREACH_TEST_NUMBERS || '').split(',').map((x) => toE164(x.trim())).filter(Boolean)),
    perTick: Math.max(1, Math.min(Number(env.OUTREACH_MAX_PER_TICK) || 2, 10)),
    retryHours: Number(env.OUTREACH_RETRY_HOURS) || 48,
    agentId: env.RETELL_OUTBOUND_AGENT_ID || '',
    fromNumber: env.OUTREACH_FROM_NUMBER || ''
  };
}

/** What the dashboard shows about the switches (no numbers, only how many). */
function outreachStatus(env) {
  const s = settings(env);
  return { enabled: s.enabled, live: s.live, test_numbers: s.testNumbers.size, agent_configured: !!s.agentId, per_tick: s.perTick };
}

function fromNumberFor(office, s) { return toE164(office.dental?.outreach?.from_number) || toE164(s.fromNumber) || toE164(office.phone); }
function callbackNumberFor(office, s) { return toE164(office.dental?.outreach?.callback_number) || fromNumberFor(office, s); }
function spoken(e164) { const d = String(e164 || '').replace(/^\+1/, ''); return d.length === 10 ? `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}` : String(e164 || ''); }

/** Retell POST /v2/create-phone-call. Injected as deps.retell in tests. */
function createRetellClient({ apiKey, fetchImpl = fetch }) {
  return {
    async createPhoneCall(body) {
      const res = await fetchImpl('https://api.retellai.com/v2/create-phone-call', {
        method: 'POST', headers: { Authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' }, body: JSON.stringify(body)
      });
      const text = await res.text();
      if (!res.ok) { const e = new Error(`retell ${res.status}`); e.code = `retell_${res.status}`; e.detail = text.slice(0, 200); throw e; }
      return JSON.parse(text);
    }
  };
}

async function dialTarget({ office, campaign, target, deps, s, now }) {
  const { phi, campaigns, retell } = deps;
  const attempt = (target.attempts || 0) + 1;
  const req = buildOutboundCallRequest({
    office: { ...office, phone: spoken(callbackNumberFor(office, s)) },
    patient: { phone: target.phone, first_name: target.first_name, provider_last_name: target.provider_last_name },
    campaign: target.campaign, fromNumber: fromNumberFor(office, s), agentId: s.agentId,
    metadata: { campaign_id: campaign.id, target_id: target.id }
  });
  req.idempotency_key = `${campaign.id}-${target.id}-${attempt}`;
  let call;
  try {
    call = await retell.createPhoneCall(req);
  } catch (e) {
    log.warn('outreach dial failed', { office_id: office.id, campaign_id: campaign.id, error_code: e.code || e.name });
    await report(deps, 'dial_failed', { office, code: e.code || e.name });
    await campaigns.updateTarget(campaign.id, target.id, { status: 'queued', last_error: e.code || 'error', next_attempt_at: new Date(now.getTime() + 3600000).toISOString() });
    return false;
  }
  const at = now.toISOString();
  await campaigns.updateTarget(campaign.id, target.id, { status: 'dialing', attempts: attempt, last_attempt_at: at, last_call_id: call.call_id });
  await phi.addOutreach({ office_id: office.id, campaign: target.campaign, campaign_id: campaign.id, phone_e164: target.phone, channel: 'voice', status: 'sent', retell_call_id: call.call_id, created_at: at });
  // Pre-create the call row so it shows in Calls right away. from_number = the patient (the other party), as for inbound.
  await phi.upsertCall(call.call_id, {
    office_id: office.id, direction: 'outbound', from_number: target.phone, to_number: req.from_number, started_at: at,
    caller_name: `${target.first_name} ${target.last_name || ''}`.trim().slice(0, 80), campaign_id: campaign.id, campaign_name: campaign.name,
    campaign_type: target.campaign, campaign_target_id: target.id, reason: REASON[target.campaign]
  });
  return true;
}

const REASON = { hygiene_recall: 'Outreach: recall', unscheduled_treatment: 'Outreach: unscheduled treatment', lapsed_patient: 'Outreach: lapsed patient' };

/** One scheduler tick over every running campaign of every office. */
async function runOutreach({ deps, now = new Date() }) {
  const s = settings(deps.env || {});
  if (!s.enabled) return { ok: true, skipped: 'disabled' };
  if (!s.agentId || !deps.retell) return { ok: false, skipped: 'not_configured' };
  if (!s.live && !s.testNumbers.size) return { ok: true, skipped: 'test_mode_without_numbers' };
  const { campaigns, officeStore, phi } = deps;
  const totals = { dialed: 0, blocked: 0, held: 0, waiting: 0, completed_campaigns: 0 };

  for (const { id: officeId } of await officeStore.listDental()) {
    const office = await officeStore.getById(officeId);
    // Per-office switch (Office settings, Svaraa admins only): AI calls are off unless channels.voice is true.
    if (!office || !office.active || !outreachChannels(office).voice || !fromNumberFor(office, s)) continue;
    let budget = s.perTick;
    // Only voice campaigns are dialed here. SMS campaigns wait for the text sender (A2P is approved; texting is not switched on).
    for (const campaign of (await campaigns.listCampaigns(officeId)).filter((c) => c.status === 'running' && (c.channel || 'voice') === 'voice')) {
      const targets = await campaigns.listTargets(campaign.id);
      // Calls whose end webhook never arrived: count the attempt, put back in the queue.
      for (const t of targets.filter((x) => x.status === 'dialing' && now - new Date(x.last_attempt_at) > STUCK_MS)) {
        await campaigns.updateTarget(campaign.id, t.id, { status: 'queued', next_attempt_at: new Date(now.getTime() + s.retryHours * 3600000).toISOString() });
        t.status = 'queued';
      }
      const due = targets.filter((t) => t.status === 'queued' && (!t.next_attempt_at || new Date(t.next_attempt_at) <= now))
        .sort((a, b) => (a.attempts || 0) - (b.attempts || 0) || (a.id < b.id ? -1 : 1));
      for (const t of due) {
        if (budget <= 0) break;
        if (!s.live && !s.testNumbers.has(t.phone)) { totals.held++; continue; }
        const gate = await checkOutreach({
          office, channel: 'voice', campaign: t.campaign, now, phi,
          patient: { phone: t.phone, phone_source: campaign.attestation ? 'patient_provided' : undefined },
          rules: campaign.attestation ? { rely_on_provided_number: true } : {}
        });
        if (!gate.allowed) {
          if (PERMANENT_BLOCKS.has(gate.reason)) {
            await campaigns.updateTarget(campaign.id, t.id, { status: 'blocked', block_reason: gate.reason });
            await phi.addOutreach({ office_id: office.id, campaign: t.campaign, campaign_id: campaign.id, phone_e164: t.phone, channel: 'voice', status: 'blocked', block_reason: gate.reason, created_at: now.toISOString() });
            totals.blocked++;
          } else {
            totals.waiting++;
            const hours = WAIT_BLOCKS[gate.reason];
            if (hours) await campaigns.updateTarget(campaign.id, t.id, { next_attempt_at: new Date(now.getTime() + hours * 3600000).toISOString(), last_wait_reason: gate.reason });
            if (hours === 0) break; // quiet hours/day/holiday apply to the whole office right now
          }
          continue;
        }
        if (await dialTarget({ office, campaign, target: t, deps, s, now })) { budget--; totals.dialed++; t.status = 'dialing'; }
      }
      const sum = summarize(targets);
      if (!sum.queued && !sum.dialing) { await campaigns.setStatus(campaign.id, 'completed'); totals.completed_campaigns++; }
    }
  }
  log.info('outreach tick', totals);
  return { ok: true, ...totals };
}

// ---------- Call results ----------
const RETRYABLE = { voicemail_reached: 'voicemail', dial_no_answer: 'no_answer', dial_busy: 'no_answer', user_declined: 'no_answer', ivr_reached: 'no_answer' };
const OUTCOME_TO_STATUS = { requested: 'requested', booked: 'requested', pending_confirmation: 'requested', opted_out: 'opted_out',
  callback_requested: 'callback', message_taken: 'callback', wrong_person: 'wrong_person', not_interested: 'answered' };

/**
 * After call_ended for an outreach call (metadata.campaign_id): record what happened on the
 * target, and requeue no-answer / voicemail while attempts remain.
 */
async function handleOutreachCallEnded(call, callRow, deps, now = new Date()) {
  const { campaigns, phi } = deps;
  const cid = call.metadata?.campaign_id; const tid = call.metadata?.target_id;
  if (!campaigns || !cid || !tid) return null;
  const [campaign, target] = [await campaigns.getCampaign(cid), await campaigns.getTarget(cid, tid)];
  if (!campaign || !target) return null;
  const s = settings(deps.env || {});
  const reason = call.disconnection_reason || '';
  const talked = (call.transcript || '').length >= 20;
  let status; let retry = false;

  if (reason === 'user_requested_dnc') {
    status = 'opted_out';
    await phi.addOptOut(campaign.office_id, target.phone, 'all', 'verbal_on_call');
  } else if (reason === 'invalid_destination') {
    status = 'blocked';
  } else if (RETRYABLE[reason] || (!talked && !callRow?.outcome && ['user_hangup', 'inactivity'].includes(reason))) {
    status = RETRYABLE[reason] || 'no_answer'; retry = true;
  } else if (reason.startsWith('error') || /^(dial_failed|telephony_|sip_|network_|marked_as_spam|concurrency|no_valid_payment|credit_exhausted|budget_reached)/.test(reason)) {
    status = 'failed'; retry = true;
  } else {
    status = OUTCOME_TO_STATUS[callRow?.outcome] || 'answered';
  }
  const patch = { status, last_result: reason || status, last_call_id: call.call_id };
  if (status === 'blocked') patch.block_reason = 'invalid_phone';
  if (retry && (target.attempts || 0) < (campaign.max_attempts || 2)) {
    patch.status = 'queued'; patch.last_result = status;
    patch.next_attempt_at = new Date(now.getTime() + s.retryHours * 3600000).toISOString();
  }
  await campaigns.updateTarget(cid, tid, patch);
  return patch;
}

module.exports = { runOutreach, handleOutreachCallEnded, createRetellClient, outreachStatus, settings, PERMANENT_BLOCKS };
