#!/usr/bin/env node
/**
 * Run the Ava simulation suite (eval/scenarios.js) on Retell, against a STAGING copy of the
 * receptionist LLM built from the prompt in this checkout. Live calls are never touched:
 * the staging LLM is not attached to any agent or number, and every custom tool is mocked
 * (tool URLs point at eval.invalid, so an unmocked call fails instead of writing data).
 *
 *   set -a; source deploy/.env.deploy; set +a
 *   node scripts/eval-retell.js [--tag core] [--only id1,id2] [--runs 2] [--label baseline] [--model gpt-6.1-terra]
 *   node scripts/eval-retell.js --report eval/results/<file>.json      # reprint a saved report
 *
 * Writes eval/results/<timestamp>-<label>.json. Ids are kept in .eval-state.json (gitignored).
 * Cost: billed at production rates, ~17¢ per run with a Sonnet caller (2026-12-11). Keep batches small: --only/--tag, --runs 1.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { buildPrompt, BEGIN_MESSAGE, toolDefinitions } = require('../src/prompts/receptionist');
const { SCENARIOS, DEFAULT_MOCKS } = require('../eval/scenarios');
const { vars } = require('../eval/vars');

const ROOT = path.join(__dirname, '..');
const STATE = path.join(ROOT, '.eval-state.json');
const OUT = path.join(ROOT, 'eval', 'results');
const KEY = process.env.RETELL_API_KEY;
const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i >= 0 ? process.argv[i + 1] : d; };
const state = fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, 'utf8')) : { defs: {} };
const save = () => fs.writeFileSync(STATE, JSON.stringify(state, null, 2));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(method, route, body) {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`https://api.retellai.com${route}`, {
      method, headers: { Authorization: `Bearer ${KEY}`, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined
    });
    const text = await res.text();
    if (res.status === 429 && attempt < 5) { await sleep(2000 * (attempt + 1)); continue; }
    if (!res.ok) throw new Error(`${method} ${route} -> ${res.status} ${text.slice(0, 400)}`);
    return text ? JSON.parse(text) : {};
  }
}

const hash = (o) => crypto.createHash('sha256').update(JSON.stringify(o)).digest('hex').slice(0, 16);

async function stagingLlm(model) {
  const body = {
    model_config: { type: 'cascading', primary: { model }, temperature: 0.2 },
    start_speaker: 'agent',
    begin_message: BEGIN_MESSAGE,
    general_prompt: buildPrompt({ live: false }),
    general_tools: toolDefinitions('https://eval.invalid', { live: false })
  };
  if (state.llm_id) {
    try { await api('PATCH', `/update-retell-llm/${state.llm_id}`, body); return state.llm_id; }
    catch (e) { console.warn('staging LLM update failed, creating a new one:', e.message.slice(0, 120)); }
  }
  const llm = await api('POST', '/create-retell-llm', body);
  state.llm_id = llm.llm_id; state.agent_id = null; save();
  return llm.llm_id;
}

// Retell only runs tests for an LLM that an agent uses: a staging agent with no phone number and no webhook.
async function stagingAgent(llmId) {
  if (state.agent_id) return state.agent_id;
  const a = await api('POST', '/create-agent', {
    agent_name: 'Svaraa Dental STAGING (eval only, no number)',
    response_engine: { type: 'retell-llm', llm_id: llmId },
    voice_id: 'retell-Cimo', language: 'en-US'
  });
  state.agent_id = a.agent_id; save();
  return a.agent_id;
}

function definition(s, llmId) {
  const mocks = { ...DEFAULT_MOCKS, ...(s.mocks || {}) };
  return {
    name: `ava/${s.id}`,
    response_engine: { type: 'retell-llm', llm_id: llmId },
    user_prompt: `${s.caller}\n\nYou are a caller on the phone with a dental office receptionist. Reply in short, natural spoken sentences, one turn at a time. When your goal is done, say goodbye.`,
    metrics: s.criteria,
    dynamic_variables: vars(s.variant),
    tool_mocks: Object.entries(mocks).map(([tool_name, out]) => ({ tool_name, input_match_rule: { type: 'any' }, output: JSON.stringify(out) })),
    llm_model: arg('caller-model', 'gpt-6-luna') // cheapest caller; Sonnet was half of a $44 test bill on 2026-12-11
  };
}

async function upsertDefs(list, llmId) {
  const ids = [];
  for (const s of list) {
    const def = definition(s, llmId);
    const h = hash(def);
    const cur = state.defs[s.id];
    if (cur && cur.hash === h) { ids.push(cur.id); continue; }
    if (cur) {
      try { await api('PUT', `/update-test-case-definition/${cur.id}`, def); state.defs[s.id] = { id: cur.id, hash: h }; save(); ids.push(cur.id); continue; }
      catch (e) { console.warn(`update ${s.id} failed, recreating:`, e.message.slice(0, 120)); }
    }
    const d = await api('POST', '/create-test-case-definition', def);
    state.defs[s.id] = { id: d.test_case_definition_id, hash: h }; save();
    ids.push(d.test_case_definition_id);
  }
  return ids;
}

function printReport(rep) {
  const byScenario = {};
  for (const r of rep.runs) (byScenario[r.scenario] ||= []).push(r);
  let pass = 0, total = 0;
  for (const [id, runs] of Object.entries(byScenario)) {
    const p = runs.filter((r) => r.status === 'pass').length; pass += p; total += runs.length;
    console.log(`${p === runs.length ? 'PASS' : 'FAIL'}  ${p}/${runs.length}  ${id}`);
    for (const r of runs) if (r.status !== 'pass') console.log(`        ${r.status}: ${(r.explanation || '').replace(/\s+/g, ' ').slice(0, 400)}`);
  }
  console.log(`\n${rep.label}: ${pass}/${total} runs passed (${Math.round((100 * pass) / Math.max(total, 1))}%)  model=${rep.model}`);
}

(async () => {
  if (arg('report')) return printReport(JSON.parse(fs.readFileSync(arg('report'), 'utf8')));
  if (!KEY) { console.error('Set RETELL_API_KEY'); process.exit(1); }
  const tag = arg('tag'); const only = arg('only') ? arg('only').split(',') : null;
  const runs = Number(arg('runs', 1)); const label = arg('label', 'run'); const model = arg('model', 'gpt-6.1-terra');
  const list = SCENARIOS.filter((s) => (!tag || s.tags.includes(tag)) && (!only || only.includes(s.id)));
  if (!list.length) { console.error('no scenarios matched'); process.exit(1); }

  const llmId = await stagingLlm(model);
  await stagingAgent(llmId);
  const ids = await upsertDefs(list, llmId);
  const idToScenario = Object.fromEntries(list.map((s, i) => [ids[i], s.id]));
  const batch = await api('POST', '/create-batch-test', {
    test_case_definition_ids: Array.from({ length: runs }, () => ids).flat(),
    response_engine: { type: 'retell-llm', llm_id: llmId }
  });
  const bid = batch.test_case_batch_job_id;
  console.log(`batch ${bid}: ${list.length} scenarios x ${runs} runs on staging ${llmId} (${model})`);
  for (;;) {
    const b = await api('GET', `/get-batch-test/${bid}`);
    process.stdout.write(`\r  pass ${b.pass_count} fail ${b.fail_count} error ${b.error_count} / ${b.total_count}   `);
    if (b.status === 'complete') break;
    await sleep(10000);
  }
  console.log('');
  const items = []; let key;
  do {
    const page = await api('GET', `/v2/list-test-runs/${bid}?limit=1000${key ? `&pagination_key=${encodeURIComponent(key)}` : ''}`);
    items.push(...(page.items || page.test_runs || (Array.isArray(page) ? page : [])));
    key = page.has_more ? page.pagination_key : null;
  } while (key);
  const rep = {
    label, model, batch_id: bid, llm_id: llmId, at: new Date().toISOString(),
    runs: items.map((r) => ({ scenario: idToScenario[r.test_case_definition_id] || r.test_case_definition_id, status: r.status, explanation: r.result_explanation, job_id: r.test_case_job_id, transcript: r.transcript_snapshot }))
  };
  fs.mkdirSync(OUT, { recursive: true });
  const file = path.join(OUT, `${rep.at.replace(/[:.]/g, '-')}-${label}.json`);
  fs.writeFileSync(file, JSON.stringify(rep, null, 2));
  printReport(rep);
  console.log(`saved ${path.relative(ROOT, file)}`);
})().catch((e) => { console.error(e.message); process.exit(1); });
