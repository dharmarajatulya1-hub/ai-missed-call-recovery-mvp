/**
 * The few Twilio calls "Pause Ava" needs, over the documented REST API:
 *   IncomingPhoneNumbers  which trunk a number is on, and the voice URL used when it is on none
 *   Trunking PhoneNumbers put a number on / take it off the SIP trunk that leads to Ava
 * While a number is on a trunk Twilio ignores its voice URL, so the URL can be set first without changing anything.
 */
const { twilioSignature } = require('../sms/inbound');

const MARKER = 'svaraa-voice-ok';
const xmlText = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);

function createTwilioVoice({ accountSid, authToken, fetchImpl = globalThis.fetch }) {
  if (!accountSid || !authToken) return null;
  const API = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(accountSid)}`;
  const TRUNKING = 'https://trunking.twilio.com/v1';
  async function call(method, url, form) {
    const res = await fetchImpl(url, {
      method, signal: AbortSignal.timeout(8000),
      headers: { Authorization: 'Basic ' + Buffer.from(`${accountSid}:${authToken}`).toString('base64'), 'content-type': 'application/x-www-form-urlencoded' },
      body: form ? new URLSearchParams(form).toString() : undefined
    });
    if (!res.ok) { const e = new Error(`twilio ${res.status}`); e.code = `twilio_${res.status}`; throw e; }
    const text = await res.text();
    return text ? JSON.parse(text) : {};
  }
  return {
    /** { sid, trunk_sid | null, voice_url, voice_app_sid } or null when the number isn't in this account. A voice app makes Twilio ignore the voice URL. */
    async getNumber(e164) {
      const out = await call('GET', `${API}/IncomingPhoneNumbers.json?PhoneNumber=${encodeURIComponent(e164)}`);
      const n = (out.incoming_phone_numbers || []).find((x) => x.phone_number === e164);
      return n ? { sid: n.sid, trunk_sid: n.trunk_sid || null, voice_url: n.voice_url || '', voice_app_sid: n.voice_application_sid || null } : null;
    },
    /** `fallback`: optional, what Twilio plays when our own server does not answer (a TwiML Bin). */
    setVoiceUrl: (numberSid, url, fallback) => call('POST', `${API}/IncomingPhoneNumbers/${numberSid}.json`, { VoiceUrl: url, VoiceMethod: 'POST', ...(fallback ? { VoiceFallbackUrl: fallback, VoiceFallbackMethod: 'POST' } : {}) }),
    detach: (trunkSid, numberSid) => call('DELETE', `${TRUNKING}/Trunks/${trunkSid}/PhoneNumbers/${numberSid}`),
    attach: (trunkSid, numberSid) => call('POST', `${TRUNKING}/Trunks/${trunkSid}/PhoneNumbers`, { PhoneNumberSid: numberSid }),
    /** Ring a staff phone and read one line out twice. */
    ring: ({ to, from, say }) => call('POST', `${API}/Calls.json`, { To: to, From: from, Timeout: '40',
      Twiml: `<Response><Pause length="1"/><Say>${xmlText(say)}</Say><Pause length="1"/><Say>${xmlText(say)}</Say></Response>` }),
    /** Send our own voice endpoint one signed request, so a wrong URL or key is found before any caller is. */
    async selfTest(url, to) {
      const params = { SvaraaSelfTest: '1', To: to };
      try {
        const res = await fetchImpl(url, { method: 'POST', signal: AbortSignal.timeout(8000),
          headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-twilio-signature': twilioSignature(url, params, authToken) },
          body: new URLSearchParams(params).toString() });
        return res.ok && (await res.text()).includes(MARKER);
      } catch { return false; }
    }
  };
}

/** Tests and the local preview: numbers in memory, all on one trunk. `fail` = names of calls that should fail. */
function createMemoryTwilioVoice({ numbers = [], fail = [] } = {}) {
  const rows = new Map(numbers.map((n, i) => [n, { sid: `PN${i}`, trunk_sid: 'TK1', voice_url: '' }]));
  const calls = []; const failing = new Set(fail);
  const step = (name, args) => { calls.push([name, ...args]); if (failing.has(name)) { const e = new Error(name); e.code = 'twilio_500'; throw e; } };
  const bySid = (sid) => [...rows.values()].find((r) => r.sid === sid);
  return {
    rows, calls, failing,
    async getNumber(n) { step('getNumber', [n]); return rows.has(n) ? { ...rows.get(n) } : null; },
    async setVoiceUrl(sid, url) { step('setVoiceUrl', [sid, url]); bySid(sid).voice_url = url; },
    async detach(trunk, sid) { step('detach', [trunk, sid]); bySid(sid).trunk_sid = null; },
    async attach(trunk, sid) { step('attach', [trunk, sid]); bySid(sid).trunk_sid = trunk; },
    async ring({ to, from, say }) { step('ring', [to, from, say]); },
    async selfTest(url, to) { calls.push(['selfTest', url, to]); return !failing.has('selfTest'); }
  };
}

module.exports = { createTwilioVoice, createMemoryTwilioVoice, MARKER };
