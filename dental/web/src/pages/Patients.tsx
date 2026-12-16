import * as React from 'react';
import { Search, UserPlus, Users, CalendarClock, BellRing } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Pill } from '@/components/bits';
import { DemoTag, HeadIcon, IconChip } from '@/components/dash';
import { samplePatients } from '@/lib/sample';

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString([], { month: 'short', day: 'numeric', year: new Date(iso).getFullYear() !== new Date().getFullYear() ? 'numeric' : undefined }) : '–');
const TONE = { Active: 'green', 'Recall due': 'amber', 'New inquiry': 'blue', Inactive: 'grey' } as const;

/** Patient list. Sample data until the practice system is linked (then it reads NexHealth patients). */
export function PatientsPage() {
  const all = React.useMemo(samplePatients, []);
  const [q, setQ] = React.useState(''); const [status, setStatus] = React.useState('any'); const [kind, setKind] = React.useState('any');
  const list = all.filter((p) => (!q || `${p.name} ${p.id}`.toLowerCase().includes(q.toLowerCase())) && (status === 'any' || p.status === status) && (kind === 'any' || (kind === 'new') === p.isNew));
  return (
    <div className="mx-auto max-w-[1400px] space-y-4 px-4 py-5 md:px-6">
      <div className="flex items-start gap-3"><HeadIcon><Users /></HeadIcon><div>
        <div className="flex items-center gap-2"><h1 className="text-[22px] font-bold tracking-tight">Patients</h1><DemoTag /></div>
        <p className="text-[13px] text-muted-foreground">Sample patients. Your patient list, visits and call history show here once your practice system is linked.</p>
      </div></div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {([[<Users />, 'blue', 'Patients', all.length], [<BellRing />, 'amber', 'Recall due', all.filter((p) => p.status === 'Recall due').length],
          [<UserPlus />, 'teal', 'New inquiries', all.filter((p) => p.isNew).length], [<CalendarClock />, 'green', 'With a visit booked', all.filter((p) => p.nextVisit).length]] as const)
          .map(([icon, tone, label, n]) => <div key={label} className="flex items-center gap-3 rounded-xl bg-surface p-4 shadow-card"><IconChip tone={tone}>{icon}</IconChip><div><div className="text-[22px] font-bold leading-none tabular">{n}</div><div className="mt-1 text-[12px] text-muted-foreground">{label}</div></div></div>)}
      </div>
      <div className="rounded-xl bg-surface shadow-card">
        <div className="flex flex-wrap gap-2 border-b p-3">
          <div className="relative min-w-[220px] flex-1"><Search className="absolute left-2.5 top-2.5 size-4 text-faint" /><Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name or patient ID" className="pl-8" /></div>
          <Select value={status} onValueChange={setStatus}><SelectTrigger className="w-[160px]" aria-label="Status"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="any">Any status</SelectItem>{Object.keys(TONE).map((s) => <SelectItem key={s} value={s}>{s}</SelectItem>)}</SelectContent></Select>
          <Select value={kind} onValueChange={setKind}><SelectTrigger className="w-[170px]" aria-label="New or existing"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="any">New and existing</SelectItem><SelectItem value="new">New</SelectItem><SelectItem value="existing">Existing</SelectItem></SelectContent></Select>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[900px] text-[13px]">
            <thead className="text-left text-[11.5px] uppercase tracking-wide text-faint"><tr>{['Patient', 'ID', 'New / existing', 'Language', 'Provider', 'Last visit', 'Next visit', 'Calls', 'Status', 'Contact by'].map((h) => <th key={h} className="px-3 py-2.5 font-semibold">{h}</th>)}</tr></thead>
            <tbody className="divide-y">
              {list.map((p) => (
                <tr key={p.id} className="hover:bg-accent">
                  <td className="px-3 py-2.5 font-semibold">{p.name}</td><td className="px-3 py-2.5 text-muted-foreground tabular">{p.id}</td>
                  <td className="px-3 py-2.5">{p.isNew ? 'New' : 'Existing'}</td><td className="px-3 py-2.5">{p.language}</td><td className="px-3 py-2.5">{p.provider}</td>
                  <td className="px-3 py-2.5 tabular">{when(p.lastVisit)}</td><td className="px-3 py-2.5 tabular">{when(p.nextVisit)}</td><td className="px-3 py-2.5 tabular">{p.calls}</td>
                  <td className="px-3 py-2.5"><Pill tone={TONE[p.status]}>{p.status}</Pill></td><td className="px-3 py-2.5">{p.contactBy}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!list.length && <p className="p-8 text-center text-muted-foreground">No patients match.</p>}
        </div>
      </div>
    </div>
  );
}
