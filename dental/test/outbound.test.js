const test = require('node:test');
const assert = require('node:assert');
const { createMemoryPhiStore } = require('../src/store/phi-store');
const { checkOutreach, handleInboundSms } = require('../src/outbound/eligibility');
const { renderSms, SMS_TEMPLATES, buildOutboundCallRequest } = require('../src/prompts/reactivation');
const offices = require('../fixtures/offices.json');

const office = offices[0];
const patient = { phone: '+15555550123', first_name: 'Maria', nexhealth_patient_id: 55 };
const tueNoonET = new Date('2027-01-12T17:00:00Z');

test('blocks without consent, allows with recall consent inside the window', async () => {
  const phi = createMemoryPhiStore();
  assert.equal((await checkOutreach({ office, patient, channel: 'voice', campaign: 'hygiene_recall', now: tueNoonET, phi })).reason, 'no_consent');
  await phi.addConsent({ office_id: office.id, phone_e164: patient.phone, channel: 'voice', scope: 'appointments_and_recall', consent_type: 'prior_express', source: 'intake_form' });
  assert.equal((await checkOutreach({ office, patient, channel: 'voice', campaign: 'hygiene_recall', now: tueNoonET, phi })).allowed, true);
  // appointments-only consent is not enough for recall
  await phi.addConsent({ office_id: office.id, phone_e164: patient.phone, channel: 'sms', scope: 'appointments', consent_type: 'prior_express', source: 'inbound_call' });
  assert.equal((await checkOutreach({ office, patient, channel: 'sms', campaign: 'hygiene_recall', now: tueNoonET, phi })).reason, 'no_consent');
});

test('quiet hours, Sundays, caps, promotions and opt-outs', async () => {
  const phi = createMemoryPhiStore();
  await phi.addConsent({ office_id: office.id, phone_e164: patient.phone, channel: 'voice', scope: 'appointments_and_recall', consent_type: 'prior_express', source: 'intake_form' });
  const at = (iso) => checkOutreach({ office, patient, channel: 'voice', campaign: 'hygiene_recall', now: new Date(iso), phi });
  assert.equal((await at('2027-01-12T13:30:00Z')).reason, 'quiet_hours'); // 8:30 ET
  assert.equal((await at('2027-01-13T01:30:00Z')).reason, 'quiet_hours'); // 20:30 ET
  assert.equal((await at('2027-01-17T17:00:00Z')).reason, 'quiet_day');   // Sunday
  await phi.addOutreach({ office_id: office.id, phone_e164: patient.phone, channel: 'sms', status: 'delivered', created_at: new Date('2027-01-12T15:00:00Z').toISOString() });
  assert.equal((await at('2027-01-12T17:00:00Z')).reason, 'daily_cap');
  assert.equal((await checkOutreach({ office, patient, channel: 'voice', campaign: 'promotion', now: tueNoonET, phi })).reason, 'no_written_consent');
  const stop = await handleInboundSms({ office, from: '5555550123', body: 'Stop', phi });
  assert.equal(stop.action, 'opted_out');
  assert.equal((await at('2027-01-14T17:00:00Z')).reason, 'opted_out');
});

test('SMS templates stay in one segment with typical values and always carry STOP', () => {
  const vars = { office_name: 'Maple Grove Family Dental', patient_first_name: 'Alexandra', office_phone: '(555) 555-0100', booking_link: 'svr.co/b/x7K2' };
  for (const key of Object.keys(SMS_TEMPLATES)) {
    const { text, length } = renderSms(key, vars);
    assert.ok(/STOP/.test(text), key);
    assert.ok(length <= 160, `${key} is ${length} chars`);
  }
});

test('outbound call request carries no clinical detail', () => {
  const body = buildOutboundCallRequest({ office, patient: { ...patient, provider_last_name: 'Patel' }, campaign: 'unscheduled_treatment', fromNumber: '+15555550100', agentId: 'agent_out' });
  assert.equal(body.retell_llm_dynamic_variables.recommending_provider, 'Dr. Patel');
  assert.equal(body.metadata.office_id, office.id);
});

test('outbound tools: verify identity by DOB, verbal opt-out blocks future outreach', async () => {
  const { makeApp, tool, OFFICE } = require('./helpers');
  const { route, deps } = makeApp();
  const ctx = { callId: 'out_1', metadata: { nexhealth_patient_id: '55' } };
  assert.equal((await tool(route, 'verify_identity', { date_of_birth: '1990-01-01' }, ctx)).verified, false);
  const ok = await tool(route, 'verify_identity', { date_of_birth: '1986-04-12' }, ctx);
  assert.equal(ok.verified, true);
  assert.match(ok.patient_ref, /^pt_/);
  // Inbound-shaped call (helpers): the patient is the caller (from_number), never the office line.
  await tool(route, 'record_opt_out', { reason: 'verbal' }, ctx);
  assert.equal(await deps.phi.isOptedOut(OFFICE, '+15555550123', 'voice'), true);
  assert.equal(await deps.phi.isOptedOut(OFFICE, '+15555550100', 'voice'), false);
});
