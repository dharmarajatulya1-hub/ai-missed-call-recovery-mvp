/**
 * Office settings (NOT PHI). Production source: the existing Supabase project.
 * Dental settings live in businesses.ai_config.dental, so no Supabase migration
 * is needed. Shape documented in fixtures/offices.json.
 */

function normalizeOffice(business, phoneNumber) {
  const d = business?.ai_config?.dental || {};
  return {
    id: business.id,
    name: business.name,
    phone: phoneNumber,
    timezone: business.timezone || 'America/New_York',
    business_hours: business.business_hours,
    active: business.active !== false,
    dental: d
  };
}

function createMemoryOfficeStore(offices) {
  return {
    async getByNumber(e164) {
      const o = offices.find((x) => x.phone === e164);
      return o ? { ...o } : null;
    },
    async getById(id) {
      const o = offices.find((x) => x.id === id);
      return o ? { ...o } : null;
    }
  };
}

/** Reads via Supabase PostgREST with the service key. Selects office columns only. */
function createSupabaseOfficeStore({ url, serviceKey, fetchImpl = globalThis.fetch }) {
  const headers = { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` };
  const cols = 'id,name,timezone,business_hours,ai_config,active';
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
    }
  };
}

module.exports = { createMemoryOfficeStore, createSupabaseOfficeStore, normalizeOffice };
