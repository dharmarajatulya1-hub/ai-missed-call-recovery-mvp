/**
 * Opaque references handed to the LLM instead of real PMS ids.
 * The model only ever sees "pt_..." / "slot_..." tokens; the mapping lives in
 * the per-call PHI store and dies with the call's retention window.
 */
const crypto = require('node:crypto');
const newRef = (prefix) => `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
module.exports = { newRef };
