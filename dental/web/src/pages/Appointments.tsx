import * as React from 'react';
import { Bot, CalendarCheck, CheckCircle2, ChevronLeft, ChevronRight, ExternalLink, Sparkles, UserPlus } from 'lucide-react';
import { api, type ApptStatus, type ScheduleAppt, type Schedule } from '@/lib/api';
import { useApp } from '@/lib/store';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Skeleton } from '@/components/ui/skeleton';
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet';
import { DemoTag, HeadIcon, IconChip } from '@/components/dash';
import { Pill } from '@/components/bits';
import type { Tone } from '@/lib/format';
import { sampleSchedule } from '@/lib/sample';
import { cn } from '@/lib/utils';

type Mode = 'day' | 'week' | 'month' | 'provider' | 'location' | 'operatory';
const MODES: [Mode, string][] = [['day', 'Day'], ['week', 'Week'], ['month', 'Month'], ['provider', 'Provider'], ['location', 'Location'], ['operatory', 'Operatory']];

const ymd = (d: Date) => d.toLocaleDateString('en-CA');
const addDays = (d: Date, n: number) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const monday = (d: Date) => addDays(d, -((d.getDay() + 6) % 7));
const fromKey = (k: string) => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); };

const STATUS: Record<ApptStatus, { label: string; tone: Tone }> = {
  scheduled: { label: 'Scheduled', tone: 'blue' }, confirmed: { label: 'Confirmed', tone: 'green' }, checked_in: { label: 'Checked in', tone: 'green' },
  completed: { label: 'Completed', tone: 'green' }, no_show: { label: 'No-show', tone: 'red' }, cancelled: { label: 'Cancelled', tone: 'amber' }
};

/** Fill fields the sample schedule (and older API responses) don't carry. */
function norm(a: ScheduleAppt): ScheduleAppt & { status: ApptStatus } {
  const status: ApptStatus = a.status || (a.no_show ? 'no_show' : a.checked_in ? 'checked_in' : a.confirmed ? 'confirmed' : 'scheduled');
  return { ...a, status, booked_by: a.booked_by || (a.booked_by_ai ? 'ai' : 'office'), operatory_name: a.operatory_name ?? a.operatory_id };
}
type Appt = ReturnType<typeof norm>;

/**
 * The office schedule. Reads the practice system live (GET /api/schedule → NexHealth) when the office is linked;
 * until then shows a made-up schedule with a Demo tag. Times are shown in the office's time zone.
 * Click any visit to open its details.
 */
export function AppointmentsPage() {
  const { office, aiName } = useApp();
  const [mode, setMode] = React.useState<Mode>('week');
  const [day, setDay] = React.useState(() => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; });
  const [provider, setProvider] = React.useState('all');
  const [data, setData] = React.useState<Schedule | null>(null);
  const [err, setErr] = React.useState(false);
  const [sel, setSel] = React.useState<Appt | null>(null);

  const monthStart = new Date(day.getFullYear(), day.getMonth(), 1);
  const from = mode === 'week' ? monday(day) : mode === 'month' ? monday(monthStart) : day;
  const days = mode === 'week' ? 7 : mode === 'month' ? 42 : 1;

  React.useEffect(() => {
    setData(null); setErr(false);
    api.schedule(office.id, ymd(from), days).then(setData).catch(() => setErr(true));
  }, [office.id, ymd(from), days]);

  const tz = data?.timezone || undefined;
  const keyOf = React.useCallback((iso: string) => new Date(iso).toLocaleDateString('en-CA', { timeZone: tz }), [tz]);
  const fmtT = React.useCallback((iso: string) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', timeZone: tz }), [tz]);

  const demo = data ? !data.connected : false;
  const appts: Appt[] = React.useMemo(() => {
    if (!data) return [];
    const list = data.connected ? data.appointments : Array.from({ length: days }, (_, i) => sampleSchedule(addDays(from, i))).flat();
    return list.map(norm);
  }, [data, ymd(from), days]);
  const providers = React.useMemo(() => {
    const m = new Map<string, string>(); for (const a of appts) m.set(a.provider_id || 'none', a.provider_name || 'Provider'); return [...m.entries()];
  }, [appts]);
  const shown = appts.filter((a) => provider === 'all' || (a.provider_id || 'none') === provider);
  const dayList = shown.filter((a) => keyOf(a.start_time) === ymd(day));
  const inView = mode === 'week' ? shown : mode === 'month' ? shown.filter((a) => fromKey(keyOf(a.start_time)).getMonth() === day.getMonth()) : dayList;
  const active = inView.filter((a) => a.status !== 'cancelled');

  const move = (dir: number) => setDay(mode === 'month' ? new Date(day.getFullYear(), day.getMonth() + dir, 1) : addDays(day, dir * (mode === 'week' ? 7 : 1)));
  const title = mode === 'week' ? `Week of ${from.toLocaleDateString([], { month: 'short', day: 'numeric' })}`
    : mode === 'month' ? day.toLocaleDateString([], { month: 'long', year: 'numeric' })
    : day.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
  const label = mode === 'week' ? 'Visits this week' : mode === 'month' ? 'Visits this month' : 'Visits on this day';
  const list: ListProps = { fmtT, ai: aiName, sel, onPick: setSel };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex-none space-y-4 border-b px-4 py-4 md:px-6">
        <div className="flex flex-wrap items-center gap-2">
          <HeadIcon><CalendarCheck /></HeadIcon>
          <div>
            <div className="flex items-center gap-2"><h1 className="text-[22px] font-bold tracking-tight">Appointments</h1>{demo && <DemoTag />}{data?.connected && data.source !== 'live' && <DemoTag>Test schedule</DemoTag>}</div>
            <p className="text-[13px] text-muted-foreground">
              {!data ? 'Loading the schedule…' : demo ? 'Sample schedule. Your real schedule shows here once your practice system is linked.' : data.source === 'live' ? 'Live from your practice system. Click a visit for details.' : 'Read through the practice system test connection. Click a visit for details.'}
              {data?.connected && tz ? ` Times in ${tz.replace(/^.*\//, '').replace(/_/g, ' ')} time.` : ''}
            </p>
          </div>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <Select value={provider} onValueChange={setProvider}>
              <SelectTrigger size="sm" className="h-8 min-w-[160px]" aria-label="Provider"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="all">All providers</SelectItem>{providers.map(([id, n]) => <SelectItem key={id} value={id}>{n}</SelectItem>)}</SelectContent>
            </Select>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Stat icon={<CalendarCheck />} tone="blue" label={label} n={active.length} />
          <Stat icon={<CheckCircle2 />} tone="green" label="Confirmed" n={active.filter((a) => ['confirmed', 'checked_in', 'completed'].includes(a.status)).length} />
          <Stat icon={<Bot />} tone="violet" label={`Booked by ${aiName}`} n={active.filter((a) => a.booked_by === 'ai').length} />
          <Stat icon={<UserPlus />} tone="teal" label="New patients" n={active.filter((a) => a.is_new_patient).length} />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1">
            <Button variant="outline" size="icon" className="size-8" aria-label="Back" onClick={() => move(-1)}><ChevronLeft /></Button>
            <Button variant="outline" size="sm" onClick={() => { const d = new Date(); d.setHours(0, 0, 0, 0); setDay(d); }}>Today</Button>
            <Button variant="outline" size="icon" className="size-8" aria-label="Forward" onClick={() => move(1)}><ChevronRight /></Button>
          </div>
          <div className="text-[16px] font-semibold">{title}</div>
          <ToggleGroup type="single" variant="outline" size="sm" className="ml-auto flex-wrap" value={mode} onValueChange={(v) => v && setMode(v as Mode)}>
            {MODES.map(([v, n]) => <ToggleGroupItem key={v} value={v} className="px-3">{n}</ToggleGroupItem>)}
          </ToggleGroup>
        </div>
        {data?.connected && !!data.names_pending && <p className="text-[12px] text-muted-foreground">Some patient names are still loading from the practice system. They fill in as you browse.</p>}
      </div>

      {err && <div className="m-4 rounded-xl bg-amber-soft px-4 py-3 text-[13px] text-amber">Could not reach the practice system. Try again in a minute.</div>}
      <div className="min-h-0 flex-1 overflow-auto px-4 py-4 md:px-6">
        {!data ? <Skeleton className="h-[420px] w-full" />
          : mode === 'week' ? <Week from={from} appts={shown} keyOf={keyOf} {...list} />
          : mode === 'month' ? <Month start={monthStart} from={from} appts={shown} keyOf={keyOf} fmtT={fmtT} onDay={(d) => { setDay(d); setMode('day'); }} onPick={setSel} />
          : mode === 'day' ? <DayList appts={dayList} {...list} />
          : <Columns appts={dayList} by={mode} {...list} />}
      </div>
      <Sheet open={!!sel} onOpenChange={(o) => { if (!o) setSel(null); }}>
        <SheetContent side="right" className="w-full gap-0 overflow-y-auto p-0 sm:max-w-[440px]">
          <SheetTitle className="sr-only">Appointment details</SheetTitle>
          {sel && <Detail a={sel} ai={aiName} fmtT={fmtT} demo={demo} tz={tz} />}
        </SheetContent>
      </Sheet>
    </div>
  );
}

function Stat({ icon, tone, label, n }: { icon: React.ReactNode; tone: 'blue' | 'green' | 'violet' | 'teal'; label: string; n: number }) {
  return <div className="flex items-center gap-3 rounded-xl bg-tile p-3"><IconChip tone={tone}>{icon}</IconChip><div><div className="text-[22px] font-bold leading-none tabular">{n}</div><div className="mt-1 text-[12px] text-muted-foreground">{label}</div></div></div>;
}

const bookedBy = (a: Appt, ai: string) => (a.booked_by === 'ai' ? ai : 'Office');

function Card({ a, fmtT, ai, active, onPick }: { a: Appt; fmtT: (s: string) => string; ai: string; active: boolean; onPick: (a: Appt) => void }) {
  const st = STATUS[a.status]; const off = a.status === 'cancelled';
  return (
    <button onClick={() => onPick(a)}
      className={cn('w-full rounded-xl border bg-surface px-3 py-2.5 text-left shadow-sm transition hover:border-brand/50 hover:shadow-md focus-visible:outline-2 focus-visible:outline-brand',
        active && 'border-brand ring-1 ring-brand', off && 'opacity-55')}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[14px] font-semibold tabular">{fmtT(a.start_time)}</span>
        <Pill tone={st.tone}>{st.label}</Pill>
      </div>
      <div className="mt-0.5 flex items-center gap-1 text-[14px] font-medium">
        {a.booked_by === 'ai' && <Sparkles className="size-3.5 flex-none text-violet" />}
        <span className="truncate">{a.patient_name || 'Patient'}</span>
      </div>
      <div className="truncate text-[12.5px] text-muted-foreground">{[a.kind || 'Visit', a.operatory_name].filter(Boolean).join(' · ')}</div>
      <div className="truncate text-[12.5px] text-muted-foreground">Booked by {bookedBy(a, ai)}</div>
    </button>
  );
}

type ListProps = { fmtT: (s: string) => string; ai: string; sel: Appt | null; onPick: (a: Appt) => void };

function Col({ head, appts, fmtT, ai, sel, onPick }: { head: React.ReactNode; appts: Appt[] } & ListProps) {
  return (
    <div className="min-w-0">
      <div className="mb-2 text-[12px] font-semibold uppercase text-muted-foreground">{head} <span className="font-normal">({appts.filter((a) => a.status !== 'cancelled').length})</span></div>
      <div className="space-y-2">
        {appts.map((a) => <Card key={a.id} a={a} fmtT={fmtT} ai={ai} active={sel?.id === a.id} onPick={onPick} />)}
        {!appts.length && <div className="rounded-xl border border-dashed px-3 py-6 text-center text-[12.5px] text-muted-foreground">No visits</div>}
      </div>
    </div>
  );
}

function Week({ from, appts, keyOf, ...p }: { from: Date; appts: Appt[]; keyOf: (s: string) => string } & ListProps) {
  const all = Array.from({ length: 7 }, (_, i) => addDays(from, i));
  const days = all.filter((d, i) => i < 5 || appts.some((a) => keyOf(a.start_time) === ymd(d)));
  const today = ymd(new Date());
  return (
    <div className="grid gap-3" style={{ gridTemplateColumns: `repeat(${days.length}, minmax(190px, 1fr))`, minWidth: days.length * 200 }}>
      {days.map((d) => (
        <Col key={ymd(d)} {...p} appts={appts.filter((a) => keyOf(a.start_time) === ymd(d))}
          head={<span className={cn(ymd(d) === today && 'text-brand')}>{d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}</span>} />
      ))}
    </div>
  );
}

function DayList({ appts, fmtT, ai, sel, onPick }: { appts: Appt[] } & ListProps) {
  if (!appts.length) return <div className="grid h-60 place-items-center text-muted-foreground">No visits on this day.</div>;
  return <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">{appts.map((a) => <Card key={a.id} a={a} fmtT={fmtT} ai={ai} active={sel?.id === a.id} onPick={onPick} />)}</div>;
}

function Columns({ appts, by, ...p }: { appts: Appt[]; by: 'provider' | 'location' | 'operatory' } & ListProps) {
  const key = (a: Appt) => (by === 'provider' ? a.provider_name || 'Provider' : by === 'operatory' ? a.operatory_name || 'No chair' : a.location_name || 'This office');
  const groups = [...new Set(appts.map(key))].sort();
  if (!groups.length) return <div className="grid h-60 place-items-center text-muted-foreground">No visits on this day.</div>;
  return (
    <div className="grid gap-3" style={{ gridTemplateColumns: `repeat(${groups.length}, minmax(200px, 1fr))`, minWidth: groups.length * 210 }}>
      {groups.map((g) => <Col key={g} {...p} head={g} appts={appts.filter((a) => key(a) === g)} />)}
    </div>
  );
}

function Month({ start, from, appts, keyOf, fmtT, onDay, onPick }: { start: Date; from: Date; appts: Appt[]; keyOf: (s: string) => string; fmtT: (s: string) => string; onDay: (d: Date) => void; onPick: (a: Appt) => void }) {
  const cells = Array.from({ length: 42 }, (_, i) => addDays(from, i));
  const today = ymd(new Date());
  return (
    <div className="min-w-[720px] overflow-hidden rounded-xl border">
      <div className="grid grid-cols-7 border-b bg-tile">{['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => <div key={d} className="px-2 py-1.5 text-[12px] font-semibold text-muted-foreground">{d}</div>)}</div>
      <div className="grid grid-cols-7">
        {cells.map((d) => {
          const list = appts.filter((a) => keyOf(a.start_time) === ymd(d));
          const out = d.getMonth() !== start.getMonth();
          return (
            <div key={ymd(d)} className={cn('min-h-[112px] border-b border-r p-1.5', out && 'bg-tile/60 text-muted-foreground')}>
              <button onClick={() => onDay(d)} className={cn('mb-1 rounded px-1 text-[12px] font-semibold hover:bg-sel', ymd(d) === today && 'bg-brand text-white hover:bg-brand')}>{d.getDate()}</button>
              {list.slice(0, 3).map((a) => (
                <button key={a.id} onClick={() => onPick(a)} className={cn('block w-full truncate rounded px-1 py-0.5 text-left text-[11.5px] hover:bg-sel', a.status === 'cancelled' && 'line-through opacity-60')}>
                  <span className="tabular text-muted-foreground">{fmtT(a.start_time).replace(':00', '')}</span> {a.patient_name || a.kind || 'Visit'}
                </button>
              ))}
              {list.length > 3 && <button onClick={() => onDay(d)} className="px-1 text-[11.5px] text-brand hover:underline">+{list.length - 3} more</button>}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function Row({ k, v }: { k: string; v: React.ReactNode }) {
  if (v == null || v === '') return null;
  return <div className="grid grid-cols-[110px_1fr] gap-3 border-b py-2.5 text-[13.5px] last:border-0"><span className="text-muted-foreground">{k}</span><span className="min-w-0 break-words">{v}</span></div>;
}

function Detail({ a, ai, fmtT, demo, tz }: { a: Appt; ai: string; fmtT: (s: string) => string; demo: boolean; tz?: string }) {
  const st = STATUS[a.status];
  const date = new Date(a.start_time).toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric', timeZone: tz });
  const mins = Math.round((Date.parse(a.end_time) - Date.parse(a.start_time)) / 60000);
  const when = (iso?: string | null) => (iso ? new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: tz }) : null);
  return (
    <div className="p-5">
      <div className="flex flex-wrap items-center gap-2"><Pill tone={st.tone}>{st.label}</Pill>{a.is_new_patient && <Pill tone="blue">New patient</Pill>}{demo && <DemoTag />}</div>
      <h2 className="mt-2 text-[20px] font-bold tracking-tight">{a.patient_name || 'Patient'}</h2>
      <p className="text-[14px] text-muted-foreground">{date}, {fmtT(a.start_time)} to {fmtT(a.end_time)}{mins > 0 ? ` (${mins} min)` : ''}</p>
      <div className="mt-4 rounded-xl border px-3">
        <Row k="Visit type" v={a.kind || 'Visit'} />
        <Row k="Provider" v={a.provider_name} />
        <Row k="Chair" v={a.operatory_name} />
        <Row k="Location" v={a.location_name} />
        <Row k="Booked by" v={a.booked_by === 'ai' ? <span className="inline-flex items-center gap-1 text-violet"><Sparkles className="size-3.5" />{ai} (AI receptionist)</span> : 'Office'} />
        <Row k="Booked on" v={when(a.created_at)} />
        <Row k="Confirmed" v={a.confirmed_at ? when(a.confirmed_at) : a.status === 'scheduled' ? 'Not yet' : null} />
        <Row k="Cancelled" v={when(a.cancelled_at)} />
        <Row k="Note" v={a.note} />
        <Row k="Patient ID" v={a.patient_id ? `${a.patient_id} (practice system)` : null} />
      </div>
      {a.call_id && (
        <Button asChild variant="outline" size="sm" className="mt-4"><a href={`#calls/${a.call_id}`}><ExternalLink /> Open the call {ai} booked this on</a></Button>
      )}
    </div>
  );
}
