/**
 * GET /api/schedule: the office's appointments from the practice system (NexHealth), with the names a
 * front desk expects to see: patient, visit type, chair (operatory), provider, status, and who booked it.
 *
 * NexHealth's /appointments has ids only. Visit types and chairs are small lists, cached here for 10 minutes.
 * Patient names come from GET /patients/:id, which is billed per call in production (~$0.10), so every name
 * is cached in our PHI store and looked up once; at most MAX_LOOKUPS new names per request.
 */
const log = require('../lib/log');

const MAX_LOOKUPS = 40;
const META_TTL_MS = 10 * 60 * 1000;
const metaCache = new Map(); // `${subdomain}:${location_id}` -> { at, types, ops }

async function scheduleMeta(nex, loc, now = Date.now()) {
  const key = `${loc.subdomain}:${loc.location_id}`;
  const hit = metaCache.get(key);
  if (hit && now - hit.at < META_TTL_MS) return hit;
  const [types, ops] = await Promise.all([
    nex.appointmentTypes ? nex.appointmentTypes(loc).catch(() => []) : [],
    nex.operatories ? nex.operatories(loc).catch(() => []) : []
  ]);
  const meta = {
    at: now,
    types: Object.fromEntries(types.map((t) => [String(t.id), t.name])),
    ops: Object.fromEntries(ops.map((o) => [String(o.id), o.name]))
  };
  metaCache.set(key, meta);
  return meta;
}

const fullName = (p) => (p ? [p.first_name, p.last_name].filter(Boolean).join(' ') || p.name || null : null);

/** Names for these NexHealth patient ids: cache first, then up to MAX_LOOKUPS lookups (5 at a time). */
async function patientNames({ nex, phi, loc, officeId, ids }) {
  const known = phi.getPatientNames ? await phi.getPatientNames(officeId, ids).catch(() => ({})) : {};
  const missing = ids.filter((id) => !known[id]).slice(0, MAX_LOOKUPS);
  for (let i = 0; i < missing.length; i += 5) {
    await Promise.all(missing.slice(i, i + 5).map(async (id) => {
      try {
        const p = await nex.getPatient(loc, id);
        const name = fullName(p);
        if (!name) return;
        const rec = { name, is_new: !!(p.new_patient ?? p.is_new_clients_patient) };
        known[id] = rec;
        if (phi.putPatientName) await phi.putPatientName(officeId, id, rec);
      } catch (e) { log.warn('patient name lookup failed', { error_code: e.code || e.name, status: e.status || null }); }
    }));
  }
  return { known, pending: ids.filter((id) => !known[id]).length };
}

// A visit whose end time has passed (and was not cancelled or missed) reads as Completed.
function statusOf(a, now = Date.now()) {
  if (a.cancelled) return 'cancelled';
  if (a.patient_missed) return 'no_show';
  if (a.checked_out || a.checked_out_at) return 'completed';
  if (a.end_time && Date.parse(a.end_time) < now) return 'completed';
  if (a.checkin_at || a.checked_in) return 'checked_in';
  if (a.confirmed || a.patient_confirmed) return 'confirmed';
  return 'scheduled';
}

async function buildSchedule({ rows, nex, phi, loc, office, now = Date.now() }) {
  const meta = await scheduleMeta(nex, loc);
  const providers = Object.fromEntries((loc.providers || []).map((p) => [String(p.id), p.name]));
  const live = rows.filter((a) => !a.deleted && a.start_time);
  const ids = [...new Set(live.filter((a) => !fullName(a.patient) && a.patient_id != null).map((a) => String(a.patient_id)))];
  const { known, pending } = await patientNames({ nex, phi, loc, officeId: office.id, ids });
  const appointments = [];
  for (const a of live) {
    const mins = Number(a.minutes || a.duration || a.appointment_type?.minutes) || 60;
    const booking = phi.getBookingByAppointment ? await phi.getBookingByAppointment(a.id).catch(() => null) : null;
    const call = booking?.retell_call_id && phi.getCall ? await phi.getCall(booking.retell_call_id).catch(() => null) : null;
    const pid = a.patient_id != null ? String(a.patient_id) : null;
    const cached = pid ? known[pid] : null;
    const opId = a.operatory_id != null ? String(a.operatory_id) : null;
    const status = statusOf(a, now);
    appointments.push({
      id: String(a.id), start_time: a.start_time,
      end_time: a.end_time || new Date(Date.parse(a.start_time) + mins * 60000).toISOString(),
      patient_id: pid,
      patient_name: fullName(a.patient) || cached?.name || null,
      is_new_patient: !!(a.patient?.new_patient ?? a.patient?.is_new ?? cached?.is_new ?? a.is_new_clients_patient ?? (booking && booking.nexhealth_patient_id && call?.intent === 'new_patient')),
      kind: a.appointment_type?.name || a.appointment_type_name || meta.types[String(a.appointment_type_id)] || null,
      provider_id: a.provider_id != null ? String(a.provider_id) : null,
      provider_name: a.provider_name || providers[String(a.provider_id)] || null,
      operatory_id: opId, operatory_name: a.operatory_name || meta.ops[opId] || null,
      location_name: office.name || null,
      status, cancelled: status === 'cancelled',
      confirmed: !!(a.confirmed || a.patient_confirmed), checked_in: !!a.checkin_at || !!a.checked_in, no_show: !!a.patient_missed,
      booked_by: booking ? 'ai' : 'office',
      booked_by_ai: !!booking, booking_status: booking?.status || null, call_id: call?.id || null,
      note: a.note ? String(a.note).slice(0, 200) : null,
      created_at: a.created_at || null, confirmed_at: a.confirmed_at || null, cancelled_at: a.cancelled_at || null
    });
  }
  appointments.sort((x, y) => x.start_time.localeCompare(y.start_time));
  return { appointments, names_pending: pending };
}

module.exports = { buildSchedule, statusOf, scheduleMeta, MAX_LOOKUPS, _metaCache: metaCache };
