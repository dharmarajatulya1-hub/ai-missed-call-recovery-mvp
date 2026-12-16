/**
 * Made-up data for the screens we can't fill from an office's real data yet (calendar before the practice
 * system is linked, patient list, workflows). Every screen that uses it shows a "Demo" tag. Fictional people only.
 */
export type SampleAppt = {
  id: string; start_time: string; end_time: string; patient_name: string; is_new_patient: boolean; kind: string;
  provider_id: string; provider_name: string; operatory_id: string; confirmed: boolean; checked_in: boolean; booked_by_ai: boolean; booking_status: string | null;
};

export const SAMPLE_PROVIDERS = [
  { id: 'p1', name: 'Dr. Sarah Lin' }, { id: 'p2', name: 'Dr. Marcus Reed' }, { id: 'p3', name: 'Jamie Cole, RDH' }
];
const FIRST = ['Ava', 'Ben', 'Chloe', 'Dev', 'Elena', 'Femi', 'Grace', 'Hiro', 'Isla', 'Jonah', 'Kira', 'Liam', 'Maya', 'Noah', 'Omar', 'Pia', 'Quinn', 'Rosa', 'Sam', 'Tara', 'Uma', 'Victor', 'Wren', 'Yara'];
const LAST = ['Adler', 'Brooks', 'Chen', 'Diaz', 'Evans', 'Fox', 'Gill', 'Hart', 'Ito', 'Jones', 'Khan', 'Lowe', 'Moss', 'Nash', 'Ortiz', 'Park', 'Reed', 'Stone', 'Tran', 'Vale'];
const KINDS: Record<string, [string, number][]> = {
  p1: [['Crown prep', 90], ['Filling', 60], ['Emergency exam', 30], ['New patient exam', 60], ['Root canal consult', 30], ['Extraction', 60]],
  p2: [['Implant consult', 30], ['New patient exam', 60], ['Filling', 60], ['Crown seat', 30], ['Emergency exam', 30]],
  p3: [['Cleaning and checkup', 60], ['Cleaning and checkup', 60], ['Deep cleaning', 90], ['Cleaning and checkup', 60], ['Periodontal maintenance', 60]]
};

function rng(seed: number) { let x = seed % 2147483647 || 7; return () => ((x = (x * 16807) % 2147483647) / 2147483647); }

/** A believable day for each provider on `day` (local date). Weekends are closed. */
export function sampleSchedule(day: Date): SampleAppt[] {
  const dow = day.getDay(); if (dow === 0 || dow === 6) return [];
  const key = day.getFullYear() * 400 + day.getMonth() * 32 + day.getDate();
  const r = rng(key * 31 + 11);
  const out: SampleAppt[] = [];
  for (const [pi, p] of SAMPLE_PROVIDERS.entries()) {
    let t = 8 * 60 + Math.floor(r() * 3) * 15; // start 8:00–8:30
    while (t < 17 * 60) {
      if (t >= 12 * 60 && t < 13 * 60) { t = 13 * 60; continue; } // lunch
      if (r() < 0.16) { t += 30; continue; } // an opening
      const [kind, mins] = KINDS[p.id][Math.floor(r() * KINDS[p.id].length)];
      const s = new Date(day); s.setHours(0, t, 0, 0);
      const e = new Date(s.getTime() + mins * 60000);
      const isNew = kind === 'New patient exam';
      const byAi = r() < (isNew ? 0.6 : 0.22);
      out.push({ id: `s${key}-${pi}-${t}`, start_time: s.toISOString(), end_time: e.toISOString(),
        patient_name: `${FIRST[Math.floor(r() * FIRST.length)]} ${LAST[Math.floor(r() * LAST.length)]}`, is_new_patient: isNew, kind,
        provider_id: p.id, provider_name: p.name, operatory_id: `Op ${pi + 1}`, confirmed: r() < 0.7, checked_in: false, booked_by_ai: byAi, booking_status: byAi ? 'confirmed' : null });
      t += mins + (r() < 0.25 ? 15 : 0);
    }
  }
  return out;
}

export type SamplePatient = { id: string; name: string; isNew: boolean; language: string; provider: string; lastVisit: string | null; nextVisit: string | null; status: 'Active' | 'Recall due' | 'New inquiry' | 'Inactive'; contactBy: 'Call' | 'Text' | 'Email'; calls: number };
export function samplePatients(): SamplePatient[] {
  const r = rng(42); const out: SamplePatient[] = [];
  const d = (offsetDays: number) => { const x = new Date(); x.setDate(x.getDate() + offsetDays); return x.toISOString(); };
  for (let i = 0; i < 36; i++) {
    const status = (['Active', 'Active', 'Active', 'Recall due', 'New inquiry', 'Inactive'] as const)[Math.floor(r() * 6)];
    const isNew = status === 'New inquiry';
    out.push({ id: `P-${1001 + i}`, name: `${FIRST[Math.floor(r() * FIRST.length)]} ${LAST[Math.floor(r() * LAST.length)]}`, isNew,
      language: r() < 0.12 ? 'Spanish' : 'English', provider: SAMPLE_PROVIDERS[Math.floor(r() * 3)].name,
      lastVisit: isNew ? null : d(-Math.floor(20 + r() * 400)), nextVisit: status === 'Active' || isNew ? d(Math.floor(1 + r() * 120)) : null,
      status, contactBy: (['Call', 'Text', 'Email'] as const)[Math.floor(r() * 3)], calls: Math.floor(r() * 6) });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}
