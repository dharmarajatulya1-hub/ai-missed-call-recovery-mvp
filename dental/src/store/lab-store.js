/**
 * Lab cases (dashboard "Lab" tab), in the existing <prefix>-items table (KMS-encrypted, backed up; no new table).
 *
 *   LABCASE#<office id>   <case id>          one case: patient, lab, what was ordered, due date, status, current share link
 *   LABFILE#<case id>     <file id>          one attached file (the bytes are in S3, see lab-files.js); removed_at hides it
 *   LABMSG#<case id>      <time>#<id>        one message; from: 'office' | 'lab'. Never edited or deleted
 *   LABSHARE              <sha256 of token>  a link given to the outside lab. The link itself is never stored
 *   LABEXPIRE             <storage key>      a removed file whose stored copy still has to be marked for deletion
 *
 * PHI: case, file name and message rows hold patient details. LABSHARE rows do not.
 */
const crypto = require('node:crypto');

function createLabStore({ kv, prefix = 'svaraa-dental' }) {
  const ITEMS = `${prefix}-items`;
  const strip = (row) => { if (!row) return null; const { pk: _pk, sk: _sk, ...rest } = row; return rest; };
  async function all(pk, filter) {
    const out = []; let startKey;
    do {
      const page = await kv.query(ITEMS, { pk: ['pk', pk], filter, startKey, consistent: true });
      out.push(...page.items.map(strip)); startKey = page.lastKey;
    } while (startKey);
    return out;
  }
  const caseKey = (officeId, id) => ({ pk: `LABCASE#${officeId}`, sk: id });

  return {
    async createCase(officeId, fields, { by, at }) {
      const row = { id: crypto.randomUUID(), office_id: officeId, ...fields, created_at: at, created_by: by, updated_at: at };
      await kv.put(ITEMS, { ...caseKey(officeId, row.id), ...row });
      return row;
    },
    listCases: (officeId) => all(`LABCASE#${officeId}`),
    getCase: async (officeId, id) => strip(await kv.get(ITEMS, caseKey(officeId, id), { consistent: true })),
    /** Only for a case that was just read: an update would otherwise create the row. */
    patchCase: async (officeId, id, patch) => strip(await kv.update(ITEMS, caseKey(officeId, id), { set: patch })),
    /** The same, but only while one field still has the value that was read. null = it changed meanwhile, nothing written. */
    patchCaseIf: async (officeId, id, equals, patch) => strip(await kv.update(ITEMS, caseKey(officeId, id), { set: patch, condition: { equals } })),

    async addFile(caseId, file) { await kv.put(ITEMS, { pk: `LABFILE#${caseId}`, sk: file.id, ...file }); return file; },
    listFiles: async (caseId) => (await all(`LABFILE#${caseId}`)).filter((f) => !f.removed_at).sort((a, b) => a.at.localeCompare(b.at)),
    getFile: async (caseId, id) => { const f = strip(await kv.get(ITEMS, { pk: `LABFILE#${caseId}`, sk: id }, { consistent: true })); return f && !f.removed_at ? f : null; },
    removeFile: (caseId, id, { by, at }) => kv.update(ITEMS, { pk: `LABFILE#${caseId}`, sk: id }, { set: { removed_at: at, removed_by: by } }),
    /** Stored copies to mark for deletion. Kept until it worked; jobs/housekeeping.js tries again. */
    queueExpire: (key, at) => kv.put(ITEMS, { pk: 'LABEXPIRE', sk: key, state: 'pending', at }),
    listExpire: async () => (await kv.query(ITEMS, { pk: ['pk', 'LABEXPIRE'], filter: ['state', 'pending'] })).items.map((r) => r.sk),
    expireDone: (key, now) => kv.update(ITEMS, { pk: 'LABEXPIRE', sk: key }, { set: { state: 'done', ttl: Math.floor(now.getTime() / 1000) + 30 * 86400 } }),

    async addMessage(caseId, { from, by, text, at }) {
      const msg = { id: crypto.randomUUID(), from, by, text, at };
      await kv.put(ITEMS, { pk: `LABMSG#${caseId}`, sk: `${at}#${msg.id}`, ...msg });
      return msg;
    },
    listMessages: (caseId) => all(`LABMSG#${caseId}`),

    async createShare(hash, row) { await kv.put(ITEMS, { pk: 'LABSHARE', sk: hash, ...row, tries: 0 }); },
    getShare: async (hash) => strip(await kv.get(ITEMS, { pk: 'LABSHARE', sk: hash }, { consistent: true })),
    /** Counts a try before the code is checked, so guesses sent at the same moment each use one up. False = someone else got in first. */
    claimTry: async (hash, tries) => !!(await kv.update(ITEMS, { pk: 'LABSHARE', sk: hash }, { set: { tries: tries + 1 }, condition: { equals: ['tries', tries] } })),
    clearTries: (hash) => kv.update(ITEMS, { pk: 'LABSHARE', sk: hash }, { set: { tries: 0 } })
  };
}

module.exports = { createLabStore };
