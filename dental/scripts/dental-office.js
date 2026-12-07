#!/usr/bin/env node
/**
 * Dental office settings in DynamoDB (<prefix>-items). Zero dependencies: talks to
 * DynamoDB through the aws CLI, and to Supabase (migration only) through fetch.
 *
 *   node scripts/dental-office.js migrate [--force]
 *       Copy every dental office (businesses.ai_config.vertical = 'dental', plus OFFICE_ID)
 *       and its active phone numbers from Supabase. Offices already in DynamoDB are skipped
 *       unless --force (so settings edited in the dashboard are never overwritten).
 *       Reads only; the Supabase rows are left as they are. Needs SUPABASE_URL, SUPABASE_SERVICE_KEY.
 *   node scripts/dental-office.js add --name "Smile Dental" --phone +15551234567 --email owner@x.com [--timezone America/Chicago]
 *       New office (request mode). Prints its id; edit the rest in the dashboard's Office settings.
 *   node scripts/dental-office.js list
 *
 * Env: AWS_REGION (us-east-1), PREFIX (svaraa-dental).
 */
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { officeItem, phoneItem } = require('../src/store/office-store');

const PREFIX = process.env.PREFIX || 'svaraa-dental';
const TABLE = `${PREFIX}-items`;
const REGION = process.env.AWS_REGION || 'us-east-1';

// ---------- DynamoDB JSON ----------
function toAttr(v) {
  if (v === null || v === undefined) return { NULL: true };
  if (typeof v === 'string') return { S: v };
  if (typeof v === 'number') return { N: String(v) };
  if (typeof v === 'boolean') return { BOOL: v };
  if (Array.isArray(v)) return { L: v.map(toAttr) };
  return { M: Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => [k, toAttr(x)])) };
}
function fromAttr(a) {
  if ('S' in a) return a.S; if ('N' in a) return Number(a.N); if ('BOOL' in a) return a.BOOL; if ('NULL' in a) return null;
  if ('L' in a) return a.L.map(fromAttr); if ('M' in a) return Object.fromEntries(Object.entries(a.M).map(([k, x]) => [k, fromAttr(x)]));
  return undefined;
}
function aws(args) {
  const out = execFileSync('aws', [...args, '--region', REGION, '--output', 'json'], { encoding: 'utf8' });
  return out.trim() ? JSON.parse(out) : {};
}
function withFile(obj, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'office-')); const f = path.join(dir, 'x.json');
  fs.writeFileSync(f, JSON.stringify(obj)); try { return fn(`file://${f}`); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
const getItem = (key) => withFile(toAttr(key).M, (f) => aws(['dynamodb', 'get-item', '--table-name', TABLE, '--key', f])).Item;
const putItem = (item) => withFile(toAttr(item).M, (f) => aws(['dynamodb', 'put-item', '--table-name', TABLE, '--item', f]));

// ---------- commands ----------
async function migrate(force) {
  const url = process.env.SUPABASE_URL; const key = process.env.SUPABASE_SERVICE_KEY;
  if (!url || !key) throw new Error('SUPABASE_URL and SUPABASE_SERVICE_KEY are needed for the one-time migration');
  const headers = { apikey: key, Authorization: `Bearer ${key}` };
  const cols = 'id,name,email,timezone,business_hours,ai_config,active,appointment_handling_enabled,booking_mode,call_summary_email_enabled';
  const get = async (q) => { const r = await fetch(`${url}/rest/v1/${q}`, { headers }); if (!r.ok) throw new Error(`supabase ${r.status}`); return r.json(); };
  const rows = await get(`businesses?select=${cols}&ai_config->>vertical=eq.dental`);
  if (process.env.OFFICE_ID && !rows.some((r) => r.id === process.env.OFFICE_ID)) rows.push(...await get(`businesses?select=${cols}&id=eq.${process.env.OFFICE_ID}`));
  let copied = 0;
  for (const b of rows) {
    const phones = (await get(`business_phone_numbers?select=phone_number&business_id=eq.${b.id}&active=eq.true`)).map((p) => p.phone_number);
    const exists = getItem({ pk: `OFFICE#${b.id}`, sk: 'PROFILE' });
    if (exists && !force) { console.log(`skip  ${b.name} (already in DynamoDB)`); }
    else {
      if (!b.ai_config?.vertical) b.ai_config = { ...(b.ai_config || {}), vertical: 'dental' };
      putItem(officeItem(b)); copied++;
      console.log(`copy  ${b.name}  ${b.id}`);
    }
    for (const p of phones) {
      if (!getItem({ pk: `PHONE#${p}`, sk: 'OFFICE' }) || force) { putItem(phoneItem(p, b.id)); console.log(`      number ***${p.slice(-4)} -> ${b.name}`); }
    }
  }
  console.log(`${rows.length} dental office(s) found, ${copied} copied. Supabase left unchanged.`);
}

function add(args) {
  const opt = (k) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : undefined; };
  const name = opt('name'); const phone = opt('phone'); const email = opt('email');
  if (!name || !/^\+1\d{10}$/.test(phone || '') || !email) throw new Error('need --name, --phone +1XXXXXXXXXX and --email');
  if (getItem({ pk: `PHONE#${phone}`, sk: 'OFFICE' })) throw new Error(`${phone} already belongs to an office`);
  const id = opt('id') || crypto.randomUUID();
  putItem(officeItem({ id, name, email, timezone: opt('timezone') || 'America/New_York', active: true, appointment_handling_enabled: true,
    booking_mode: 'capture', call_summary_email_enabled: true, business_hours: {}, ai_config: { vertical: 'dental', dental: {} } }));
  putItem(phoneItem(phone, id));
  console.log(`added ${name}  id=${id}  number=${phone}`);
}

function list() {
  const out = withFile({ ':p': { S: 'DENTAL_OFFICES' } }, (f) => aws(['dynamodb', 'query', '--table-name', TABLE, '--index-name', 'gsi1',
    '--key-condition-expression', 'gsi1pk = :p', '--expression-attribute-values', f]));
  for (const it of out.Items || []) { const o = fromAttr({ M: it }); console.log(`${o.id}  ${o.name}  ${o.timezone}  ${o.email || ''}`); }
}

(async () => {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === 'migrate') await migrate(rest.includes('--force'));
  else if (cmd === 'add') add(rest);
  else if (cmd === 'list') list();
  else { console.log('usage: dental-office.js migrate [--force] | add --name N --phone +1... --email E [--timezone TZ] | list'); process.exit(2); }
})().catch((e) => { console.error(e.message); process.exit(1); });
