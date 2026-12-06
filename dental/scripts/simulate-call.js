/**
 * End-to-end dry run against mocks: a new patient calls while the office is
 * open and books a new-patient exam, then a
 * second caller reports a knocked-out tooth after hours. Prints what Retell would
 * send and what our server answers. No network, no real data.
 *   npm run simulate
 */
process.env.DENTAL_SILENT = '1';
const { createApp } = require('../src/app');
const { sign } = require('../src/retell/verify');

const KEY = 'sim_key';
const OFFICE_NUMBER = '+15555550100';

async function main() {
  const day = createApp({ DENTAL_MOCKS: '1', RETELL_API_KEY: KEY }, { now: () => new Date('2027-01-12T15:00:00Z') });
  const night = createApp({ DENTAL_MOCKS: '1', RETELL_API_KEY: KEY }, { now: () => new Date('2027-01-16T03:00:00Z') });

  const post = async (app, path, body) => {
    const raw = JSON.stringify(body);
    const r = await app.route({ method: 'POST', path, headers: { 'x-retell-signature': sign(raw, KEY, Date.now()) }, rawBody: raw });
    return r.body ? JSON.parse(r.body) : { status: r.status };
  };
  const say = (who, text) => console.log(`${who.padEnd(8)} ${text}`);
  const step = (name, out) => console.log(`  ↳ ${name} → ${JSON.stringify(out)}`);

  console.log('\n=== Call 1: new patient, office open (Tue 10:00 ET), live booking ===');
  const inbound = await post(day, '/retell/inbound', { event: 'call_inbound', call_inbound: { from_number: '+15555550177', to_number: OFFICE_NUMBER } });
  const vars = inbound.call_inbound.dynamic_variables;
  const meta = inbound.call_inbound.metadata;
  say('Ava', `Thanks for calling ${vars.office_name}, this is ${vars.ai_name}, the office's AI assistant. ${vars.recording_disclosure} How can I help you today?`);
  say('Caller', "Hi, I just moved here and need a dentist. Do you take Delta Dental?");
  say('Ava', "Welcome! Yes, we're in network with Delta Dental PPO, and the team will verify your benefits before the visit. Can I get the patient's first and last name?");
  const call = { call_id: 'sim_1', from_number: '+15555550177', to_number: OFFICE_NUMBER, direction: 'inbound', metadata: meta };
  await post(day, '/retell/events', { event: 'call_started', call: { ...call, start_timestamp: Date.now() } });
  const t = (name, args) => post(day, `/retell/tools/${name}`, { name, args, call });
  let r = await t('lookup_patient', { first_name: 'Ana', last_name: 'Nguyen', date_of_birth: '1992-02-02' }); step('lookup_patient', r);
  say('Ava', 'Thanks, Ana. What works best for your first visit, mornings or afternoons?');
  say('Caller', 'Mornings, this week if possible.');
  say('Ava', 'Let me check the schedule.');
  r = await t('find_open_slots', { appointment_kind: 'new_patient_exam', time_of_day: 'morning' }); step('find_open_slots', r);
  say('Ava', `I have ${r.slots[0].time} or ${r.slots[1].time}. Which is better?`);
  say('Caller', 'The first one.');
  r = await t('book_appointment', { appointment_kind: 'new_patient_exam', slot_id: r.slots[0].slot_id, new_patient: { first_name: 'Ana', last_name: 'Nguyen', date_of_birth: '1992-02-02', phone: '5555550177', insurance_carrier: 'Delta Dental' } });
  step('book_appointment', r);
  say('Ava', r.status === 'confirmed' ? `You're booked for ${r.time}.` : "I've sent that to the schedule; you'll get a text to confirm.");
  say('Ava', 'Is it okay if we text this number about your appointment?');
  say('Caller', 'Sure.');
  r = await t('record_sms_consent', { phone: '5555550177', consented: true, scope: 'appointments' }); step('record_sms_consent', r);

  console.log('\n=== Call 2: knocked-out tooth, Friday 10 PM ET, on-call callback ===');
  const in2 = await post(night, '/retell/inbound', { event: 'call_inbound', call_inbound: { from_number: '+15555550123', to_number: OFFICE_NUMBER } });
  say('Ava', `(office is ${in2.call_inbound.dynamic_variables.open_now}) ...How can I help you today?`);
  say('Caller', "My son fell off his bike and knocked out his front tooth. He's 14.");
  say('Ava', 'I\'m so sorry. Is he having any trouble breathing, or did he hit his head or pass out?');
  say('Caller', 'No, just the tooth, and his lip is bleeding a little.');
  say('Ava', "Okay. Pick the tooth up by the top, not the root, and don't scrub it. If you can, keep it in a cup of milk. I'm alerting the on-call dentist now.");
  const call2 = { call_id: 'sim_2', from_number: '+15555550123', to_number: OFFICE_NUMBER, direction: 'inbound', metadata: in2.call_inbound.metadata };
  r = await post(night, '/retell/tools/escalate_emergency', { name: 'escalate_emergency', args: { tier: 2, summary: '14-year-old knocked out a front tooth falling off a bike', patient_name: 'Leo Lopez', callback_number: '5555550123' }, call: call2 });
  step('escalate_emergency', r);
  say('Ava', `The on-call dentist will call you back within ${r.callback_within_minutes} minutes at this number. If anything gets worse, go to the nearest emergency room.`);
  console.log('\nPages sent (no PHI):', JSON.stringify(night.deps.notifier.pages));
  console.log('Front-desk inbox (PHI store):', JSON.stringify((await night.deps.phi.listMessages(meta.office_id)).map((m) => ({ urgency: m.urgency, reason: m.reason, note: m.note }))));
}

main().catch((e) => { console.error(e); process.exit(1); });
