#!/usr/bin/env node
/**
 * Turn the NexHealth Developer Portal demo practice into a sample Dentrix-style office
 * the receptionist can book into. Zero dependencies. Uses ONLY the sandbox key and
 * made-up patients (no BAA is signed yet, so never point this at a real practice).
 *
 *   export NEXHEALTH_API_KEY=<sandbox key from developers.nexhealth.com > API Key>
 *
 *   node scripts/nexhealth-sandbox.js discover
 *       What the demo practice has: institution/subdomain, location, providers, operatories,
 *       appointment types, working hours, and whether a sync (real PMS) is behind it.
 *   node scripts/nexhealth-sandbox.js setup [--out nexhealth-office.json]
 *       Idempotent. Creates the four visit types the receptionist books (new patient exam,
 *       cleaning, emergency, consult) and a Mon-Fri 8:00-17:00 schedule for up to two providers,
 *       each in its own operatory, then checks /available_slots returns openings.
 *       Writes the office's `nexhealth` block for `scripts/dental-office.js nexhealth`.
 *   node scripts/nexhealth-sandbox.js check [--file nexhealth-office.json]
 *       Onboarding check: every visit type in the office block is linked to a chair and shows
 *       open times. An unlinked type returns no slots and no error, so Ava would quietly say
 *       "no openings". Exits 1 if any type fails. `setup` runs it too.
 *   node scripts/nexhealth-sandbox.js smoke [--keep]
 *       Books one cleaning for a made-up patient ("Testy Svaraa"), reads it back, then cancels it
 *       (unless --keep). Proves the API path without a phone call.
 *   node scripts/nexhealth-sandbox.js webhook https://<api>/nexhealth/webhook
 *       Registers the endpoint, subscribes appointment_insertion, prints the secret_key
 *       (goes in deploy/.env.deploy as NEXHEALTH_WEBHOOK_SECRET). Only matters once a real
 *       or Open Dental sync is connected; the bare demo practice never sends that event.
 */
const fs = require('node:fs');
const { NexHealthClient } = require('../src/nexhealth/client');
const { checkVisitTypes, formatCheck } = require('../src/nexhealth/visit-types');

const VISIT_TYPES = [
  { kind: 'new_patient_exam', name: 'New Patient Exam', minutes: 60 },
  { kind: 'hygiene_recall', name: 'Cleaning / Checkup', minutes: 60 },
  { kind: 'emergency_exam', name: 'Emergency Visit', minutes: 30 },
  { kind: 'consult', name: 'Consultation', minutes: 30 }
];
const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];

const opt = (args, k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : d; };
const list = (r) => (Array.isArray(r.data) ? r.data : Object.values(r.data || {}).find(Array.isArray) || []);
const today = () => new Date().toISOString().slice(0, 10);

async function context(nex) {
  const inst = list(await nex.request('GET', '/institutions'));
  if (!inst.length) throw new Error('No institutions on this key. Is it the sandbox key from the Developer Portal?');
  const i = inst[0]; const loc = (i.locations || [])[0];
  if (!loc) throw new Error(`Institution ${i.subdomain} has no locations`);
  const q = { subdomain: i.subdomain, location_id: loc.id };
  const [providers, operatories, types, hours, syncs] = await Promise.all([
    nex.request('GET', '/providers', { ...q, per_page: 50 }).then(list),
    nex.request('GET', '/operatories', { ...q, per_page: 50 }).then(list).catch(() => []),
    nex.request('GET', '/appointment_types', q).then(list).catch(() => []),
    nex.request('GET', '/working_hours', q).then(list).catch(() => []),
    nex.request('GET', '/sync_status', { subdomain: i.subdomain }).then(list).catch(() => [])
  ]);
  return { inst: i, loc, q, providers, operatories, types, hours, syncs };
}

async function discover(nex) {
  const c = await context(nex);
  console.log(`Institution  ${c.inst.name || ''}  subdomain=${c.inst.subdomain}  institution_id=${c.inst.id}`);
  console.log(`Location     ${c.loc.name || ''}  location_id=${c.loc.id}  tz=${c.loc.tz || c.loc.timezone || '?'}  insert_appt_client=${c.loc.insert_appt_client}`);
  console.log(`PMS sync     ${c.syncs.length ? c.syncs.map((s) => s.emr?.display_name || 'sync').join(', ') : 'none (demo practice: bookings are accepted but never written to a PMS)'}`);
  console.log(`Providers    ${c.providers.map((p) => `${p.id}:${p.name || [p.first_name, p.last_name].join(' ')}`).join(' | ') || 'none'}`);
  console.log(`Operatories  ${c.operatories.map((o) => `${o.id}:${o.name}`).join(' | ') || 'none'}`);
  console.log(`Visit types  ${c.types.map((t) => `${t.id}:${t.name} (${t.minutes}m)`).join(' | ') || 'none'}`);
  console.log(`Work hours   ${c.hours.length} record(s)`);
  return c;
}

async function setup(nex, args) {
  const c = await context(nex);
  const providers = c.providers.filter((p) => !p.inactive).slice(0, 2);
  if (!providers.length) throw new Error('Demo practice has no providers; ask developers@nexhealth.com for test data');

  // 1. Visit types (NexHealth-only categories; they set slot length).
  const types = {};
  for (const v of VISIT_TYPES) {
    let t = c.types.find((x) => (x.name || '').toLowerCase() === v.name.toLowerCase());
    if (!t) {
      const r = await nex.request('POST', '/appointment_types', { subdomain: c.inst.subdomain },
        { appointment_type: { name: v.name, minutes: v.minutes, bookable_online: false }, location_id: c.loc.id });
      t = r.data?.appointment_type || r.data;
      console.log(`created visit type ${v.name} (${t.id})`);
    } else console.log(`visit type ${v.name} exists (${t.id})`);
    types[v.kind] = { id: t.id, minutes: t.minutes || v.minutes };
  }
  types.follow_up = types.consult; // follow-ups book like a consult

  // 2. Working hours: one provider per operatory, Mon-Fri 8-5, all four visit types.
  const typeIds = [...new Set(Object.values(types).map((t) => t.id))];
  for (const [n, p] of providers.entries()) {
    if (c.hours.some((h) => String(h.provider_id) === String(p.id))) { console.log(`provider ${p.id} already has working hours`); continue; }
    const op = c.operatories[n] || c.operatories[0];
    await nex.request('POST', '/working_hours', c.q, { working_hour: {
      active: true, provider_id: p.id, ...(op ? { operatory_id: op.id } : {}),
      begin_time: '08:00', end_time: '17:00', days: DAYS, appointment_type_ids: typeIds
    } });
    console.log(`working hours Mon-Fri 08:00-17:00 for provider ${p.id}${op ? ` in operatory ${op.id}` : ''}`);
  }

  // 3. Prove openings exist.
  const loc = { subdomain: c.inst.subdomain, location_id: c.loc.id };
  const groups = await nex.availableSlots(loc, { startDate: today(), days: 7, appointmentTypeId: types.hygiene_recall.id, providerIds: providers.map((p) => p.id) });
  const n = groups.reduce((a, g) => a + (g.slots || []).length, 0);
  console.log(`available cleaning slots next 7 days: ${n}`);
  if (!n) console.log('  none yet: give NexHealth a minute, or check the location timezone and working hours in the portal');

  const cfg = { subdomain: c.inst.subdomain, location_id: c.loc.id, provider_ids: providers.map((p) => p.id), appointment_types: types, sandbox: true, pms_label: 'Dentrix (NexHealth demo practice)' };
  const out = opt(args, 'out', 'nexhealth-office.json');
  fs.writeFileSync(out, JSON.stringify(cfg, null, 2));
  const rows = await checkVisitTypes(nex, cfg);
  console.log(`\nvisit types:\n${formatCheck(rows)}`);
  console.log(`\nwrote ${out}. Next: node scripts/dental-office.js nexhealth <testOfficeId> --file ${out} --live`);
}

async function check(nex, args) {
  const cfg = JSON.parse(fs.readFileSync(opt(args, 'file', 'nexhealth-office.json'), 'utf8'));
  const rows = await checkVisitTypes(nex, cfg);
  console.log(formatCheck(rows));
  if (rows.some((r) => !r.ok)) {
    console.log('\nFix in NexHealth (link the visit type to a chair, or map the kind to a type that is) before turning on live booking.');
    process.exitCode = 1;
  }
}

async function smoke(nex, args) {
  const cfgFile = opt(args, 'file', 'nexhealth-office.json');
  const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
  const loc = { subdomain: cfg.subdomain, location_id: cfg.location_id };
  const groups = await nex.availableSlots(loc, { startDate: today(), days: 7, appointmentTypeId: cfg.appointment_types.hygiene_recall.id, providerIds: cfg.provider_ids });
  const slot = groups.flatMap((g) => g.slots || []).find((s) => new Date(s.time) > new Date(Date.now() + 3600e3));
  if (!slot) throw new Error('no open slot in the next 7 days; run setup first');
  const pt = await nex.createPatient(loc, { providerId: slot.provider_id, firstName: 'Testy', lastName: 'Svaraa', dateOfBirth: '1990-01-01', phone: '+12025550143', gender: 'Female', email: 'testy.svaraa@example.com' });
  const appt = await nex.createAppointment(loc, { patient_id: pt.id, provider_id: slot.provider_id, operatory_id: slot.operatory_id,
    appointment_type_id: cfg.appointment_types.hygiene_recall.id, start_time: slot.time, end_time: slot.end_time, note: 'Svaraa sandbox smoke test' });
  console.log(`booked appt ${appt.id} at ${slot.time} for patient ${pt.id}${pt.existing ? ' (existing)' : ''}`);
  const back = await nex.request('GET', `/appointments/${appt.id}`, { subdomain: cfg.subdomain });
  const a = back.data?.appt || back.data;
  console.log(`read back: start=${a?.start_time} foreign_id=${a?.foreign_id} (null = no PMS behind the demo practice)`);
  if (!args.includes('--keep')) {
    await nex.request('PATCH', `/appointments/${appt.id}`, { subdomain: cfg.subdomain }, { appt: { cancelled: true } });
    console.log('cancelled it again (pass --keep to leave it on the schedule)');
  }
}

async function webhook(nex, args) {
  const url = args[0];
  if (!/^https:\/\/.+\/nexhealth\/webhook$/.test(url || '')) throw new Error('usage: webhook https://<api>/nexhealth/webhook');
  const c = await context(nex);
  const ep = (await nex.request('POST', '/webhook_endpoints', {}, { target_url: url })).data;
  await nex.request('POST', `/webhook_endpoints/${ep.id}/webhook_subscriptions`, { subdomain: c.inst.subdomain }, { resource_type: 'Appointment', event: 'appointment_insertion' });
  console.log(`endpoint ${ep.id} subscribed to appointment_insertion for ${c.inst.subdomain}`);
  console.log(`NEXHEALTH_WEBHOOK_SECRET=${ep.secret_key}   <- put in deploy/.env.deploy, then redeploy`);
}

(async () => {
  const [cmd, ...args] = process.argv.slice(2);
  const cmds = { discover, setup, check, smoke, webhook };
  if (!cmds[cmd]) { console.log('usage: nexhealth-sandbox.js discover | setup [--out F] | check [--file F] | smoke [--file F] [--keep] | webhook <url>'); process.exit(2); }
  const nex = new NexHealthClient({ apiKey: process.env.NEXHEALTH_API_KEY, ...(process.env.NEXHEALTH_BASE_URL ? { baseUrl: process.env.NEXHEALTH_BASE_URL } : {}) });
  await cmds[cmd](nex, args);
})().catch((e) => { console.error(`failed: ${e.message}${e.detail ? ` (${e.detail})` : ''}`); process.exit(1); });
