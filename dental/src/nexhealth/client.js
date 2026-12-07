/**
 * Minimal NexHealth Synchronizer API client (zero dependencies, Node 18+ fetch).
 *
 * Based on docs.nexhealth.com scheduling + patients quickstarts (Nex-Api-Version v3.0.0):
 *   POST /authenticates                      (API key in Authorization) -> data.token
 *   GET  /patients?subdomain&location_id&name&date_of_birth&phone_number
 *   POST /patients?subdomain&location_id     { provider:{provider_id}, patient:{...,bio:{...}}, return_existing_if_match }
 *   GET  /available_slots?subdomain&start_date&days&lids[]&pids[]&appointment_type_id
 *   POST /appointments?subdomain&location_id&notify_patient=false  { appt:{...} }
 *   GET  /appointments?subdomain&location_id&start&end&patient_ids[]
 *   GET  /appointments?subdomain&location_id&start&end&include[]=patient     (insurance verification: the schedule)
 *   GET  /insurance_coverages?subdomain&patient_id&active=true                (insurance verification: member ID, payer)
 *
 * IMPORTANT: a 201 from POST /appointments means NexHealth ACCEPTED the write.
 * The write reaches Dentrix / Eaglesoft / Open Dental asynchronously; NexHealth
 * then sends the `appointment_insertion.complete` (or failure) webhook. Only tell
 * a caller "you're booked" after that event (see tools/booking.js).
 *
 * Field names marked VERIFY were not fully visible in public docs; confirm in the
 * free NexHealth sandbox before production.
 */

const DEFAULT_BASE = 'https://nexhealth.info';

class NexHealthClient {
  constructor({ apiKey, baseUrl = DEFAULT_BASE, apiVersion = 'v3.0.0', fetchImpl = globalThis.fetch } = {}) {
    if (!apiKey) throw new Error('NEXHEALTH_API_KEY missing');
    this.apiKey = apiKey;
    this.baseUrl = baseUrl;
    this.apiVersion = apiVersion;
    this.fetch = fetchImpl;
    this.token = null;
    this.tokenExpiresAt = 0;
  }

  async _token() {
    if (this.token && Date.now() < this.tokenExpiresAt) return this.token;
    const res = await this.fetch(`${this.baseUrl}/authenticates`, {
      method: 'POST',
      headers: { Accept: 'application/vnd.Nexhealth+json', 'Nex-Api-Version': this.apiVersion, Authorization: this.apiKey }
    });
    const body = await res.json();
    if (!res.ok || !body?.data?.token) throw new NexHealthError('auth_failed', res.status);
    this.token = body.data.token;
    this.tokenExpiresAt = Date.now() + 50 * 60 * 1000; // refresh conservatively (VERIFY lifetime)
    return this.token;
  }

  async _req(method, path, query = {}, body) {
    const url = new URL(this.baseUrl + path);
    for (const [k, v] of Object.entries(query)) {
      if (v === undefined || v === null) continue;
      if (Array.isArray(v)) v.forEach((x) => url.searchParams.append(`${k}[]`, String(x)));
      else url.searchParams.set(k, String(v));
    }
    const res = await this.fetch(url, {
      method,
      headers: {
        Accept: 'application/vnd.Nexhealth+json',
        'Content-Type': 'application/json',
        'Nex-Api-Version': this.apiVersion,
        Authorization: `Bearer ${await this._token()}`
      },
      body: body ? JSON.stringify(body) : undefined
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || json.code === false) throw new NexHealthError(json?.error?.[0] || 'request_failed', res.status);
    return json;
  }

  searchPatients(loc, { name, dateOfBirth, phone }) {
    return this._req('GET', '/patients', {
      subdomain: loc.subdomain, location_id: loc.location_id,
      name, date_of_birth: dateOfBirth, phone_number: phone, per_page: 5
    }).then((r) => r.data?.patients || r.data || []);
  }

  getPatient(loc, id) {
    return this._req('GET', `/patients/${encodeURIComponent(id)}`, { subdomain: loc.subdomain, location_id: loc.location_id })
      .then((r) => r.data?.user || r.data);
  }

  createPatient(loc, { providerId, firstName, lastName, email, dateOfBirth, phone, gender }) {
    return this._req('POST', '/patients', { subdomain: loc.subdomain, location_id: loc.location_id }, {
      provider: { provider_id: providerId },                       // VERIFY
      patient: {
        first_name: firstName, last_name: lastName, email,
        bio: { date_of_birth: dateOfBirth, phone_number: phone, gender } // VERIFY; Dentrix/Eaglesoft need real gender
      },
      return_existing_if_match: true
    }).then((r) => r.data?.user || r.data);
  }

  availableSlots(loc, { startDate, days = 7, providerIds, appointmentTypeId }) {
    return this._req('GET', '/available_slots', {
      subdomain: loc.subdomain, start_date: startDate, days,
      lids: [loc.location_id], pids: providerIds, appointment_type_id: appointmentTypeId
    }).then((r) => r.data || []);
  }

  createAppointment(loc, appt) {
    return this._req('POST', '/appointments', { subdomain: loc.subdomain, location_id: loc.location_id, notify_patient: false }, { appt })
      .then((r) => r.data?.appt || r.data);
  }

  listAppointments(loc, { patientId, start, end }) {
    return this._req('GET', '/appointments', {
      subdomain: loc.subdomain, location_id: loc.location_id, start, end, patient_ids: [patientId]
    }).then((r) => r.data?.appointments || r.data || []);
  }

  /** Every appointment in [start, end) with the patient embedded (VERIFY include[]=patient and paging in the sandbox). */
  async listAppointmentsBetween(loc, { start, end }) {
    const out = [];
    for (let page = 1; page <= 20; page++) {
      const r = await this._req('GET', '/appointments', {
        subdomain: loc.subdomain, location_id: loc.location_id, start, end, include: ['patient'], per_page: 300, page
      });
      const rows = r.data?.appointments || r.data || [];
      out.push(...rows);
      if (rows.length < 300) break;
    }
    return out;
  }

  /** Active insurance coverages for one patient, primary first (VERIFY field names: the docs don't show the schema). */
  listInsuranceCoverages(loc, { patientId }) {
    return this._req('GET', '/insurance_coverages', {
      subdomain: loc.subdomain, location_id: loc.location_id, patient_id: patientId, active: true, per_page: 10
    }).then((r) => r.data?.insurance_coverages || r.data || []);
  }
}

class NexHealthError extends Error {
  constructor(code, status) { super(`NexHealth ${status}: ${code}`); this.code = code; this.status = status; }
}

module.exports = { NexHealthClient, NexHealthError };
