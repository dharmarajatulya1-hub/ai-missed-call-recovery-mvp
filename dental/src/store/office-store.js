/**
 * Office settings (not PHI, but kept with the PHI in AWS so the dental product has
 * no Supabase dependency). Production source: DynamoDB, in the <prefix>-items table
 * (KMS-encrypted, PITR, AWS Backup), created by deploy/aws-deploy.sh:
 *
 *   OFFICE#<id>      PROFILE   the businesses-shaped row: id, name, email, timezone, business_hours,
 *                              ai_config (dental settings under ai_config.dental), active,
 *                              appointment_handling_enabled, booking_mode, call_summary_email_enabled
 *                              gsi1: DENTAL_OFFICES / <name>   (list of offices)
 *   PHONE#<e164>     OFFICE    { office_id, active }          (called number -> office)
 *
 * scripts/dental-office.js migrates offices from Supabase once and adds new ones.
 * The Supabase store below is kept only for that migration and for local comparisons.
 * Shape documented in fixtures/offices.json.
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
    test_office: business?.ai_config?.test_office === true, // Svaraa's own test office (sandbox features only)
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

const OFFICE_FIELDS = ['id', 'name', 'email', 'timezone', 'business_hours', 'ai_config', 'active', 'appointment_handling_enabled',
  'booking_mode', 'call_summary_email_enabled'];
const officeKey = (id) => ({ pk: `OFFICE#${id}`, sk: 'PROFILE' });
const phoneKey = (e164) => ({ pk: `PHONE#${e164}`, sk: 'OFFICE' });

/** Item for a businesses-shaped row (used by the store and by scripts/dental-office.js). */
function officeItem(business) {
  const row = Object.fromEntries(OFFICE_FIELDS.filter((k) => business[k] !== undefined).map((k) => [k, business[k]]));
  return { ...officeKey(business.id), ...row, gsi1pk: 'DENTAL_OFFICES', gsi1sk: `${business.name || ''}#${business.id}`, updated_at: new Date().toISOString() };
}
const phoneItem = (e164, officeId, active = true) => ({ ...phoneKey(e164), office_id: officeId, active });

/** DynamoDB office store over the kv interface (store/kv.js). */
function createDynamoOfficeStore({ kv, prefix = 'svaraa-dental' }) {
  const ITEMS = `${prefix}-items`;
  return {
    async getByNumber(e164) {
      const ph = await kv.get(ITEMS, phoneKey(e164));
      if (!ph || ph.active === false) return null;
      const o = await kv.get(ITEMS, officeKey(ph.office_id));
      return o ? normalizeOffice(o, e164) : null;
    },
    async getById(id) {
      const o = await kv.get(ITEMS, officeKey(id));
      return o ? normalizeOffice(o, null) : null;
    },
    async listDental() {
      const out = []; let startKey;
      do {
        const page = await kv.query(ITEMS, { index: 'gsi1', pk: ['gsi1pk', 'DENTAL_OFFICES'], startKey });
        out.push(...page.items.map((o) => ({ id: o.id, name: o.name }))); startKey = page.lastKey;
      } while (startKey);
      return out;
    },
    /** Same merge rules as the Supabase store: only ai_config.dental (key by key), hours and timezone change. */
    async updateSettings(id, { timezone, business_hours: hours, dental }) {
      const cur = await kv.get(ITEMS, officeKey(id));
      if (!cur) return null;
      const aiConfig = cur.ai_config || {};
      const set = { ai_config: { ...aiConfig, dental: { ...(aiConfig.dental || {}), ...(dental || {}) } }, updated_at: new Date().toISOString() };
      if (timezone) set.timezone = timezone;
      if (hours) set.business_hours = hours;
      const next = await kv.update(ITEMS, officeKey(id), { set });
      return next ? normalizeOffice(next, null) : null;
    },
    /** Onboarding / migration: write an office and its phone numbers. */
    async putOffice(business, phones = []) {
      await kv.put(ITEMS, officeItem(business));
      for (const p of phones) await kv.put(ITEMS, phoneItem(p, business.id));
    }
  };
}

module.exports = { createMemoryOfficeStore, createSupabaseOfficeStore, createDynamoOfficeStore, normalizeOffice, officeItem, phoneItem, fixtureToBusiness };
