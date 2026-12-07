/**
 * Verification sheets (PHI) in the existing <prefix>-items DynamoDB table (KMS key, PITR, backups).
 * Works over the same kv interface as the PHI store, so tests use the in-memory table.
 *
 *   pk VERIF#<office id>   sk <visit date>#<appointment id>     the sheet for one visit
 *   gsi1pk VERIFPT#<office id>#<patient id>   gsi1sk <checked_at> latest sheet per patient (re-use within 30 days)
 *
 * Interface:
 *   put(sheet)                                 create or replace (keeps an existing staff review)
 *   get(officeId, sheetId)                     sheetId = '<visit date>#<appointment id>'
 *   list(officeId, { from, to })               visits from..to (YYYY-MM-DD, inclusive), by visit date
 *   latestForPatient(officeId, patientId)      newest sheet for that patient, or null
 *   review(officeId, sheetId, { status, note, by, fields })   staff sign-off; fields = staff-entered values
 */

const strip = (o) => { if (!o) return null; const out = { ...o }; delete out.pk; delete out.sk; delete out.gsi1pk; delete out.gsi1sk; return out; };
const REVIEW_STATUS = ['verified', 'needs_attention', 'called_payer'];
const NOTE_MAX = 1000;

function createVerificationStore({ kv, prefix = 'svaraa-dental' }) {
  const ITEMS = `${prefix}-items`;
  const pk = (officeId) => `VERIF#${officeId}`;
  return {
    async put(sheet) {
      const existing = await kv.get(ITEMS, { pk: pk(sheet.office_id), sk: sheet.id });
      const item = {
        ...sheet,
        review: existing?.review || null,
        staff_fields: existing?.staff_fields || {},
        pk: pk(sheet.office_id), sk: sheet.id,
        ...(sheet.patient?.nexhealth_id ? { gsi1pk: `VERIFPT#${sheet.office_id}#${sheet.patient.nexhealth_id}`, gsi1sk: sheet.checked_at } : {})
      };
      await kv.put(ITEMS, item);
      return strip(item);
    },
    async get(officeId, sheetId) {
      return strip(await kv.get(ITEMS, { pk: pk(officeId), sk: sheetId }));
    },
    async list(officeId, { from, to }) {
      const out = []; let startKey;
      do {
        const page = await kv.query(ITEMS, { pk: ['pk', pk(officeId)], sk: ['sk', '>=', from], startKey });
        out.push(...page.items); startKey = page.lastKey;
      } while (startKey);
      return out.filter((i) => i.sk.slice(0, 10) <= to).map(strip).sort((a, b) => (a.visit_start || '').localeCompare(b.visit_start || ''));
    },
    async latestForPatient(officeId, patientId) {
      const page = await kv.query(ITEMS, { index: 'gsi1', pk: ['gsi1pk', `VERIFPT#${officeId}#${patientId}`], desc: true, limit: 1 });
      return strip(page.items[0] || null);
    },
    async review(officeId, sheetId, { status, note, by, fields }) {
      if (!REVIEW_STATUS.includes(status)) throw Object.assign(new Error('bad_status'), { code: 'bad_status' });
      const cur = await kv.get(ITEMS, { pk: pk(officeId), sk: sheetId });
      if (!cur) return null;
      const at = new Date().toISOString();
      const staffFields = { ...(cur.staff_fields || {}) };
      for (const [k, val] of Object.entries(fields || {})) staffFields[k] = { value: val, source: 'staff', by, at };
      const history = [...(cur.review_history || []), { status, note: note ? String(note).slice(0, NOTE_MAX) : null, by, at }].slice(-50);
      const updated = await kv.update(ITEMS, { pk: pk(officeId), sk: sheetId }, {
        set: { review: { status, note: note ? String(note).slice(0, NOTE_MAX) : null, by, at }, review_history: history, staff_fields: staffFields }
      });
      return strip(updated);
    }
  };
}

module.exports = { createVerificationStore, REVIEW_STATUS, NOTE_MAX };
