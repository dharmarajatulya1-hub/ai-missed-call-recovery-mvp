const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs');
const { makeApp, tool } = require('./helpers');
const { createMemoryOfficeStore } = require('../src/store/office-store');
const { nexHealthSignature } = require('../src/router');
const { NexHealthClient } = require('../src/nexhealth/client');

function sandboxOffices() {
  const offices = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'offices.json'), 'utf8'));
  offices[0].dental.nexhealth = { ...offices[0].dental.nexhealth, sandbox: true };
  return offices;
}

async function bookOnce(route) {
  const p = await tool(route, 'lookup_patient', { first_name: 'Maria', last_name: 'Lopez', date_of_birth: '1986-04-12' });
  const s = await tool(route, 'find_open_slots', { appointment_kind: 'hygiene_recall' });
  return tool(route, 'book_appointment', { appointment_kind: 'hygiene_recall', slot_id: s.slots[0].slot_id, patient_ref: p.patient_ref });
}

test('sandbox office + sandbox key: a 201 counts as booked (demo practice never sends insertion)', async () => {
  const { route, deps } = makeApp({ env: { MOCK_INSERTION_DELAY_MS: '100000', NEXHEALTH_KEY_MODE: 'sandbox' }, waitForInsertionMs: 200,
    officeStore: createMemoryOfficeStore(sandboxOffices()) });
  const r = await bookOnce(route);
  assert.equal(r.status, 'confirmed');
  assert.equal(deps.nex.appointments[0].provider_id, 83, 'provider comes from the slot group pid');
});

test('sandbox flag is ignored without a sandbox key (never claims a booking that did not reach the PMS)', async () => {
  const { route } = makeApp({ env: { MOCK_INSERTION_DELAY_MS: '100000' }, waitForInsertionMs: 200,
    officeStore: createMemoryOfficeStore(sandboxOffices()) });
  assert.equal((await bookOnce(route)).status, 'pending');
});

test('NexHealth webhook: signed delivery accepted, bad signature rejected, timed_out marks the booking failed', async () => {
  const secret = 'whsec_test';
  const { route, deps } = makeApp({ env: { MOCK_INSERTION_DELAY_MS: '100000', NEXHEALTH_WEBHOOK_SECRET: secret }, waitForInsertionMs: 50 });
  await bookOnce(route);
  const apptId = deps.nex.appointments[0].id;
  const raw = JSON.stringify({ resource_type: 'Appointment', event_name: 'appointment_insertion.timed_out', data: { appointment: { id: apptId } } });
  const ts = new Date().toISOString();
  const bad = await route({ method: 'POST', path: '/nexhealth/webhook', headers: { signature: 'nope', timestamp: ts }, rawBody: raw });
  assert.equal(bad.status, 401);
  const ok = await route({ method: 'POST', path: '/nexhealth/webhook', headers: { signature: nexHealthSignature(raw, ts, secret), timestamp: ts }, rawBody: raw });
  assert.equal(ok.status, 200);
  const b = await deps.phi.getBookingByAppointment(apptId);
  assert.equal(b.status, 'failed');
  assert.equal(b.failure_reason, 'pms_write_timed_out');
});

test('signature matches the documented recipe: hex HMAC-SHA256 of "<timestamp>.<base64 body>"', () => {
  const raw = '{"a":1}'; const ts = '2026-12-07T00:00:00Z';
  const expect = crypto.createHmac('sha256', 'k').update(`${ts}.${Buffer.from(raw).toString('base64')}`).digest('hex');
  assert.equal(nexHealthSignature(raw, ts, 'k'), expect);
});

function fakeFetch(handler) {
  const seen = [];
  const f = async (url, opts) => {
    seen.push({ url: new URL(String(url)), opts, body: opts.body ? JSON.parse(opts.body) : null });
    if (String(url).endsWith('/authenticates')) return { ok: true, status: 201, json: async () => ({ code: true, data: { token: 't' } }) };
    const [status, body] = handler(new URL(String(url)), opts);
    return { ok: status < 300, status, json: async () => body };
  };
  f.seen = seen; return f;
}

test('client: no legacy Accept header, slots get provider_id from pid, search never sends a phone', async () => {
  const f = fakeFetch((u) => u.pathname === '/available_slots'
    ? [200, { code: true, data: [{ lid: 9, pid: 77, slots: [{ time: 'x', end_time: 'y', operatory_id: 3 }] }] }]
    : [200, { code: true, data: [{ id: 1, bio: { date_of_birth: '1990-01-01' } }, { id: 2, bio: { date_of_birth: '1991-01-01' } }] }]);
  const c = new NexHealthClient({ apiKey: 'k', fetchImpl: f });
  const loc = { subdomain: 'demo', location_id: 9 };
  const g = await c.availableSlots(loc, { startDate: '2027-01-12', appointmentTypeId: 5 });
  assert.equal(g[0].slots[0].provider_id, 77);
  const pts = await c.searchPatients(loc, { name: 'A B', dateOfBirth: '1990-01-01', phone: '+15555550123' });
  assert.deepEqual(pts.map((p) => p.id), [1]);
  const search = f.seen.find((s) => s.url.pathname === '/patients');
  assert.equal(search.url.searchParams.get('phone_number'), null);
  assert.ok(f.seen.every((s) => !('Accept' in (s.opts.headers || {}))));
});

test('client: duplicate patient reuses the existing id; phone sent as 10 digits', async () => {
  const f = fakeFetch(() => [400, { code: false, error: ['A patient with that information already exists - id=123'] }]);
  const c = new NexHealthClient({ apiKey: 'k', fetchImpl: f });
  const p = await c.createPatient({ subdomain: 'demo', location_id: 9 }, { providerId: 1, firstName: 'Ana', lastName: 'Nguyen', dateOfBirth: '1992-02-02', phone: '+15555550177', gender: 'Female' });
  assert.equal(p.id, 123);
  const post = f.seen.find((s) => s.url.pathname === '/patients');
  assert.equal(post.body.patient.bio.phone_number, '5555550177');
});
