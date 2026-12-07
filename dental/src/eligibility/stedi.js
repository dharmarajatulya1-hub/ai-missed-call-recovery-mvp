/**
 * Stedi real-time eligibility (270/271) client, zero dependencies (Node 18+ fetch).
 *
 *   POST https://healthcare.us.stedi.com/2026-06-01/eligibility-check
 *   Authorization: Key <api key>        test keys only accept Stedi's published mock members
 *
 * Request (Stedi JSON):
 *   { payerId, provider: { npi, name: { organization } }, subscriber: { memberId, dateOfBirth, name: { person: { firstName, lastName } } },
 *     dependent?, encounter: { services: [{ system: 'STC', value: '35' }, { system: 'CDT', value: 'D2740' }], dates: { service: { start } } },
 *     externalPatientId? }
 * Response: Stedi's JSON plus `x12`, the raw 271. We parse the raw 271 (src/eligibility/x12-271.js) so the
 * sheet doesn't depend on Stedi's JSON layout and a second clearinghouse can reuse the same parser.
 *
 * VERIFY in the sandbox: the CDT service entry ('system: CDT'); the exact error body shape.
 * Docs: https://www.stedi.com/docs/api-reference/healthcare/post-healthcare-eligibility
 *
 * Never log request or response bodies: they hold PHI.
 */
const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_BASE = 'https://healthcare.us.stedi.com/2026-06-01';

class StediError extends Error {
  constructor(code, status) { super(`Stedi ${status}: ${code}`); this.code = code; this.status = status; }
}

/**
 * A PHI-free error code for a non-2xx answer: Stedi's own code when it sends one, else http_<status>,
 * plus the JSON path of the first validation error (a field path, never a value), e.g.
 * "http_400:/encounter/dates/service". Stedi's free-text message is not kept: it may quote values.
 */
function errorCode(body, status) {
  const own = body?.code || body?.errors?.[0]?.code;
  if (own) return String(own);
  const msg = String(body?.message || body?.errors?.[0]?.message || '');
  const at = /Value at '(\/[A-Za-z0-9_/]+)'/.exec(msg)?.[1];
  return `http_${status || 'unknown'}${at ? `:${at}` : ''}`;
}

function buildRequest({ payerId, provider, subscriber, dependent, services = ['35'], procedureCodes = [], serviceDate, externalPatientId }) {
  const person = (p) => ({
    ...(p.memberId ? { memberId: p.memberId } : {}),
    ...(p.dateOfBirth ? { dateOfBirth: p.dateOfBirth } : {}),
    ...(p.firstName || p.lastName ? { name: { person: { firstName: p.firstName, lastName: p.lastName } } } : {})
  });
  return {
    payerId: String(payerId),
    provider: { npi: String(provider.npi), ...(provider.organizationName ? { name: { organization: provider.organizationName } } : {}) },
    subscriber: person(subscriber),
    ...(dependent ? { dependent: person(dependent) } : {}),
    encounter: {
      services: [...services.map((s) => ({ system: 'STC', value: String(s) })), ...procedureCodes.map((c) => ({ system: 'CDT', value: String(c) }))],
      // Stedi wants a range object here; a bare date string is a 400 (seen live 2026-12-07).
      ...(serviceDate ? { dates: { service: { start: serviceDate } } } : {})
    },
    ...(externalPatientId ? { externalPatientId: String(externalPatientId).slice(0, 36) } : {})
  };
}

class StediClient {
  constructor({ apiKey, baseUrl = DEFAULT_BASE, fetchImpl = globalThis.fetch, timeoutMs = 70000 } = {}) {
    if (!apiKey) throw new Error('STEDI_API_KEY missing');
    this.apiKey = apiKey; this.baseUrl = baseUrl.replace(/\/$/, ''); this.fetch = fetchImpl; this.timeoutMs = timeoutMs;
  }

  /** Returns { id, x12, raw } or throws StediError. Some payers take up to 60 s. */
  async check(input) {
    const res = await this.fetch(`${this.baseUrl}/eligibility-check`, {
      method: 'POST',
      headers: { Authorization: `Key ${this.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(buildRequest(input)),
      signal: AbortSignal.timeout ? AbortSignal.timeout(this.timeoutMs) : undefined
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new StediError(errorCode(body, res.status), res.status);
    if (!body.x12) throw new StediError('no_x12_in_response', res.status);
    return { id: body.id || null, x12: body.x12, raw: body };
  }
}

/**
 * Offline stand-in. Answers from fixtures/stedi/*.x12 by member ID (fictional people only),
 * or with an AAA "subscriber not found" 271 for anyone else.
 */
class MockStedi {
  constructor({ dir = path.join(__dirname, '..', '..', 'fixtures', 'stedi'), delayMs = 0 } = {}) {
    this.byMember = {};
    for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
      if (!f.endsWith('.x12')) continue;
      const x12 = fs.readFileSync(path.join(dir, f), 'utf8').trim();
      const member = /NM1\*IL\*1\*[^*]*\*[^*]*\*[^*]*\*[^*]*\*[^*]*\*MI\*([^~*]+)/.exec(x12)?.[1];
      if (member) this.byMember[member] = x12;
    }
    this.delayMs = delayMs; this.calls = [];
  }
  async check(input) {
    const req = buildRequest(input);
    this.calls.push({ payerId: req.payerId, memberId: req.subscriber.memberId });
    if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
    const x12 = this.byMember[req.subscriber.memberId] ||
      `ISA*00*          *00*          *ZZ*MOCKPAYER      *ZZ*SVARAA         *270101*1200*^*00501*000000001*0*T*:~ST*271*0001*005010X279A1~BHT*0022*11*0001*20270101*1200~HL*1**20*1~NM1*PR*2*MOCK PAYER*****PI*${req.payerId}~HL*2*1*21*1~NM1*1P*2*OFFICE*****XX*${req.provider.npi}~HL*3*2*22*0~NM1*IL*1*****MI*${req.subscriber.memberId || ''}~AAA*N**75*C~SE*9*0001~`;
    return { id: `ec_mock_${this.calls.length}`, x12, raw: null };
  }
}

module.exports = { StediClient, MockStedi, StediError, buildRequest, errorCode };
