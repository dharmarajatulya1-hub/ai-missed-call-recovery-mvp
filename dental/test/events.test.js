const test = require('node:test');
const assert = require('node:assert');
const { makeApp, signed, OFFICE } = require('./helpers');

const call = (extra = {}) => ({ call_id: 'call_ev', from_number: '+15555550123', to_number: '+15555550100', direction: 'inbound', metadata: { office_id: OFFICE }, ...extra });

test('call lifecycle writes the PHI call log and PHI-free counters once', async () => {
  const { route, deps } = makeApp();
  const t0 = Date.parse('2027-01-12T15:00:00Z');
  assert.equal((await signed(route, '/retell/events', { event: 'call_started', call: call({ start_timestamp: t0 }) })).status, 204);
  await signed(route, '/retell/events', { event: 'call_ended', call: call({ start_timestamp: t0, end_timestamp: t0 + 125000, disconnection_reason: 'user_hangup', transcript: 'Agent: Thanks for calling... User: I need a cleaning next week please.', recording_url: 'https://example.invalid/rec.wav' }) });
  const analyzed = { event: 'call_analyzed', call: call({ call_analysis: { call_summary: 'Caller asked for a cleaning.', user_sentiment: 'Positive', custom_analysis_data: { intent: 'existing_booking', language: 'en' } } }) };
  await signed(route, '/retell/events', analyzed);
  await signed(route, '/retell/events', analyzed); // duplicate delivery

  const row = await deps.phi.getCall('call_ev');
  assert.equal(row.duration_seconds, 125);
  assert.equal(row.sentiment, 'positive');
  assert.equal(row.recording_s3_key, `recordings/${OFFICE}/call_ev.wav`);
  const counters = [...deps.metrics.counters.values()];
  assert.equal(counters.length, 1);
  assert.equal(counters[0].calls, 1, 'duplicate call_analyzed is not double counted');
  assert.ok(!JSON.stringify([...deps.metrics.counters.entries()]).includes('5555550123'));
});

test('very short call with no outcome is marked abandoned', async () => {
  const { route, deps } = makeApp();
  await signed(route, '/retell/events', { event: 'call_ended', call: call({ call_id: 'short', transcript: '' }) });
  assert.equal((await deps.phi.getCall('short')).outcome, 'abandoned');
});

test('booking intent with no tool-backed outcome lands in follow-up, not "no action needed"', async () => {
  const { route, deps } = makeApp();
  await signed(route, '/retell/events', { event: 'call_ended', call: call({ call_id: 'no_tool', transcript: 'Agent: I have sent your request to the team. User: thanks' }) });
  await signed(route, '/retell/events', { event: 'call_analyzed', call: call({ call_id: 'no_tool', call_analysis: { call_summary: 'New patient wants a cleaning.', custom_analysis_data: { intent: 'new_patient', language: 'en' } } }) });
  const row = await deps.phi.getCall('no_tool');
  assert.equal(row.follow_up_status, 'open');
  assert.equal(row.outcome, 'needs_review');
});

test('general question with no outcome stays out of the follow-up queue', async () => {
  const { route, deps } = makeApp();
  await signed(route, '/retell/events', { event: 'call_ended', call: call({ call_id: 'faq', transcript: 'Agent: We open at eight. User: thanks, bye' }) });
  await signed(route, '/retell/events', { event: 'call_analyzed', call: call({ call_id: 'faq', call_analysis: { call_summary: 'Asked about hours.', custom_analysis_data: { intent: 'other', language: 'en' } } }) });
  assert.notEqual((await deps.phi.getCall('faq')).follow_up_status, 'open');
});
