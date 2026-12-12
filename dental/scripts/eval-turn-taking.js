#!/usr/bin/env node
/**
 * Turn-taking check over a real phone path, against the STAGING agent only (from eval-retell.js's
 * .eval-state.json). Retell registers a call for the staging agent; Twilio dials it by SIP URI and
 * plays a scripted caller who pauses the way real callers do (slow spelling, numbers in chunks,
 * "hold on", thinking out loud). Then it measures, from Retell's word timings, how often Ava
 * started talking while the caller was mid-answer.
 *
 *   set -a; source deploy/.env.deploy; set +a
 *   node scripts/eval-turn-taking.js [--responsiveness 0.6] [--dynamic 1] [--interruption 0.6]
 *
 * Applies the given settings to the STAGING agent first. Costs one ~2.5 minute call.
 */
const fs = require('node:fs');
const path = require('node:path');
const { vars } = require('../eval/vars');

const ROOT = path.join(__dirname, '..');
const state = JSON.parse(fs.readFileSync(path.join(ROOT, '.eval-state.json'), 'utf8'));
const { RETELL_API_KEY: RKEY, TWILIO_ACCOUNT_SID: SID, TWILIO_AUTH_TOKEN: TOKEN } = process.env;
const FROM = process.env.TURN_TEST_FROM || '+17077020520';
const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i >= 0 ? process.argv[i + 1] : d; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function rt(method, route, body) {
  const res = await fetch(`https://api.retellai.com${route}`, { method, headers: { Authorization: `Bearer ${RKEY}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const t = await res.text(); if (!res.ok) throw new Error(`${method} ${route} -> ${res.status} ${t.slice(0, 300)}`); return t ? JSON.parse(t) : {};
}
async function tw(method, url, form) {
  const res = await fetch(url, { method, headers: { Authorization: 'Basic ' + Buffer.from(`${SID}:${TOKEN}`).toString('base64'), 'content-type': 'application/x-www-form-urlencoded' }, body: form ? new URLSearchParams(form).toString() : undefined });
  const t = await res.text(); if (!res.ok) throw new Error(`Twilio ${res.status} ${t.slice(0, 300)}`); return JSON.parse(t);
}

// Scripted caller. Gaps are where a real caller pauses mid-answer; Ava should NOT take the turn there.
// Each step: [say, pauseAfterSeconds, midAnswer] — midAnswer=true means the caller isn't done yet.
const SCRIPT = [
  ['Hi. I need to make an appointment for my son.', 5, false],
  ['His name is, um,', 1.6, true],
  ['Bhargav.', 1.4, true],
  ['B, H, A,', 1.6, true],
  ['R, G, A, V.', 5, false],
  ['Last name Surya-devara.', 6, false],
  ['Hold on, let me check my calendar.', 4, true],
  ['Okay. Wednesday, or, hmm,', 1.6, true],
  ['Thursday afternoon. Thursday afternoon is better.', 6, false],
  ['No, use my cell. It is nine one six,', 1.5, true],
  ['five five five,', 1.5, true],
  ['zero one seven seven.', 6, false],
  ['Yes, that is right.', 6, false],
  ['A braces retie.', 7, false],
  ['No texts please, just call.', 6, false],
  ['No, that is all. Thank you, bye.', 4, false]
];

function twiml() {
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  return `<Response><Pause length="9"/>${SCRIPT.map(([s, p]) => `<Say voice="Polly.Joanna">${esc(s)}</Say><Pause length="${Math.max(1, Math.round(p))}"/>`).join('')}</Response>`;
}

(async () => {
  const settings = {
    responsiveness: Number(arg('responsiveness', 1)),
    enable_dynamic_responsiveness: arg('dynamic', '0') === '1',
    interruption_sensitivity: Number(arg('interruption', 0.6))
  };
  await rt('PATCH', `/update-agent/${state.agent_id}`, settings);
  const reg = await rt('POST', '/v2/register-phone-call', {
    agent_id: state.agent_id, from_number: FROM, to_number: '+12795290849', direction: 'inbound',
    retell_llm_dynamic_variables: vars('open', { caller_last4: FROM.slice(-4).split('').join(' '), callback_question: `Is the number ending in ${FROM.slice(-4).split('').join(', ')} the best one to reach you?` })
  });
  const call = await tw('POST', `https://api.twilio.com/2010-04-01/Accounts/${SID}/Calls.json`, { From: FROM, To: `sip:${reg.call_id}@sip.retellai.com`, Twiml: twiml(), TimeLimit: '240' });
  console.log('settings', JSON.stringify(settings), 'retell', reg.call_id, 'twilio', call.sid);
  for (;;) { await sleep(8000); const c = await tw('GET', `https://api.twilio.com/2010-04-01/Accounts/${SID}/Calls/${call.sid}.json`); if (!['queued', 'ringing', 'in-progress'].includes(c.status)) { console.log('twilio', c.status, c.duration + 's'); break; } }
  await sleep(10000);
  const c = await rt('GET', `/v2/get-call/${reg.call_id}`);
  const turns = (c.transcript_object || []).filter((t) => t.words?.length).map((t) => ({ role: t.role, text: t.content, start: t.words[0].start, end: t.words.at(-1).end }));
  // Ava "jumped in" if an agent turn starts while the caller is mid-answer: within the caller's
  // planned gap after a midAnswer line (approximated as: agent starts < gap after a user turn whose
  // text matches a midAnswer line), or overlaps the caller's speech.
  const mids = SCRIPT.filter((s) => s[2]).map((s) => s[0].toLowerCase().replace(/[^a-z ]/g, '').trim().split(' ').slice(0, 2).join(' '));
  let jumps = 0, overlaps = 0; const gaps = [];
  for (let i = 1; i < turns.length; i++) {
    const a = turns[i], u = turns[i - 1];
    if (a.role !== 'agent' || u.role !== 'user') continue;
    const gap = a.start - u.end; gaps.push(+gap.toFixed(2));
    if (gap < 0) overlaps++;
    const ut = u.text.toLowerCase().replace(/[^a-z ]/g, '');
    if (mids.some((m) => m && ut.endsWith(m.split(' ').at(-1)) && ut.includes(m.split(' ')[0]))) jumps++;
  }
  for (const t of turns) console.log(`${t.start.toFixed(1).padStart(6)} ${t.role.padEnd(5)} ${t.text}`);
  console.log(`\nagent replies: ${gaps.length}, median gap ${gaps.sort((a, b) => a - b)[Math.floor(gaps.length / 2)]}s, overlaps ${overlaps}, replies right after a mid-answer pause ${jumps}`);
  const out = path.join(ROOT, 'eval', 'results', `${new Date().toISOString().replace(/[:.]/g, '-')}-turns-r${settings.responsiveness}${settings.enable_dynamic_responsiveness ? '-dyn' : ''}.json`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify({ settings, call_id: reg.call_id, turns, gaps, overlaps, jumps }, null, 2));
  console.log('saved', path.relative(ROOT, out));
})().catch((e) => { console.error(e.message); process.exit(1); });
