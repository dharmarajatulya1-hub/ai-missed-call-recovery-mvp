/**
 * In-memory NexHealth stand-in with the same interface as NexHealthClient.
 * Simulates the async PMS write: createAppointment returns immediately, and the
 * "appointment_insertion.complete" webhook fires after `insertionDelayMs`
 * (or a failure if `failInsertion` is set) via the onWebhook callback.
 */

class MockNexHealth {
  constructor({ seed = {}, insertionDelayMs = 50, failInsertion = false, onWebhook = () => {} } = {}) {
    this.patients = (seed.patients || []).map((p) => ({ ...p }));
    this.providers = seed.providers || [{ id: 83, name: 'Dr. Patel' }];
    this.slots = seed.slots || [];
    this.slotTemplate = seed.slot_template || null; // { timezone, weekdays:['mon',...], times:['09:00'], minutes:60, provider_id, operatory_id }
    this.appointments = (seed.appointments || []).map((a) => ({ ...a }));
    this.coverages = (seed.insurance_coverages || []).map((c) => ({ ...c }));
    // Existing schedule for verification (kept apart from booking writes, which tests count).
    this.schedule = [];
    // Demo schedule relative to today: { day_offset, time: 'HH:MM' } in seed.timezone (verification demos).
    if (seed.relative_appointments) {
      const { zonedTimeToUtc, localDate } = require('../lib/time');
      const tz = seed.timezone || 'America/Los_Angeles';
      const base = new Date(seed.now || Date.now());
      for (const r of seed.relative_appointments) {
        const day = localDate(new Date(base.getTime() + r.day_offset * 86400000), tz);
        const { day_offset: _d, time, ...rest } = r;
        this.schedule.push({ ...rest, start_time: zonedTimeToUtc(day, time, tz).toISOString(), cancelled: false });
      }
    }
    this.insertionDelayMs = insertionDelayMs;
    this.failInsertion = failInsertion;
    this.onWebhook = onWebhook;
    this.nextId = 1000;
    this.calls = [];
  }

  async searchPatients(loc, { name, dateOfBirth, phone }) {
    this.calls.push(['searchPatients', loc.location_id]);
    const n = (name || '').toLowerCase().trim();
    return this.patients.filter((p) =>
      (!n || `${p.first_name} ${p.last_name}`.toLowerCase() === n) &&
      (!dateOfBirth || p.bio.date_of_birth === dateOfBirth) &&
      (!phone || p.bio.phone_number === phone));
  }

  async appointmentTypes() { return this.appointmentTypeList || []; }
  async operatories() { return this.operatoryList || []; }

  async getPatient(loc, id) {
    return this.patients.find((p) => String(p.id) === String(id)) || null;
  }

  async createPatient(loc, { firstName, lastName, email, dateOfBirth, phone, gender }) {
    this.calls.push(['createPatient', loc.location_id]);
    const existing = this.patients.find((p) => p.first_name === firstName && p.last_name === lastName && p.bio.date_of_birth === dateOfBirth);
    if (existing) return existing;
    const p = { id: this.nextId++, first_name: firstName, last_name: lastName, email, foreign_id: null, bio: { date_of_birth: dateOfBirth, phone_number: phone, gender } };
    this.patients.push(p);
    return p;
  }

  async availableSlots(loc, { startDate, days = 7, appointmentTypeId }) {
    this.calls.push(['availableSlots', appointmentTypeId]);
    const start = new Date(`${startDate}T00:00:00Z`).getTime();
    const end = start + days * 86400000;
    const taken = new Set(this.appointments.filter((a) => !a.cancelled).map((a) => a.start_time));
    const pool = this.slotTemplate ? this._generate(startDate, days) : this.slots;
    const slots = pool.filter((s) => {
      const t = new Date(s.time).getTime();
      return t >= start && t < end && !taken.has(s.time) && (!s.appointment_type_ids || s.appointment_type_ids.includes(appointmentTypeId));
    });
    // Real shape: provider on the group (pid), not on each slot.
    const pid = this.slotTemplate?.provider_id ?? 83;
    return [{ lid: loc.location_id, pid, slots: slots.map(({ provider_id, ...rest }) => rest), next_available_date: null }];
  }

  _generate(startDate, days) {
    const { zonedTimeToUtc, zonedParts } = require('../lib/time');
    const t = this.slotTemplate; const out = [];
    for (let i = 0; i < days; i++) {
      const day = new Date(Date.parse(`${startDate}T12:00:00Z`) + i * 86400000).toISOString().slice(0, 10);
      const dow = zonedParts(new Date(`${day}T12:00:00Z`), 'UTC').dow;
      if (!t.weekdays.includes(dow)) continue;
      for (const hhmm of t.times) {
        const start = zonedTimeToUtc(day, hhmm, t.timezone);
        out.push({ time: start.toISOString(), end_time: new Date(start.getTime() + t.minutes * 60000).toISOString(),
          provider_id: t.provider_id, operatory_id: t.operatory_id });
      }
    }
    return out;
  }

  async createAppointment(loc, appt) {
    this.calls.push(['createAppointment', appt.appointment_type_id]);
    if (this.appointments.some((a) => !a.cancelled && a.start_time === appt.start_time && a.provider_id === appt.provider_id)) {
      const e = new Error('slot taken'); e.code = 'slot_unavailable'; e.status = 400; throw e;
    }
    const a = { id: this.nextId++, ...appt, foreign_id: null, cancelled: false, confirmed: false };
    this.appointments.push(a);
    setTimeout(() => {
      if (this.failInsertion) {
        this.onWebhook({ resource_type: 'Appointment', event_name: 'appointment_insertion.failed', data: { appointment: { id: a.id, foreign_id: null } } });
      } else {
        a.foreign_id = `PMS-${a.id}`;
        this.onWebhook({ resource_type: 'Appointment', event_name: 'appointment_insertion.complete', data: { appointment: { id: a.id, foreign_id: a.foreign_id } } });
      }
    }, this.insertionDelayMs).unref?.();
    return a;
  }

  async updateAppointment(loc, id, appt) {
    this.calls.push(['updateAppointment', id]);
    const a = this.appointments.find((x) => String(x.id) === String(id));
    if (!a || a.cancelled) { const e = new Error('not found'); e.code = 'request_failed'; e.status = 400; throw e; }
    if (this.failUpdate) { const e = new Error('EMR does not support appointment update'); e.code = 'request_failed'; e.status = 400; throw e; }
    if (appt.start_time && this.appointments.some((x) => x !== a && !x.cancelled && x.start_time === appt.start_time && x.provider_id === a.provider_id)) {
      const e = new Error('slot taken'); e.code = 'slot_unavailable'; e.status = 400; throw e;
    }
    Object.assign(a, appt);
    setTimeout(() => this.onWebhook({ resource_type: 'Appointment', event_name: 'appointment_updated', data: { appointment: { id: a.id } } }), this.insertionDelayMs).unref?.();
    return a;
  }

  async listAppointments(loc, { patientId, start, end }) {
    const s = new Date(start).getTime(); const e = new Date(end).getTime();
    return this.appointments.filter((a) => a.patient_id === patientId && !a.cancelled &&
      new Date(a.start_time).getTime() >= s && new Date(a.start_time).getTime() < e);
  }

  async listAppointmentsBetween(loc, { start, end }) {
    this.calls.push(['listAppointmentsBetween', loc.location_id]);
    const s = new Date(start).getTime(); const e = new Date(end).getTime();
    return [...this.schedule, ...this.appointments]
      .filter((a) => (a.location_id == null || a.location_id === loc.location_id) &&
        new Date(a.start_time).getTime() >= s && new Date(a.start_time).getTime() < e)
      .map((a) => ({ ...a, patient: this.patients.find((p) => p.id === a.patient_id) || null }));
  }

  async listInsuranceCoverages(loc, { patientId }) {
    this.calls.push(['listInsuranceCoverages', patientId]);
    return this.coverages.filter((c) => String(c.patient_id) === String(patientId) && c.active !== false);
  }
}

module.exports = { MockNexHealth };
