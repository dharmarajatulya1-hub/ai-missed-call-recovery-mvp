import * as React from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { api, type ApptStatus, type Office, type ScheduleAppt, type Schedule } from '@/lib/api';
import { useApp, type View } from '@/lib/store';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet';
import { Card, Page, PageHead, SegTabs } from '@/components/dash';
import { Empty, Status } from '@/components/bits';
import { KIND_LABEL, local, type Tone } from '@/lib/format';
import { cn } from '@/lib/utils';

type Mode = 'day' | 'week' | 'month';
const MODES: [Mode, string][] = [['day', 'Day'], ['week', 'Week'], ['month', 'Month']];

const ymd = (d: Date) => d.toLocaleDateString('en-CA');
const addDays = (d: Date, n: number) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const monday = (d: Date) => addDays(d, -((d.getDay() + 6) % 7));
const midnight = () => { const d = local(); d.setHours(0, 0, 0, 0); return d; };

const STATUS: Record<ApptStatus, { label: string; tone: Tone }> = {
  scheduled: { label: 'Not confirmed', tone: 'amber' }, confirmed: { label: 'Confirmed', tone: 'grey' }, checked_in: { label: 'In the office', tone: 'green' },
  completed: { label: 'Done', tone: 'grey' }, no_show: { label: 'No-show', tone: 'red' }, cancelled: { label: 'Cancelled', tone: 'grey' }
};
const kindOf = (a: ScheduleAppt) => (a.kind ? KIND_LABEL[a.kind] || a.kind : 'Visit');

/** Fill fields that older API responses don't carry. */
function norm(a: ScheduleAppt): ScheduleAppt & { status: ApptStatus } {
  const status: ApptStatus = a.status || (a.no_show ? 'no_show' : a.checked_in ? 'checked_in' : a.confirmed ? 'confirmed' : 'scheduled');
  return { ...a, status, booked_by: a.booked_by || (a.booked_by_ai ? 'ai' : 'office'), operatory_name: a.operatory_name ?? a.operatory_id };
}
type Appt = ReturnType<typeof norm>;

/** The office's schedule, read live from the practice system (GET /api/schedule). Read only: visits are changed in the practice system. */
export function AppointmentsPage({ go }: { go: (v: View, id?: string | null) => void }) {
  const { office, aiName } = useApp();
  const [mode, setMode] = React.useState<Mode>('day');
  const [day, setDay] = React.useState(midnight);
  const [provider, setProvider] = React.useState('all');
  const [data, setData] = React.useState<Schedule | null>(null);
  const [err, setErr] = React.useState(false);
  const [sel, setSel] = React.useState<Appt | null>(null);
  const monthStart = new Date(day.getFullYear(), day.getMonth(), 1);
  const from = mode === 'week' ? monday(day) : mode === 'month' ? monday(monthStart) : day;
  const days = mode === 'week' ? 7 : mode === 'month' ? 42 : 1;
  React.useEffect(() => {
    let on = true; setData(null); setErr(false);
    api.schedule(office.id, ymd(from), days).then((r) => on && setData(r)).catch(() => on && setErr(true));
    return () => { on = false; };
  }, [office.id, ymd(from), days]);
  React.useEffect(() => { setProvider('all'); setSel(null); }, [office.id]);

  const tz = data?.timezone || undefined;
  const keyOf = (iso: string) => new Date(iso).toLocaleDateString('en-CA', { timeZone: tz });
  const fmtT = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', timeZone: tz });
  const appts = React.useMemo(() => (data?.connected ? data.appointments.map(norm).sort((a, b) => a.start_time.localeCompare(b.start_time)) : []), [data]);
  const providers = [...new Map(appts.map((a) => [a.provider_id || 'none', a.provider_name || 'No dentist'])).entries()];
  const shown = appts.filter((a) => provider === 'all' || (a.provider_id || 'none') === provider);
  const move = (dir: number) => setDay(mode === 'month' ? new Date(day.getFullYear(), day.getMonth() + dir, 1) : addDays(day, dir * (mode === 'week' ? 7 : 1)));
  const title = mode === 'week' ? `${from.toLocaleDateString([], { month: 'short', day: 'numeric' })} to ${addDays(from, 6).toLocaleDateString([], { month: 'short', day: 'numeric' })}`
    : mode === 'month' ? day.toLocaleDateString([], { month: 'long', year: 'numeric' }) : day.toLocaleDateString([], { weekday: matchMedia('(max-width: 639px)').matches ? 'short' : 'long', month: matchMedia('(max-width: 639px)').matches ? 'short' : 'long', day: 'numeric' });
  const dayList = shown.filter((a) => keyOf(a.start_time) === ymd(day));

  if (data && !data.connected) return (
    <Page><PageHead title="Schedule" /><Card><Empty title="Your schedule is not connected yet">{aiName} takes visit requests and your team confirms the time. <button className="font-medium text-brand-ink hover:underline" onClick={() => go('calls')}>See requests in the Inbox</button></Empty></Card></Page>
  );
  return (
    <Page>
      <PageHead title="Schedule">
        {data && data.source !== 'live' && <Status tone="amber">Test schedule, not real patients</Status>}
        {providers.length > 1 && <Select value={provider} onValueChange={setProvider}><SelectTrigger className="bg-surface" aria-label="Dentist or hygienist"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all">Everyone</SelectItem>{providers.map(([id, n]) => <SelectItem key={id} value={id}>{n}</SelectItem>)}</SelectContent></Select>}
      </PageHead>
      <SegTabs label="View" value={mode} onChange={setMode} items={MODES} />
      <div className="my-4 flex items-center gap-2">
        <h2 className="mr-auto text-[16px] font-bold tracking-[-.01em]">{title}</h2>
        <div className="flex gap-2 max-sm:gap-1.5"><Button variant="outline" onClick={() => setDay(midnight())}>Today</Button>
        <Button variant="outline" size="icon" aria-label="Back" onClick={() => move(-1)}><ChevronLeft /></Button>
        <Button variant="outline" size="icon" aria-label="Forward" onClick={() => move(1)}><ChevronRight /></Button></div>
      </div>
      {!!data?.names_pending && <p className="mb-3 text-muted-foreground">Some names are still loading from your practice system.</p>}
      {err ? <Card><Empty title="Could not reach your practice system">Try again in a minute.</Empty></Card> : !data ? <Skeleton className="h-[420px] w-full" />
        : mode === 'month' ? <div className="overflow-x-auto"><Month start={monthStart} from={from} appts={shown} keyOf={keyOf} fmtT={fmtT} onDay={(d) => { setDay(d); setMode('day'); }} onPick={setSel} /></div>
        : mode === 'week' ? <Week hours={office.business_hours} from={from} appts={shown} keyOf={keyOf} fmtT={fmtT} onPick={setSel} onDay={(d) => { setDay(d); setMode('day'); }} />
        : <Day appts={dayList} fmtT={fmtT} onPick={setSel} ai={aiName} />}
      <Sheet open={!!sel} onOpenChange={(o) => { if (!o) setSel(null); }}>
        <SheetContent side="right" className="w-full gap-0 overflow-y-auto p-6 sm:max-w-[440px]">{sel && <Detail a={sel} ai={aiName} fmtT={fmtT} tz={tz} go={go} />}</SheetContent>
      </Sheet>
    </Page>
  );
}

type ListProps = { appts: Appt[]; fmtT: (s: string) => string; onPick: (a: Appt) => void };

function Day({ appts, fmtT, onPick, ai }: ListProps & { ai: string }) {
  return (
    <div className="overflow-x-auto rounded-[14px] border bg-surface">
      {!appts.length ? <Empty title="No visits on this day" /> : (
        <table className="w-full [&_td]:py-3 [&_td]:pr-4 [&_td]:align-top [&_td:first-child]:pl-5 [&_tr]:border-b [&_tr:last-child]:border-0"><tbody>{appts.map((a) => (
          <tr key={a.id} onClick={() => onPick(a)} className={cn('cursor-pointer hover:bg-tile', a.status === 'cancelled' && 'opacity-60')}>
            <td className="w-[100px] whitespace-nowrap text-muted-foreground tabular">{fmtT(a.start_time)}</td>
            <td><button className="text-left font-medium hover:text-brand-ink">{a.patient_name || 'Name not loaded'}</button><span className="block text-muted-foreground">{kindOf(a)}{a.is_new_patient && ', new patient'}</span></td>
            <td className="max-md:hidden">{a.provider_name}{a.operatory_name && <span className="block text-muted-foreground">{a.operatory_name}</span>}</td>
            <td className="text-muted-foreground max-lg:hidden">{a.booked_by === 'ai' ? `Booked by ${ai}` : ''}</td>
            <td className="w-px"><Status tone={STATUS[a.status].tone}>{STATUS[a.status].label}</Status></td>
          </tr>))}</tbody></table>)}
    </div>
  );
}

const DOW = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
function Week({ from, appts, keyOf, fmtT, onPick, onDay, hours }: ListProps & { from: Date; hours: Office['business_hours']; keyOf: (s: string) => string; onDay: (d: Date) => void }) {
  const list = (d: Date) => appts.filter((a) => keyOf(a.start_time) === ymd(d));
  const days = Array.from({ length: 7 }, (_, i) => addDays(from, i)).filter((d, i) => i < 5 || list(d).length || ymd(d) === ymd(local()) || (hours?.[DOW[i]] && !hours[DOW[i]].closed));
  const today = ymd(local());
  return (
    <div className="overflow-x-auto rounded-[14px] border bg-surface">
      <div className="grid divide-x" style={{ gridTemplateColumns: `repeat(${days.length}, minmax(150px, 1fr))`, minWidth: days.length * 150 }}>
        {days.map((d) => (
          <div key={ymd(d)} className="min-w-0 p-2.5">
            <button onClick={() => onDay(d)} className={cn('mb-2 px-1.5 font-medium hover:text-brand-ink', ymd(d) === today && 'text-brand-ink')}>{d.toLocaleDateString([], { weekday: 'short', day: 'numeric' })}</button>
            {list(d).map((a) => (
              <button key={a.id} onClick={() => onPick(a)} className={cn('block w-full rounded-md px-1.5 py-1.5 text-left hover:bg-tile', a.status === 'cancelled' && 'line-through opacity-60')}>
                <span className="block text-[13px] text-muted-foreground tabular">{fmtT(a.start_time)}</span><span className="block truncate font-medium">{a.patient_name || 'Name not loaded'}</span><span className="block truncate text-[13px] text-muted-foreground">{kindOf(a)}</span>
              </button>))}
            {!list(d).length && <p className="px-1.5 text-[13px] text-muted-foreground">No visits</p>}
          </div>))}
      </div>
    </div>
  );
}

function Month({ start, from, appts, keyOf, fmtT, onDay, onPick }: { start: Date; from: Date; appts: Appt[]; keyOf: (s: string) => string; fmtT: (s: string) => string; onDay: (d: Date) => void; onPick: (a: Appt) => void }) {
  const cells = Array.from({ length: 42 }, (_, i) => addDays(from, i));
  const today = ymd(local());
  return (
    <div className="min-w-[720px] overflow-hidden rounded-[14px] border bg-surface">
      <div className="grid grid-cols-7 border-b bg-tile">{['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => <div key={d} className="px-2 py-1.5 text-[13px] font-medium text-muted-foreground">{d}</div>)}</div>
      <div className="grid grid-cols-7">
        {cells.map((d) => {
          const list = appts.filter((a) => keyOf(a.start_time) === ymd(d));
          const out = d.getMonth() !== start.getMonth();
          return (
            <div key={ymd(d)} className={cn('min-h-[112px] border-b border-r p-1.5', out && 'bg-tile/60 text-muted-foreground')}>
              <button onClick={() => onDay(d)} className={cn('mb-1 rounded px-1 text-[13px] font-medium hover:bg-sel', ymd(d) === today && 'bg-brand text-white hover:bg-brand')}>{d.getDate()}</button>
              {list.slice(0, 3).map((a) => (
                <button key={a.id} onClick={() => onPick(a)} className={cn('block w-full truncate rounded px-1 py-0.5 text-left text-[13px] hover:bg-sel', a.status === 'cancelled' && 'line-through opacity-60')}>
                  <span className="tabular text-muted-foreground">{fmtT(a.start_time).replace(':00', '')}</span> {a.patient_name || kindOf(a)}
                </button>
              ))}
              {list.length > 3 && <button onClick={() => onDay(d)} className="px-1 text-[13px] text-brand-ink hover:underline">+{list.length - 3} more</button>}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function Detail({ a, ai, fmtT, tz, go }: { a: Appt; ai: string; fmtT: (s: string) => string; tz?: string; go: (v: View, id?: string | null) => void }) {
  const st = STATUS[a.status];
  const date = new Date(a.start_time).toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric', timeZone: tz });
  const when = (iso?: string | null) => (iso ? new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: tz }) : null);
  const rows: [string, React.ReactNode][] = [['Status', <Status key="s" tone={st.tone} className="text-[14px]">{st.label}</Status>], ['Visit', kindOf(a) + (a.is_new_patient ? ', new patient' : '')], ['With', a.provider_name], ['Chair', a.operatory_name], ['Location', a.location_name],
    ['Booked by', a.booked_by === 'ai' ? ai : 'Office'], ['Booked on', when(a.created_at)], ['Confirmed on', when(a.confirmed_at)], ['Cancelled on', when(a.cancelled_at)], ['Note', a.note]];
  return (
    <>
      <SheetTitle className="pr-8 text-[20px] font-bold tracking-[-.015em]">{a.patient_name || 'Name not loaded'}</SheetTitle>
      <SheetDescription>{date}, {fmtT(a.start_time)} to {fmtT(a.end_time)}</SheetDescription>
      <dl className="mt-5 divide-y border-y">{rows.filter(([, v]) => v).map(([k, v]) => <div key={k} className="grid grid-cols-[110px_minmax(0,1fr)] gap-3 py-2.5"><dt className="text-muted-foreground">{k}</dt><dd className="break-words">{v}</dd></div>)}</dl>
      {a.call_id && <Button variant="outline" className="mt-5" onClick={() => go('calls', a.call_id)}>Open the call</Button>}
    </>
  );
}
