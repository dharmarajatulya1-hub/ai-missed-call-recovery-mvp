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
 * Checked against docs.nexhealth.com (Quickstart, Patients quickstart, Scheduling
 * configuration guide, Webhooks; pages updated Oct-Nov 2026):
 *   - Only `Nex-Api-Version` is sent. The old `Accept: application/vnd.Nexhealth+json`
 *     header can make a call run as retired v2.
 *   - Tokens last 1 hour (sandbox and production).
 *   - /available_slots puts the provider on the group (`pid`), not on each slot;
 *     availableSlots() copies it onto every slot as provider_id.
 *   - `phone_number` WIDENS a patient search (OR), so searches use name + DOB only.
 *   - Phones go to NexHealth as 10 digits ("5165550100").
 *   - A duplicate POST /patients returns 400 "...already exists - id=123"; we reuse that id.
 */

const DEFAULT_BASE = 'https://nexhealth.info';

class NexHealthClient {
  constructor({ apiKey, baseUrl = DEFAULT_BASE, apiVersion = 'v3.0.0', fetchImpl = globalThis.fetch, timeoutMs = 6000 } = {}) {
    if (!apiKey) throw new Error('NEXHEALTH_API_KEY missing');
    this.apiKey = apiKey;
    this.baseUrl = baseUrl;
    this.apiVersion = apiVersion;
    this.fetch = fetchImpl;
    // Per request. A caller is waiting in silence while this runs, so give up early (code 'timeout').
    this.timeoutMs = timeoutMs;
    this.token = null;
    this.tokenExpiresAt = 0;
  }

  async _token() {
    if (this.token && Date.now() < this.tokenExpiresAt) return this.token;
    const res = await this.fetch(`${this.baseUrl}/authenticates`, {
      method: 'POST',
      headers: { 'Nex-Api-Version': this.apiVersion, Authorization: this.apiKey }
    });
    const body = await res.json();
    if (!res.ok || !body?.data?.token) throw new NexHealthError('auth_failed', res.status);
    this.token = body.data.token;
    this.tokenExpiresAt = Date.now() + 50 * 60 * 1000; // tokens last 60 min; refresh at 50
    return this.token;
  }

  async _req(method, path, query = {}, body) {
    const url = new URL(this.baseUrl + path);
    for (const [k, v] of Object.entries(query)) {
      if (v === undefined || v === null) continue;
      if (Array.isArray(v)) v.forEach((x) => url.searchParams.append(`${k}[]`, String(x)));
      else url.searchParams.set(k, String(v));
    }
    const token = await this._token();
    let res;
    try {
      res = await this.fetch(url, {
        method,
        headers: {
          'Content-Type': 'application/json',
          'Nex-Api-Version': this.apiVersion,
          Authorization: `Bearer ${token}`
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(this.timeoutMs)
      });
    } catch (e) {
      if (e.name === 'TimeoutError' || e.name === 'AbortError') throw new NexHealthError('timeout', 0);
      throw e;
    }
    const json = await res.json().catch(() => ({}));
    if (!res.ok || json.code === false) {
      const msg = Array.isArray(json?.error) ? json.error[0] : json?.error;
      throw new NexHealthError(classify(msg, res.status), res.status, msg);
    }
    return json;
  }

  /** Raw call for setup scripts (scripts/nexhealth-sandbox.js). Returns the full JSON body. */
  request(method, path, query, body) { return this._req(method, path, query, body); }

  // Name + DOB only: a phone number widens the search to everyone on that phone.
  searchPatients(loc, { name, dateOfBirth }) {
    return this._req('GET', '/patients', {
      subdomain: loc.subdomain, location_id: loc.location_id,
      name, date_of_birth: dateOfBirth, inactive: false, non_patient: false, per_page: 5
    }).then((r) => {
      const list = Array.isArray(r.data) ? r.data : r.data?.patients || [];
      // Belt and braces: keep exact DOB matches only.
      return dateOfBirth ? list.filter((p) => !p.bio?.date_of_birth || p.bio.date_of_birth === dateOfBirth) : list;
    });
  }

  /** Visit types and chairs, for showing names on the schedule. Small lists; cached by the caller. */
  appointmentTypes(loc) {
    return this._req('GET', '/appointment_types', { subdomain: loc.subdomain, location_id: loc.location_id, per_page: 300 })
      .then((r) => (Array.isArray(r.data) ? r.data : r.data?.appointment_types || []));
  }

  operatories(loc) {
    return this._req('GET', '/operatories', { subdomain: loc.subdomain, location_id: loc.location_id, per_page: 300 })
      .then((r) => (Array.isArray(r.data) ? r.data : r.data?.operatories || []));
  }

  getPatient(loc, id) {
    return this._req('GET', `/patients/${encodeURIComponent(id)}`, { subdomain: loc.subdomain, location_id: loc.location_id })
      .then((r) => r.data?.user || r.data);
  }

  async createPatient(loc, { providerId, firstName, lastName, email, dateOfBirth, phone, gender }) {
    try {
      const r = await this._req('POST', '/patients', { subdomain: loc.subdomain, location_id: loc.location_id }, {
        provider: { provider_id: providerId },
        patient: {
          // Some PMSs truncate: first names 15 chars, last names 20.
          first_name: String(firstName || '').slice(0, 15), last_name: String(lastName || '').slice(0, 20), email,
          // Dentrix and Eaglesoft need a real gender; NexHealth stores Female when it's missing.
          bio: { date_of_birth: dateOfBirth, phone_number: tenDigits(phone), ...(gender ? { gender } : {}) }
        }
      });
      return r.data?.user || r.data;
    } catch (e) {
      const m = /already exists - id=(\d+)/.exec(e.detail || '');
      if (m) return { id: Number(m[1]), first_name: firstName, last_name: lastName, existing: true };
      throw e;
    }
  }

  /** Groups as NexHealth returns them, with each slot carrying provider_id (from the group's pid). */
  availableSlots(loc, { startDate, days = 7, providerIds, appointmentTypeId }) {
    return this._req('GET', '/available_slots', {
      subdomain: loc.subdomain, start_date: startDate, days,
      lids: [loc.location_id], pids: providerIds, appointment_type_id: appointmentTypeId
    }).then((r) => (r.data || []).map((g) => ({
      ...g, slots: (g.slots || []).map((s) => ({ ...s, provider_id: s.provider_id ?? g.pid, location_id: g.lid }))
    })));
  }

  createAppointment(loc, appt) {
    return this._req('POST', '/appointments', { subdomain: loc.subdomain, location_id: loc.location_id, notify_patient: false }, { appt })
      .then((r) => r.data?.appt || r.data);
  }

  /**
   * PATCH /appointments/{id}?subdomain  { appt: {...} }  (docs: "Edit appointment").
   * Cancel: { cancelled: true } (allowed before the appointment has a foreign_id).
   * Move: { start_time, end_time[, operatory_id] }, both times together; written back only to
   * Denticon, Dentrix, Dentrix Enterprise, Eaglesoft and Open Dental (others: 400). The provider
   * can't be changed. 2xx = accepted; the PMS result arrives as appointment_updated[.failed|.timed_out|.incomplete].
   */
  updateAppointment(loc, id, appt) {
    return this._req('PATCH', `/appointments/${encodeURIComponent(id)}`, { subdomain: loc.subdomain }, { appt })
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

function tenDigits(phone) {
  if (!phone) return undefined;
  const d = String(phone).replace(/\D/g, '');
  return d.length === 11 && d.startsWith('1') ? d.slice(1) : d;
}

// Stable codes for the tool layer; the raw message stays on .detail (never logged: it can echo patient data).
function classify(msg, status) {
  const m = String(msg || '').toLowerCase();
  if (/not available|already booked|overlap|taken|conflict/.test(m)) return 'slot_unavailable';
  if (/already exists/.test(m)) return 'patient_exists';
  if (status === 401) return 'auth_failed';
  if (status === 403) return 'forbidden';
  return 'request_failed';
}

class NexHealthError extends Error {
  constructor(code, status, detail) { super(`NexHealth ${status}: ${code}`); this.code = code; this.status = status; this.detail = detail; }
}

module.exports = { NexHealthClient, NexHealthError, tenDigits };
