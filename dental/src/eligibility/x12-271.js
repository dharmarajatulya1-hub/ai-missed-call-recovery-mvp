/**
 * Parse an X12 005010X279A1 271 (eligibility response) into plain benefit rows.
 *
 * Why X12 and not a clearinghouse's JSON: the 271 is the national standard, so the
 * same parser works for Stedi (its responses carry the raw 271 in `x12`), DentalXChange
 * or any other clearinghouse. Switching vendors doesn't touch the verification sheet.
 *
 * Output:
 *   {
 *     errors:   [{ code, followUp, loop }]               AAA rejections
 *     payer:    { name, id }
 *     subscriber: { firstName, lastName, memberId, dateOfBirth, groupNumber, groupName, planBegin, planEnd }
 *     dependent:  same shape or null (when the patient is a dependent)
 *     benefits: [{ code, coverageLevel, serviceTypes: [], insuranceType, planName, timePeriod, amount, percent,
 *                  quantityQualifier, quantity, authRequired, inNetwork, procedure, delivery: [], dates: {}, messages: [],
 *                  related: [{ entity, name, id }] }]       related: the LS*2120 loop under the EB (e.g. the other payer on an EB*R)
 *   }
 * Only the segments the verification sheet needs are read; everything else is skipped.
 */

function delimiters(raw) {
  const text = String(raw || '').replace(/^﻿/, '');
  if (!text.startsWith('ISA')) return { element: '*', segment: '~', repetition: '^', component: ':' };
  const element = text[3];
  const isa = text.slice(0, 106).split(element);
  const component = isa[16] ? isa[16][0] : ':';
  const segment = text[105] || '~';
  const repetition = isa[11] && isa[11].length === 1 && isa[11] !== 'U' ? isa[11] : '^';
  return { element, segment, repetition, component };
}

function segments(raw) {
  const d = delimiters(raw);
  return String(raw || '')
    .split(d.segment)
    .map((s) => s.replace(/^[\r\n]+/, '').trim())
    .filter(Boolean)
    .map((s) => s.split(d.element))
    .map((els) => Object.assign(els, { d }));
}

/** CCYYMMDD -> YYYY-MM-DD; RD8 ranges "CCYYMMDD-CCYYMMDD" -> { from, to }. */
function x12Date(fmt, value) {
  const iso = (v) => (/^\d{8}$/.test(v || '') ? `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}` : null);
  if (fmt === 'RD8') {
    const [a, b] = String(value || '').split('-');
    return { from: iso(a), to: iso(b) };
  }
  return iso(value);
}

const num = (v) => (v === undefined || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null);

function parse271(raw) {
  const out = { errors: [], payer: { name: null, id: null }, subscriber: null, dependent: null, benefits: [] };
  let party = null; // 'payer' | 'provider' | 'subscriber' | 'dependent'
  let person = null; // subscriber or dependent object being filled
  let current = null; // benefit row being filled (EB and its children)
  let inLoop2120 = false; // LS*2120 ... LE*2120: benefit related entity, not the patient

  for (const s of segments(raw)) {
    const [id] = s;
    const { repetition, component } = s.d;

    if (id === 'HL') {
      current = null;
      const level = s[3];
      party = level === '20' ? 'payer' : level === '21' ? 'provider' : level === '22' ? 'subscriber' : level === '23' ? 'dependent' : party;
      if (party === 'subscriber' || party === 'dependent') {
        person = { firstName: null, lastName: null, memberId: null, dateOfBirth: null, groupNumber: null, groupName: null, planBegin: null, planEnd: null, eligibilityBegin: null };
        out[party] = person;
      } else person = null;
      continue;
    }
    if (id === 'LS') { inLoop2120 = true; continue; }
    if (id === 'NM1' && inLoop2120) {
      if (current) current.related.push({ entity: s[1] || null, name: s[3] || null, id: s[9] || null });
      continue;
    }
    if (id === 'LE') { inLoop2120 = false; continue; }
    if (id === 'AAA') {
      out.errors.push({ code: s[3] || null, followUp: s[4] || null, loop: party });
      continue;
    }
    if (id === 'NM1' && !inLoop2120) {
      if (party === 'payer' && s[1] === 'PR') { out.payer.name = s[3] || null; out.payer.id = s[9] || null; }
      if (person && (s[1] === 'IL' || s[1] === '03')) {
        person.lastName = s[3] || null; person.firstName = s[4] || null;
        if (s[8] === 'MI' && s[9]) person.memberId = s[9];
      }
      continue;
    }
    if (id === 'REF' && person && !current) {
      if (s[1] === '6P') { person.groupNumber = s[2] || null; person.groupName = s[3] || null; }
      if (s[1] === '18' && !person.groupNumber) person.groupNumber = s[2] || null; // plan number as a fallback
      continue;
    }
    if (id === 'DMG' && person) { person.dateOfBirth = x12Date(s[1], s[2]); continue; }
    if (id === 'DTP') {
      const value = x12Date(s[2], s[3]);
      if (current && !inLoop2120) {
        // Benefit-level dates: 304 latest visit, 346 plan begin, 348 benefit begin, 349 benefit end, 356 eligibility begin.
        current.dates[s[1]] = typeof value === 'object' && value ? value.from : value;
      } else if (person && !current) {
        const from = typeof value === 'object' && value ? value.from : value;
        const to = typeof value === 'object' && value ? value.to : null;
        if (s[1] === '346' || s[1] === '291' || s[1] === '292') { person.planBegin = from; if (to) person.planEnd = to; }
        if (s[1] === '347') person.planEnd = from;
        if (s[1] === '356') person.eligibilityBegin = from;
        if (s[1] === '357') person.planEnd = from;
      }
      continue;
    }
    if (id === 'EB') {
      const comp = (s[13] || '').split(component);
      current = {
        code: s[1] || null,
        coverageLevel: s[2] || null,
        serviceTypes: (s[3] || '').split(repetition).filter(Boolean),
        insuranceType: s[4] || null,
        planName: s[5] || null,
        timePeriod: s[6] || null,
        amount: num(s[7]),
        percent: num(s[8]),
        quantityQualifier: s[9] || null,
        quantity: num(s[10]),
        authRequired: s[11] === 'Y' ? true : s[11] === 'N' ? false : null,
        inNetwork: s[12] === 'Y' ? true : s[12] === 'N' ? false : null,
        procedure: comp[0] === 'AD' || comp[0] === 'CJ' ? comp[1] || null : null,
        delivery: [],
        dates: {},
        messages: [],
        related: [],
        party
      };
      out.benefits.push(current);
      continue;
    }
    if (!current || inLoop2120) continue;
    if (id === 'HSD') {
      // HSD01 qualifier (VS visits, DY days...), HSD02 quantity, HSD03 unit (DA days, MO months, YR years) with
      // HSD04 how many of them (Cigna: HSD***MO*36 = per 36 months), HSD05 period (7 day, 21 years, 22 service year,
      // 23 calendar year, 24 year to date, 25 contract, 29 remaining, 34 month), HSD06 number of periods.
      current.delivery.push({ qualifier: s[1] || null, quantity: num(s[2]), unit: s[3] || null, unitCount: num(s[4]), period: s[5] || null, periods: num(s[6]) });
    } else if (id === 'MSG') {
      if (s[1]) current.messages.push(s[1]);
    }
  }
  return out;
}

module.exports = { parse271, segments, delimiters, x12Date };
