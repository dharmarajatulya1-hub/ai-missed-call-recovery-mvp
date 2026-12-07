/**
 * Office settings (NOT PHI). Production source: the existing Supabase project.
 * Dental settings live in businesses.ai_config.dental, so no Supabase migration
 * is needed. Shape documented in fixtures/offices.json.
 */

const { resolveBookingMode } = require('../lib/booking-mode');

function normalizeOffice(business, phoneNumber) {
  const d = business?.ai_config?.dental || {};
  return {
    id: business.id,
    name: business.name,
    phone: phoneNumber,
    timezone: business.timezone || 'America/New_York',
    business_hours: business.business_hours,
    active: business.active !== false,
    booking_mode: resolveBookingMode(business, d), // 'live' | 'request'
    alert_email: business.email || null,
    alerts_enabled: business.call_summary_email_enabled !== false,
    dental: d
  };
}

/** Fixtures use the flat shape { id, name, phone, ..., dental }; wrap it like a businesses row. */
function fixtureToBusiness(o) {
  return { ...o, ai_config: { ...(o.ai_config || {}), dental: o.dental || o.ai_config?.dental || {} } };
}

function createMemoryOfficeStore(offices) {
  offices = offices.map(fixtureToBusiness);
  return {
    async getByNumber(e164) {
      const o = offices.find((x) => x.phone === e164);
      return o ? normalizeOffice(o, e164) : null;
    },
    async getById(id) {
      const o = offices.find((x) => x.id === id);
      return o ? normalizeOffice(o, o.phone) : null;
    },
    async listDental() { return offices.map((o) => ({ id: o.id, name: o.name })); },
    async updateSettings(id, { timezone, business_hours: hours, dental }) {
      const o = offices.find((x) => x.id === id);
      if (!o) return null;
      if (timezone) o.timezone = timezone;
      if (hours) o.business_hours = hours;
      if (dental) o.ai_config = { ...o.ai_config, dental: { ...o.ai_config.dental, ...dental } };
      return normalizeOffice(o, o.phone);
    }
  };
}

/** Reads via Supabase PostgREST with the service key. Selects office columns only. */
function createSupabaseOfficeStore({ url, serviceKey, fetchImpl = globalThis.fetch }) {
  const headers = { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` };
  const cols = 'id,name,email,timezone,business_hours,ai_config,active,appointment_handling_enabled,booking_mode,call_summary_email_enabled';
  return {
    async getByNumber(e164) {
      const q = `${url}/rest/v1/business_phone_numbers?select=phone_number,business:businesses(${cols})` +
        `&phone_number=eq.${encodeURIComponent(e164)}&active=eq.true&limit=1`;
      const res = await fetchImpl(q, { headers });
      if (!res.ok) throw new Error(`supabase ${res.status}`);
      const rows = await res.json();
      return rows[0]?.business ? normalizeOffice(rows[0].business, e164) : null;
    },
    async getById(id) {
      const res = await fetchImpl(`${url}/rest/v1/businesses?select=${cols}&id=eq.${id}&limit=1`, { headers });
      if (!res.ok) throw new Error(`supabase ${res.status}`);
      const rows = await res.json();
      return rows[0] ? normalizeOffice(rows[0], null) : null;
    },
    /** Dental offices only (ai_config.vertical = dental); the main Svaraa app's other businesses are never listed. */
    async listDental() {
      const res = await fetchImpl(`${url}/rest/v1/businesses?select=id,name&ai_config->>vertical=eq.dental&order=name`, { headers });
      if (!res.ok) throw new Error(`supabase ${res.status}`);
      return res.json();
    },
    /**
     * Merge-write the receptionist settings. Only ai_config.dental (merged key by key),
     * business_hours and timezone change; every other ai_config key and column is kept.
     */
    async updateSettings(id, { timezone, business_hours: hours, dental }) {
      const cur = await fetchImpl(`${url}/rest/v1/businesses?select=ai_config&id=eq.${id}&limit=1`, { headers });
      if (!cur.ok) throw new Error(`supabase ${cur.status}`);
      const [row] = await cur.json();
      if (!row) return null;
      const aiConfig = row.ai_config || {};
      const patch = { ai_config: { ...aiConfig, dental: { ...(aiConfig.dental || {}), ...(dental || {}) } } };
      if (timezone) patch.timezone = timezone;
      if (hours) patch.business_hours = hours;
      const res = await fetchImpl(`${url}/rest/v1/businesses?id=eq.${id}`, {
        method: 'PATCH', headers: { ...headers, 'content-type': 'application/json', Prefer: 'return=minimal' }, body: JSON.stringify(patch)
      });
      if (!res.ok) throw new Error(`supabase ${res.status}`);
      return this.getById(id);
    }
  };
}

module.exports = { createMemoryOfficeStore, createSupabaseOfficeStore, normalizeOffice };
