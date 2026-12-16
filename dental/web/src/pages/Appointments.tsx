import * as React from 'react';
import { Bot, CalendarCheck, CheckCircle2, ChevronLeft, ChevronRight, Sparkles, UserPlus } from 'lucide-react';
import { api, type ScheduleAppt, type Schedule } from '@/lib/api';
import { useApp } from '@/lib/store';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Skeleton } from '@/components/ui/skeleton';
import { DemoTag, HeadIcon, IconChip } from '@/components/dash';
import { sampleSchedule } from '@/lib/sample';
import { cn } from '@/lib/utils';

const START = 7; const END = 19; const PX = 56; // hours shown, pixels per hour
const ymd = (d: Date) => d.toLocaleDateString('en-CA');
const addDays = (d: Date, n: number) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const monday = (d: Date) => addDays(d, -((d.getDay() + 6) % 7));
const fmtT = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

/**
 * The office schedule as a calendar. Reads the practice system live (GET /api/schedule → NexHealth) when the office
 * is linked; until then shows a made-up schedule with a Demo tag so the layout can be judged.
 */
export function AppointmentsPage() {
  const { office, aiName } = useApp();
  const [mode, setMode] = React.useState<'day' | 'week'>('day');
  const [day, setDay] = React.useState(() => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; });
  const [provider, setProvider] = React.useState('all');
  const [data, setData] = React.useState<Schedule | null>(null);
  const [err, setErr] = React.useState(false);
  const [sel, setSel] = React.useState<ScheduleAppt | null>(null);
  const from = mode === 'week' ? monday(day) : day;
  const days = mode === 'week' ? 7 : 1;

  React.useEffect(() => {
    setData(null); setErr(false); setSel(null);
    api.schedule(office.id, ymd(from), days).then(setData).catch(() => setErr(true));
  }, [office.id, ymd(from), days]);

  const demo = data ? !data.connected : false;
  const appts: ScheduleAppt[] = React.useMemo(() => {
    if (!data) return [];
    if (data.connected) return data.appointments;
    return Array.from({ length: days }, (_, i) => sampleSchedule(addDays(from, i))).flat();
  }, [data, ymd(from), days]);
  const providers = React.useMemo(() => {
    const m = new Map<string, string>(); for (const a of appts) m.set(a.provider_id || 'none', a.provider_name || 'Provider'); return [...m.entries()];
  }, [appts]);
  const shown = appts.filter((a) => provider === 'all' || (a.provider_id || 'none') === provider);
  const today = shown.filter((a) => ymd(new Date(a.start_time)) === ymd(day));
  const stats = mode === 'day' ? today : shown;

  const title = mode === 'day' ? day.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })
    : `${from.toLocaleDateString([], { month: 'short', day: 'numeric' })} to ${addDays(from, 6).toLocaleDateString([], { month: 'short', day: 'numeric' })}`;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex-none space-y-4 border-b px-4 py-4 md:px-6">
        <div className="flex flex-wrap items-center gap-2">
          <HeadIcon><CalendarCheck /></HeadIcon>
          <div>
            <div className="flex items-center gap-2"><h1 className="text-[22px] font-bold tracking-tight">Appointments</h1>{demo && <DemoTag />}{data?.connected && data.source !== 'live' && <DemoTag>Test schedule</DemoTag>}</div>
            <p className="text-[13px] text-muted-foreground">
              {!data ? 'Loading the schedule…' : demo ? 'Sample schedule. Your real schedule shows here once your practice system is linked.' : data.source === 'live' ? 'Live from your practice system. It refreshes every 10 to 15 minutes on its side.' : 'Read through the practice system test connection.'}
            </p>
          </div>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <ToggleGroup type="single" variant="outline" size="sm" value={mode} onValueChange={(v) => v && setMode(v as typeof mode)}>
              <ToggleGroupItem value="day" className="px-3">Day</ToggleGroupItem><ToggleGroupItem value="week" className="px-3">Week</ToggleGroupItem>
            </ToggleGroup>
            <div className="flex items-center gap-1">
              <Button variant="outline" size="icon" className="size-8" aria-label="Back" onClick={() => setDay(addDays(day, -days))}><ChevronLeft /></Button>
              <Button variant="outline" size="sm" onClick={() => { const d = new Date(); d.setHours(0, 0, 0, 0); setDay(d); }}>Today</Button>
              <Button variant="outline" size="icon" className="size-8" aria-label="Forward" onClick={() => setDay(addDays(day, days))}><ChevronRight /></Button>
            </div>
            <Select value={provider} onValueChange={setProvider}>
              <SelectTrigger size="sm" className="h-8 min-w-[160px]" aria-label="Provider"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="all">All providers</SelectItem>{providers.map(([id, n]) => <SelectItem key={id} value={id}>{n}</SelectItem>)}</SelectContent>
            </Select>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Stat icon={<CalendarCheck />} tone="blue" label={mode === 'day' ? 'Visits on this day' : 'Visits this week'} n={stats.length} />
          <Stat icon={<CheckCircle2 />} tone="green" label="Confirmed" n={stats.filter((a) => a.confirmed).length} />
          <Stat icon={<Bot />} tone="violet" label={`Booked by ${aiName}`} n={stats.filter((a) => a.booked_by_ai).length} />
          <Stat icon={<UserPlus />} tone="teal" label="New patients" n={stats.filter((a) => a.is_new_patient).length} />
        </div>
        <div className="text-[15px] font-semibold">{title}</div>
      </div>

      {err && <div className="m-4 rounded-xl bg-amber-soft px-4 py-3 text-[13px] text-amber">Could not reach the practice system. Try again in a minute.</div>}
      <div className="min-h-0 flex-1 overflow-auto">
        {!data ? <div className="p-6"><Skeleton className="h-[420px] w-full" /></div>
          : mode === 'day' ? <DayGrid appts={today} cols={provider === 'all' ? providers : providers.filter(([id]) => id === provider)} onPick={setSel} sel={sel} />
          : <WeekGrid from={from} appts={shown} onPick={setSel} sel={sel} />}
      </div>
      {sel && <Detail a={sel} ai={aiName} onClose={() => setSel(null)} demo={demo} />}
    </div>
  );
}

function Stat({ icon, tone, label, n }: { icon: React.ReactNode; tone: 'blue' | 'green' | 'violet' | 'teal'; label: string; n: number }) {
  return <div className="flex items-center gap-3 rounded-xl bg-tile p-3"><IconChip tone={tone}>{icon}</IconChip><div><div className="text-[22px] font-bold leading-none tabular">{n}</div><div className="mt-1 text-[12px] text-muted-foreground">{label}</div></div></div>;
}

function Hours() {
  return (
    <div className="relative w-14 flex-none border-r" style={{ height: (END - START) * PX }}>
      {Array.from({ length: END - START }, (_, i) => <div key={i} className="absolute right-2 -translate-y-1/2 text-[11px] text-faint" style={{ top: i * PX }}>{i ? new Date(2000, 0, 1, START + i).toLocaleTimeString([], { hour: 'numeric' }) : ''}</div>)}
    </div>
  );
}
function Lines() {
  return <>{Array.from({ length: END - START }, (_, i) => <div key={i} className="absolute inset-x-0 border-t border-dashed" style={{ top: i * PX }} />)}</>;
}
function place(a: ScheduleAppt) {
  const s = new Date(a.start_time); const e = new Date(a.end_time);
  const top = ((s.getHours() + s.getMinutes() / 60) - START) * PX; const h = Math.max(22, ((e.getTime() - s.getTime()) / 3600000) * PX - 3);
  return { top, height: h };
}
function Block({ a, onPick, active, compact }: { a: ScheduleAppt; onPick: (a: ScheduleAppt) => void; active: boolean; compact?: boolean }) {
  const p = place(a);
  return (
    <button onClick={() => onPick(a)} style={{ top: p.top, height: p.height }}
      className={cn('absolute inset-x-1 overflow-hidden rounded-md border-l-[3px] px-2 py-1 text-left text-[12px] leading-tight shadow-sm transition-shadow hover:shadow-md',
        a.booked_by_ai ? 'border-l-violet bg-violet-soft' : a.is_new_patient ? 'border-l-teal bg-teal-soft' : 'border-l-brand bg-blue-soft', active && 'ring-2 ring-brand')}>
      <div className="flex items-center gap-1 font-semibold">{a.booked_by_ai && <Sparkles className="size-3 flex-none text-violet" />}<span className="truncate">{a.patient_name || a.kind || 'Visit'}</span>
        {(compact || p.height < 40) && <span className="ml-auto flex-none font-normal text-muted-foreground">{fmtT(a.start_time)}</span>}</div>
      {!compact && p.height >= 40 && <div className="truncate text-muted-foreground">{fmtT(a.start_time)} · {a.kind || 'Visit'}</div>}
      {!compact && p.height > 52 && <div className="mt-0.5 truncate text-[11px] text-muted-foreground">{a.no_show ? 'No-show' : a.confirmed ? 'Confirmed' : 'Not confirmed yet'}</div>}
    </button>
  );
}

function DayGrid({ appts, cols, onPick, sel }: { appts: ScheduleAppt[]; cols: [string, string][]; onPick: (a: ScheduleAppt) => void; sel: ScheduleAppt | null }) {
  const columns = cols.length ? cols : [['none', 'Schedule'] as [string, string]];
  if (!appts.length) return <div className="grid h-60 place-items-center text-muted-foreground">No visits on this day.</div>;
  return (
    <div className="min-w-[640px] px-4 pb-6 md:px-6">
      <div className="sticky top-0 z-10 flex border-b bg-surface pl-14">{columns.map(([id, n]) => <div key={id} className="flex-1 px-2 py-2 text-[13px] font-semibold">{n}<span className="ml-1.5 text-xs font-normal text-muted-foreground">{appts.filter((a) => (a.provider_id || 'none') === id).length}</span></div>)}</div>
      <div className="flex">
        <Hours />
        {columns.map(([id]) => (
          <div key={id} className="relative flex-1 border-r" style={{ height: (END - START) * PX }}>
            <Lines />
            {appts.filter((a) => (a.provider_id || 'none') === id).map((a) => <Block key={a.id} a={a} onPick={onPick} active={sel?.id === a.id} />)}
          </div>
        ))}
      </div>
    </div>
  );
}

function WeekGrid({ from, appts, onPick, sel }: { from: Date; appts: ScheduleAppt[]; onPick: (a: ScheduleAppt) => void; sel: ScheduleAppt | null }) {
  const daysList = Array.from({ length: 7 }, (_, i) => addDays(from, i));
  const todayKey = ymd(new Date());
  return (
    <div className="min-w-[860px] px-4 pb-6 md:px-6">
      <div className="sticky top-0 z-10 flex border-b bg-surface pl-14">
        {daysList.map((d) => <div key={ymd(d)} className={cn('flex-1 px-2 py-2 text-[13px] font-semibold', ymd(d) === todayKey && 'text-brand')}>{d.toLocaleDateString([], { weekday: 'short', day: 'numeric' })}<span className="ml-1.5 text-xs font-normal text-muted-foreground">{appts.filter((a) => ymd(new Date(a.start_time)) === ymd(d)).length}</span></div>)}
      </div>
      <div className="flex">
        <Hours />
        {daysList.map((d) => (
          <div key={ymd(d)} className="relative flex-1 border-r" style={{ height: (END - START) * PX }}>
            <Lines />
            {appts.filter((a) => ymd(new Date(a.start_time)) === ymd(d)).map((a) => {
              // Overlapping visits (several providers) share the column side by side.
              const same = appts.filter((b) => ymd(new Date(b.start_time)) === ymd(d) && b.start_time < a.end_time && a.start_time < b.end_time);
              const i = same.indexOf(a); const w = 100 / same.length;
              return <div key={a.id} className="absolute inset-y-0" style={{ left: `${i * w}%`, width: `${w}%` }}><Block a={a} onPick={onPick} active={sel?.id === a.id} compact={same.length > 1} /></div>;
            })}
          </div>
        ))}
      </div>
    </div>
  );
}

function Detail({ a, ai, onClose, demo }: { a: ScheduleAppt; ai: string; onClose: () => void; demo: boolean }) {
  return (
    <div className="flex-none border-t bg-tile px-4 py-3 md:px-6">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-1 text-[13px]">
        <span className="text-[15px] font-semibold">{a.patient_name || 'Patient'}</span>
        <span>{new Date(a.start_time).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}, {fmtT(a.start_time)} to {fmtT(a.end_time)}</span>
        <span>{a.kind || 'Visit'}</span>
        {a.provider_name && <span className="text-muted-foreground">{a.provider_name}{a.operatory_id ? ` · ${a.operatory_id}` : ''}</span>}
        <span className={a.no_show ? 'text-red' : a.confirmed ? 'text-green' : 'text-amber'}>{a.no_show ? 'No-show' : a.confirmed ? 'Confirmed' : 'Not confirmed yet'}</span>
        {a.is_new_patient && <span className="text-teal">New patient</span>}
        {a.booked_by_ai && <span className="inline-flex items-center gap-1 text-violet"><Sparkles className="size-3.5" />Booked by {ai}</span>}
        {demo && <DemoTag />}
        <button onClick={onClose} className="ml-auto text-muted-foreground hover:text-foreground">Close</button>
      </div>
    </div>
  );
}
