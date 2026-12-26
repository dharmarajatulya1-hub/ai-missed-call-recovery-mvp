import * as React from 'react';
import { Phone, Search } from 'lucide-react';
import type { CallRow } from '@/lib/api';
import { useApp, type View } from '@/lib/store';
import { officePerms } from '@/lib/team-api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet';
import { Empty, Status } from '@/components/bits';
import { Page, PageHead } from '@/components/dash';
import { CallbackDialog } from '@/components/callback';
import { callerName, fmtPhone, fmtWhen, isOpen, isUrgent, reasonText } from '@/lib/format';
import { OUTCOME, outcomeOf } from '@/lib/calls';

/** People who called or texted in the last 30 days, one row per phone number and name, made from the calls already loaded. */
type Person = { key: string; name: string; phone: string | null; calls: CallRow[]; open?: CallRow };
function peopleOf(calls: CallRow[]): Person[] {
  const by = new Map<string, Person>();
  for (const c of calls) { // newest first
    if (c.intent === 'spam' || (!c.caller_name && !c.from_number)) continue;
    const key = `${c.from_number || ''}|${(c.caller_name || '').trim().toLowerCase()}`; const p = by.get(key);
    if (p) { p.calls.push(c); if (isOpen(c)) p.open ||= c; } else by.set(key, { key, name: callerName(c), phone: c.from_number, calls: [c], open: isOpen(c) ? c : undefined });
  }
  return [...by.values()];
}

export function PatientsPage({ id, go }: { id: string | null; go: (v: View, id?: string | null) => void }) {
  const { calls, callsLoaded, callsFailed, office, me } = useApp();
  const canAct = me.is_admin || officePerms(office).has('manage_appointments');
  const [q, setQ] = React.useState(''); const [max, setMax] = React.useState(50);
  const [calling, setCalling] = React.useState<CallRow | null>(null);
  const people = React.useMemo(() => peopleOf(calls), [calls]);
  const s = q.trim().toLowerCase(); const digits = s.replace(/\D/g, '');
  const list = people.filter((p) => !s || p.name.toLowerCase().includes(s) || (digits.length > 2 && (p.phone || '').includes(digits)));
  const cur = id ? people.find((p) => p.calls.some((c) => c.id === id)) : undefined;
  const row = 'border-b last:border-0 [&>*]:py-3 [&>*]:pr-4 [&>*:first-child]:pl-5';
  return (
    <Page>
      <PageHead title="Patients"><div className="relative w-full sm:w-[300px]"><Search className="absolute left-3 top-2.5 size-4 text-muted-foreground" /><Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name or number" aria-label="Search patients" className="bg-surface pl-9" /></div></PageHead>
      <div className="overflow-x-auto rounded-[14px] border bg-surface">
        <table className="w-full">
          <thead className="text-left text-[13px] text-muted-foreground"><tr className={row + ' [&>*]:!py-2.5 [&>*]:font-medium'}><th>Name</th><th className="max-lg:hidden">Last contact about</th><th>Last contact</th><th className="max-lg:hidden">Calls and texts</th><th className="w-px"><span className="sr-only">Action</span></th></tr></thead>
          <tbody>
            {!callsLoaded && [0, 1, 2, 3].map((i) => <tr key={i} className={row}><td colSpan={5}><Skeleton className="h-9 w-full" /></td></tr>)}
            {list.slice(0, max).map((p) => (
              <tr key={p.key} onClick={() => go('patients', p.calls[0].id)} className={row + ' cursor-pointer hover:bg-tile'}>
                <td><button className="text-left font-medium hover:text-brand-ink">{p.name}</button>{p.phone && p.name !== fmtPhone(p.phone) && <span className="block whitespace-nowrap text-[13px] text-muted-foreground tabular">{fmtPhone(p.phone)}</span>}{p.open && <Status tone={isUrgent(p.open) ? 'red' : 'amber'} className="lg:hidden">{isUrgent(p.open) ? 'Urgent' : 'Waiting on you'}</Status>}</td>
                <td className="max-lg:hidden">{reasonText(p.calls[0])}{p.open && <Status tone={isUrgent(p.open) ? 'red' : 'amber'} className="block">{isUrgent(p.open) ? p.open === p.calls[0] ? 'Urgent, waiting on you' : 'Earlier urgent call waiting on you' : p.open === p.calls[0] ? 'Waiting on you' : 'Earlier call waiting on you'}</Status>}</td>
                <td className="whitespace-nowrap text-muted-foreground tabular">{fmtWhen(p.calls[0].started_at)}</td>
                <td className="text-muted-foreground tabular max-lg:hidden">{p.calls.length}</td>
                <td onClick={(e) => e.stopPropagation()}>{canAct && p.phone && <Button variant="outline" onClick={() => setCalling(p.open || p.calls[0])}>Call</Button>}</td>
              </tr>))}
          </tbody>
        </table>
        {callsLoaded && callsFailed && <Empty title="Could not load calls">Check your connection. This page tries again every minute.</Empty>}
        {callsLoaded && !callsFailed && !list.length && <Empty title={s ? 'No matches' : 'Nobody has called yet'}>{s ? 'This list covers people who called or texted in the last 30 days.' : 'People who call or text show up here for 30 days.'}</Empty>}
      </div>
      {list.length > max && <div className="mt-4 text-center"><Button variant="outline" onClick={() => setMax(max + 50)}>Show more</Button></div>}
      <Sheet open={!!cur} onOpenChange={(o) => !o && go('patients')}>
        <SheetContent className="w-full gap-0 overflow-y-auto p-6 sm:max-w-[480px]">
          {cur && <>
            <SheetTitle className="pr-8 text-[20px] font-bold tracking-[-.015em]">{cur.name}</SheetTitle>
            <SheetDescription className="tabular">{fmtPhone(cur.phone) || 'No number'}</SheetDescription>
            <div className="mt-4 flex gap-2">{canAct && cur.phone && <Button onClick={() => setCalling(cur.open || cur.calls[0])}><Phone /> Call</Button>}<Button variant="outline" onClick={() => go('calls', (cur.open || cur.calls[0]).id)}>Open in Inbox</Button></div>
            <h3 className="mb-1 mt-7 text-[16px] font-bold">Last 30 days</h3>
            <ul className="divide-y">{cur.calls.map((c) => { const o = OUTCOME[outcomeOf(c)]; return <li key={c.id}><button onClick={() => go('calls', c.id)} className="group block w-full py-3 text-left"><span className="flex gap-3"><span className="min-w-0 flex-1 font-medium group-hover:text-brand-ink">{reasonText(c)}</span><span className="text-[13px] text-muted-foreground tabular">{fmtWhen(c.started_at)}</span></span>
              <Status tone={isOpen(c) ? 'amber' : o.tone}>{isOpen(c) ? 'Waiting on you' : c.direction === 'sms' ? 'Text' : o.label}</Status>{c.summary && <span className="mt-0.5 line-clamp-2 text-muted-foreground">{c.summary}</span>}</button></li>; })}</ul>
          </>}
        </SheetContent>
      </Sheet>
      {calling && <CallbackDialog call={calling} close={() => setCalling(null)} />}
    </Page>
  );
}
