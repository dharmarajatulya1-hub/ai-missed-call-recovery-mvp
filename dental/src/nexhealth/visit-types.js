/**
 * Onboarding check: will every visit type Ava books actually show open times?
 *
 * NexHealth only returns /available_slots for an appointment type that is linked to a chair
 * (an operatory's appt_categories). An unlinked type returns zero slots and no error, so Ava
 * would quietly say "no openings that week" for it. Seen in the sandbox on 2026-12-15:
 * "Existing patient exam and cleaning" (not on any chair) gave 0 slots while
 * "Existing Patient Exam & Cleaning" (on OP1) gave 76.
 *
 *   checkVisitTypes(nex, cfg) -> [{ kind, id, chairs: ['OP1'], open_times, ok, problem }]
 *   cfg is the office's ai_config.dental.nexhealth block.
 */
const list = (r) => (Array.isArray(r?.data) ? r.data : Object.values(r?.data || {}).find(Array.isArray) || []);

async function checkVisitTypes(nex, cfg, { startDate = new Date().toISOString().slice(0, 10), days = 14 } = {}) {
  const loc = { subdomain: cfg.subdomain, location_id: cfg.location_id };
  const chairs = list(await nex.request('GET', '/operatories', { ...loc, per_page: 100 })).filter((o) => o.active !== false);
  const out = [];
  // follow_up reuses another kind's type; check each distinct type once, under its first kind.
  const seen = new Set();
  for (const [kind, type] of Object.entries(cfg.appointment_types || {})) {
    if (!type?.id || seen.has(String(type.id))) continue;
    seen.add(String(type.id));
    const on = chairs.filter((o) => (o.appt_categories || []).some((c) => String(c.id) === String(type.id))).map((o) => o.name || String(o.id));
    const groups = await nex.availableSlots(loc, { startDate, days, appointmentTypeId: type.id, providerIds: cfg.provider_ids });
    const open = groups.reduce((n, g) => n + (g.slots || []).length, 0);
    const problem = open > 0 ? null
      : !on.length ? 'not linked to any chair in NexHealth, so it never shows open times'
        : `linked to ${on.join(', ')} but no open times in the next ${days} days (check working hours)`;
    out.push({ kind, id: type.id, chairs: on, open_times: open, ok: open > 0, problem });
  }
  return out;
}

function formatCheck(rows) {
  return rows.map((r) => `${r.ok ? 'ok  ' : 'FAIL'}  ${r.kind.padEnd(17)} type ${r.id}  chairs: ${r.chairs.join(', ') || 'none'}  open times: ${r.open_times}${r.problem ? `\n      -> ${r.problem}` : ''}`).join('\n');
}

module.exports = { checkVisitTypes, formatCheck };
