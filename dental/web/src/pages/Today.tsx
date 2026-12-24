import { whilePaused } from '@/lib/calls';
import * as React from 'react';
import { Bar, BarChart, CartesianGrid, Cell, Pie, PieChart, XAxis, YAxis } from 'recharts';
import {
  AlertTriangle, ArrowRight, CalendarCheck, CalendarClock, CalendarX, CheckCircle2, DollarSign, Headset, PhoneIncoming, PhoneOff, PhoneForwarded, Siren, UserCheck
} from 'lucide-react';
import { api, type CallRow, type Overview, type Totals } from '@/lib/api';
import { useApp, RANGE_LABEL, type View } from '@/lib/store';
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from '@/components/ui/chart';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Skeleton } from '@/components/ui/skeleton';
import { Empty, Initials, Pill } from '@/components/bits';
import { BarRow, Card, Delta, IconChip, Spark, TOPIC_LABEL, hourLabel, money, pct, spanText, type ChipTone } from '@/components/dash';
import { ago, callerName, fmtTime, isOpen, isUrgent, kindOf, reasonText, dayLabel } from '@/lib/format';
import { cn } from '@/lib/utils';
import { officePerms } from '@/lib/team-api';

function hello() {
  const h = new Date().getHours();
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

/** The Command Center: how the office is doing right now, from the office's real calls. */
export function TodayPage({ go }: { go: (v: View, id?: string | null) => void }) {
  const { office, calls, callsLoaded, aiName, range, me, pause } = useApp();
  const [o, setO] = React.useState<Overview | null>(null);
  const [err, setErr] = React.useState(false);
  // Reports and performance numbers need "See reports and performance numbers" (off for front desk by default).
  const insights = me.is_admin || officePerms(office).has('view_insights');

  React.useEffect(() => {
    setO(null); setErr(false);
    if (!insights) return;
    const load = () => api.overview(office.id, range).then((r) => { setO(r); setErr(false); }).catch(() => setErr(true));
    load();
    const t = setInterval(() => { if (document.visibilityState === 'visible') load(); }, 60000);
    return () => clearInterval(t);
  }, [office.id, range, insights]);

  const open = React.useMemo(() => calls.filter(isOpen).sort((a, b) => Number(isUrgent(b)) - Number(isUrgent(a)) || b.started_at.localeCompare(a.started_at)), [calls]);
  const urgent = open.filter(isUrgent);
  const mine = open.filter((c) => c.assigned_to === me.email);

  return (
    <div className="mx-auto max-w-[1400px] space-y-4 px-4 py-5 md:px-6">
      {/* Welcome card */}
      <section className="hero-navy overflow-hidden rounded-2xl p-5 text-white shadow-card md:p-7">
        <div className="flex flex-col gap-5 lg:flex-row lg:items-center">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 text-[11.5px] font-semibold uppercase tracking-[0.12em] text-white/75"><i className={!pause ? 'size-2 rounded-full bg-white/40' : pause.paused || pause.unsure ? 'size-2 rounded-full bg-[#fbbf24]' : 'pulse-dot size-2 rounded-full bg-[#4ade80]'} />{!pause || pause.unsure ? 'Checking who answers calls' : pause?.paused ? `${aiName} is paused` : `${aiName} is answering calls`}</div>
            <h2 className="mt-2 text-[26px] font-bold leading-tight tracking-tight md:text-[30px]">{hello()}</h2>
            <p className="mt-1 text-[15px] font-semibold text-white/90">{office.name} at a glance</p>
            <p className="mt-1 max-w-[520px] text-[13px] text-white/70">
              {!insights ? 'What needs the team now.' : <>How the office is doing. {o ? <>Showing {spanText(o)}, compared with the period before.</> : RANGE_LABEL[range] + '.'}</>}
            </p>
          </div>
          <div className="grid grid-cols-3 gap-2.5 lg:w-[480px]">
            <HeroCount n={callsLoaded ? open.length : null} label="Need a call back" icon={<PhoneIncoming />} onClick={() => go('calls', open[0]?.id)} />
            <HeroCount n={callsLoaded ? urgent.length : null} label="Urgent" icon={<Siren />} onClick={() => go('calls', urgent[0]?.id)} warn={urgent.length > 0} />
            <HeroCount n={callsLoaded ? mine.length : null} label="Assigned to you" icon={<UserCheck />} onClick={() => go('calls', mine[0]?.id)} />
          </div>
        </div>
      </section>

      {insights && err && <div className="rounded-xl bg-amber-soft px-4 py-3 text-[13px] text-amber">Could not load the numbers. They will try again in a minute.</div>}

      {/* Eight numbers */}
      {insights && <div className="grid grid-cols-2 gap-3 md:gap-4 xl:grid-cols-4">
        {TILES.map((t) => <Tile key={t.key} t={t} o={o} aiName={aiName} />)}
      </div>}

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_360px]">
        <div className="min-w-0 space-y-4">
          <NeedsYou open={open} go={go} loaded={callsLoaded} values={o?.values} />
          {insights && <><div className="grid gap-4 lg:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
            <CallsByHour o={o} aiName={aiName} />
            <Resolution o={o} aiName={aiName} />
          </div>
          <div className="grid gap-4 lg:grid-cols-3">
            <Visits o={o} />
            <Topics o={o} />
            <Value o={o} aiName={aiName} />
          </div></>}
        </div>
        <LiveFeed calls={calls} loaded={callsLoaded} go={go} aiName={aiName} />
      </div>
      {insights && <p className="pb-4 text-xs text-faint">Dollar amounts are estimates from your visit values in Settings, not collected revenue or your practice system's production numbers.</p>}
    </div>
  );
}

function HeroCount({ n, label, icon, onClick, warn }: { n: number | null; label: string; icon: React.ReactNode; onClick: () => void; warn?: boolean }) {
  return (
    <button onClick={onClick} disabled={!n} className={cn('group flex flex-col gap-2 rounded-xl border border-white/15 bg-white/[0.07] p-3 text-left transition-colors enabled:hover:bg-white/[0.13] disabled:cursor-default',
      warn && 'border-[#fca5a5]/50 bg-[#fca5a5]/10')}>
      <span className={cn('text-white/70 [&_svg]:size-4', warn && 'text-[#fca5a5]')}>{icon}</span>
      <span className="text-[28px] font-bold leading-none tabular">{n == null ? '–' : n}</span>
      <span className="flex items-center gap-1 text-[12px] text-white/75">{label}{!!n && <ArrowRight className="size-3 opacity-0 transition-opacity group-hover:opacity-100" />}</span>
    </button>
  );
}

type TileDef = { key: keyof Totals; label: (ai: string) => string; icon: React.ReactNode; tone: ChipTone; goodUp?: boolean; money?: boolean; color: string };
const TILES: TileDef[] = [
  { key: 'calls', label: () => 'Total calls', icon: <PhoneIncoming />, tone: 'blue', color: 'var(--chart-1)' },
  { key: 'answered_by_ai', label: (ai) => `Answered by ${ai}`, icon: <Headset />, tone: 'violet', color: 'var(--chart-4)' },
  { key: 'to_team', label: () => 'Passed to your team', icon: <PhoneForwarded />, tone: 'teal', color: 'var(--chart-2)' },
  { key: 'hung_up', label: () => 'Hung up early', icon: <PhoneOff />, tone: 'rose', goodUp: false, color: 'var(--rose)' },
  { key: 'booked', label: () => 'Visits booked', icon: <CalendarCheck />, tone: 'green', color: 'var(--green)' },
  { key: 'moved', label: () => 'Visits moved', icon: <CalendarClock />, tone: 'blue', color: 'var(--chart-1)' },
  { key: 'cancelled', label: () => 'Visits cancelled', icon: <CalendarX />, tone: 'amber', goodUp: false, color: 'var(--chart-3)' },
  { key: 'value', label: () => 'Estimated value booked', icon: <DollarSign />, tone: 'green', money: true, color: 'var(--green)' }
];

function Tile({ t, o, aiName }: { t: TileDef; o: Overview | null; aiName: string }) {
  return (
    <div className="flex flex-col rounded-xl bg-surface p-4 shadow-card">
      <div className="flex items-center gap-2.5">
        <IconChip tone={t.tone}>{t.icon}</IconChip>
        <span className="text-[13px] font-medium text-muted-foreground">{t.label(aiName)}</span>
      </div>
      <div className="mt-3 flex items-end justify-between gap-3">
        <div className="min-w-0">
          {o ? <div className="text-[28px] font-bold leading-none tracking-tight tabular">{t.money ? money(o.now[t.key]) : o.now[t.key]}</div> : <Skeleton className="h-7 w-16" />}
          <div className="mt-2 min-h-5">{o && <Delta now={o.now[t.key]} prev={o.prev[t.key]} goodUp={t.goodUp !== false} money={t.money} />}</div>
        </div>
        <div className="w-[42%] max-w-[120px]">{o && <Spark data={o.series[t.key]} tone={t.color} />}</div>
      </div>
    </div>
  );
}

/** Urgent calls first, then call-backs: what still needs a person. */
function NeedsYou({ open, go, loaded, values }: { open: CallRow[]; go: (v: View, id?: string | null) => void; loaded: boolean; values?: Record<string, number> }) {
  const waiting = open.reduce((s, c) => s + ((values || {})[kindOf(c)] || 0), 0);
  const urgent = open.filter(isUrgent).length;
  return (
    <Card title={<span className="flex items-center gap-2"><AlertTriangle className={cn('size-4', urgent ? 'text-red' : 'text-faint')} />Urgent calls and call-backs</span>}
      sub={!loaded ? 'Loading…' : open.length ? <>{urgent ? `${urgent} urgent, ` : ''}{open.length} waiting on your team{waiting ? <>, about <b className="text-foreground">{money(waiting)}</b> in visits</> : ''}.</> : 'Nothing is waiting on your team.'}
      action={open.length > 0 && <button onClick={() => go('calls', open[0].id)} className="inline-flex h-8 items-center gap-1 rounded-lg bg-primary px-3 text-[13px] font-medium text-primary-foreground hover:opacity-90">Start calling back <ArrowRight className="size-3.5" /></button>}>
      {loaded && !open.length && <Empty icon={<CheckCircle2 className="size-5" />} title="All caught up">No open urgent calls or call-backs.</Empty>}
      {open.length > 0 && (
        <div className="-mx-2 divide-y">
          {open.slice(0, 5).map((c) => (
            <button key={c.id} onClick={() => go('calls', c.id)} className="flex w-full items-center gap-3 rounded-lg px-2 py-2.5 text-left hover:bg-accent">
              <Initials name={callerName(c)} urgent={isUrgent(c)} />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2"><span className="truncate font-semibold">{callerName(c)}</span>{isUrgent(c) && <Pill tone="red">Urgent</Pill>}{c.assigned_to && <Pill outline>{c.assigned_to.split('@')[0]}</Pill>}</div>
                <div className="truncate text-[13px] text-muted-foreground">{reasonText(c)}</div>
              </div>
              <div className="hidden flex-none text-right text-xs text-muted-foreground sm:block">
                <div>{c.callback_count ? `${c.callback_count} ${c.callback_count === 1 ? 'try' : 'tries'} · last ${ago(c.last_callback_at!)}` : `Called ${ago(c.started_at)}`}</div>
                {!!values?.[kindOf(c)] && <div className="font-semibold text-foreground tabular">~{money(values[kindOf(c)])}</div>}
              </div>
            </button>
          ))}
          {open.length > 5 && <button onClick={() => go('calls')} className="w-full px-2 pt-2.5 text-left text-[13px] font-medium text-brand hover:underline">{open.length - 5} more in Calls</button>}
        </div>
      )}
    </Card>
  );
}

function CallsByHour({ o, aiName }: { o: Overview | null; aiName: string }) {
  const [by, setBy] = React.useState<'direction' | 'handler'>('direction');
  const cfg: ChartConfig = by === 'direction'
    ? { inbound: { label: 'Inbound', color: 'var(--chart-1)' }, outbound: { label: 'Outbound', color: 'var(--chart-2)' } }
    : { ai: { label: aiName, color: 'var(--chart-4)' }, team: { label: 'Your team', color: 'var(--chart-2)' }, hung_up: { label: 'Hung up', color: 'var(--chart-5)' } };
  const data = React.useMemo(() => {
    if (!o) return [];
    const used = o.by_hour.filter((h) => h.inbound + h.outbound > 0).map((h) => h.hour);
    const lo = Math.min(7, ...used); const hi = Math.max(20, ...used);
    return o.by_hour.filter((h) => h.hour >= lo && h.hour <= hi).map((h) => ({ ...h, label: hourLabel(h.hour) }));
  }, [o]);
  const busiest = data.reduce<{ label: string; n: number } | null>((b, h) => (h.inbound + h.outbound > (b?.n || 0) ? { label: h.label, n: h.inbound + h.outbound } : b), null);
  return (
    <Card title="Calls by hour" sub={o ? (busiest ? `Busiest hour: ${busiest.label} (${busiest.n} call${busiest.n === 1 ? '' : 's'}).` : 'No calls in this range.') : 'Calls by hour of the day.'}
      action={<ToggleGroup type="single" variant="outline" size="sm" value={by} onValueChange={(v) => v && setBy(v as typeof by)}>
        <ToggleGroupItem value="direction" className="px-2.5 text-xs">By direction</ToggleGroupItem><ToggleGroupItem value="handler" className="px-2.5 text-xs">By who handled</ToggleGroupItem>
      </ToggleGroup>}>
      {!o ? <Skeleton className="h-[220px] w-full" /> : (
        <ChartContainer config={cfg} className="aspect-auto h-[220px] w-full">
          <BarChart data={data} margin={{ left: -18, right: 4, top: 6 }}>
            <CartesianGrid vertical={false} strokeDasharray="3 3" />
            <XAxis dataKey="label" tickLine={false} axisLine={false} fontSize={11} interval={0} />
            <YAxis allowDecimals={false} tickLine={false} axisLine={false} fontSize={11} width={36} />
            <ChartTooltip content={<ChartTooltipContent />} />
            {Object.keys(cfg).map((k, i, arr) => <Bar key={k} dataKey={k} stackId="a" fill={`var(--color-${k})`} radius={i === arr.length - 1 ? [3, 3, 0, 0] : 0} isAnimationActive={false} />)}
          </BarChart>
        </ChartContainer>
      )}
      <Legend items={Object.values(cfg).map((c) => [String(c.label), String(c.color)])} />
    </Card>
  );
}

export function Legend({ items }: { items: [string, string][] }) {
  return <div className="mt-2 flex flex-wrap justify-center gap-x-4 gap-y-1 text-[12px] text-muted-foreground">{items.map(([l, c]) => <span key={l} className="inline-flex items-center gap-1.5"><i className="size-2.5 rounded-sm" style={{ background: c }} />{l}</span>)}</div>;
}

function Resolution({ o, aiName }: { o: Overview | null; aiName: string }) {
  const rows = o ? [
    { key: 'ai', label: `Handled by ${aiName}`, n: o.resolution.ai, color: 'var(--chart-4)' },
    { key: 'team', label: 'Your team took over', n: o.resolution.team, color: 'var(--chart-2)' },
    { key: 'open', label: 'Still needs a call back', n: o.resolution.needs_call_back, color: 'var(--chart-3)' },
    { key: 'hung', label: 'Hung up early', n: o.resolution.hung_up, color: 'var(--chart-5)' }
  ] : [];
  const total = rows.reduce((s, r) => s + r.n, 0);
  return (
    <Card title="How calls were resolved" sub={o ? (total ? `${pct(o.resolution.ai, total)}% needed nothing more from your team.` : 'No calls in this range.') : ' '}>
      {!o ? <Skeleton className="h-[220px] w-full" /> : (
        <div className="flex flex-col items-center gap-4 sm:flex-row lg:flex-col 2xl:flex-row">
          <div className="relative size-[150px] flex-none">
            <PieChart width={150} height={150}>
              <Pie data={total ? rows : [{ key: 'none', n: 1, color: 'var(--tile)' }]} dataKey="n" innerRadius={48} outerRadius={70} paddingAngle={total ? 2 : 0} stroke="none" isAnimationActive={false}>
                {(total ? rows : [{ color: 'var(--tile)' }]).map((r, i) => <Cell key={i} fill={r.color} />)}
              </Pie>
            </PieChart>
            <div className="pointer-events-none absolute inset-0 grid place-items-center text-center"><div><div className="text-[22px] font-bold leading-none tabular">{total}</div><div className="text-[11px] text-muted-foreground">calls</div></div></div>
          </div>
          <div className="w-full space-y-2">
            {rows.map((r) => (
              <div key={r.key} className="flex items-center gap-2 text-[13px]"><i className="size-2.5 flex-none rounded-full" style={{ background: r.color }} /><span className="flex-1">{r.label}</span><span className="font-semibold tabular">{r.n}</span></div>
            ))}
          </div>
        </div>
      )}
    </Card>
  );
}

function Visits({ o }: { o: Overview | null }) {
  const rows: [string, number, string][] = o ? [
    ['Booked', o.visits.booked, 'var(--green)'], ['Requests waiting for your team', o.visits.requested_open, 'var(--chart-3)'],
    ['Moved to a new time', o.visits.moved, 'var(--chart-1)'], ['Cancelled', o.visits.cancelled, 'var(--rose)']
  ] : [];
  const max = Math.max(1, ...rows.map((r) => r[1]));
  return (
    <Card title="Visits" sub={o ? `${o.visits.booked_by_ai} booked on the call, ${o.visits.booked_by_team} by your team after a call back.` : ' '}>
      {!o ? <Skeleton className="h-36 w-full" /> : <div className="space-y-3">{rows.map(([l, n, c]) => <BarRow key={l} label={l} n={n} max={max} tone={c} />)}</div>}
    </Card>
  );
}

function Topics({ o }: { o: Overview | null }) {
  const rows = o ? Object.entries(o.topics).sort((a, b) => b[1] - a[1]).slice(0, 6) : [];
  const max = Math.max(1, ...rows.map((r) => r[1]));
  return (
    <Card title="What patients called about" sub={o ? `${o.quality.new_patients} new patient call${o.quality.new_patients === 1 ? '' : 's'}, ${o.quality.after_hours} after hours.` : ' '}>
      {!o ? <Skeleton className="h-36 w-full" /> : rows.length ? <div className="space-y-3">{rows.map(([k, n]) => <BarRow key={k} label={TOPIC_LABEL[k] || k} n={n} max={max} tone={k === 'urgent' ? 'var(--red)' : 'var(--chart-1)'} />)}</div>
        : <p className="text-[13px] text-muted-foreground">No calls in this range.</p>}
    </Card>
  );
}

function Value({ o, aiName }: { o: Overview | null; aiName: string }) {
  const rows: [string, { n: number; value: number }][] = o ? [
    ['Booked after hours', o.value.after_hours], [`Booked by ${aiName} in office hours`, o.value.by_ava_open_hours],
    ['Booked by your team after a call back', o.value.by_team], ['Booked from outreach calls', o.value.from_outreach]
  ] : [];
  return (
    <Card title="Value of visits booked" sub="Estimated value only. Not collected revenue.">
      {!o ? <Skeleton className="h-36 w-full" /> : <>
        <div className="text-[28px] font-bold leading-none tracking-tight tabular">{money(o.value.total)}</div>
        <div className="mt-3 divide-y text-[13px]">
          {rows.map(([l, b]) => <div key={l} className="flex items-center justify-between gap-2 py-1.5"><span className="text-muted-foreground">{l} ({b.n})</span><span className="font-semibold tabular">{money(b.value)}</span></div>)}
          {o.value.waiting.n > 0 && <div className="flex items-center justify-between gap-2 py-1.5"><span className="text-amber">Still waiting on your team ({o.value.waiting.n})</span><span className="font-semibold tabular text-amber">{money(o.value.waiting.value)}</span></div>}
        </div>
      </>}
    </Card>
  );
}

/** What a call turned into, as a feed line. */
function event(c: CallRow, ai: string): { text: string; tone: 'green' | 'red' | 'amber' | 'blue' | 'grey' } {
  if (c.direction === 'sms') return { text: 'Text conversation', tone: 'blue' };
  if (isUrgent(c)) return { text: 'Urgent call flagged', tone: 'red' };
  if (c.outcome === 'booked') return { text: c.direction === 'outbound' ? 'Outreach call booked a visit' : 'New visit booked', tone: 'green' };
  if (c.follow_up_status === 'booked') return { text: 'Your team booked a visit', tone: 'green' };
  if (c.outcome === 'rescheduled') return { text: 'Visit moved', tone: 'blue' };
  if (c.outcome === 'cancelled') return { text: 'Visit cancelled', tone: 'amber' };
  if (c.outcome === 'transferred' || c.outcome === 'warm_transfer') return { text: 'Passed to your team', tone: 'blue' };
  if (whilePaused(c) && c.outcome === 'abandoned') return { text: 'Nobody picked up', tone: 'amber' };
  if (c.outcome === 'abandoned') return { text: 'Caller hung up early', tone: 'grey' };
  if (['requested', 'pending_confirmation', 'needs_review', 'callback_requested'].includes(c.outcome || '')) return { text: 'Visit request taken', tone: 'amber' };
  if (c.outcome === 'message_taken') return { text: 'Message taken for the team', tone: 'amber' };
  if (c.direction === 'outbound') return { text: 'Outreach call', tone: 'grey' };
  return { text: `${ai} answered a question`, tone: 'grey' };
}

/** What just happened, newest first, from the real call list (it refreshes every minute). */
function LiveFeed({ calls, loaded, go, aiName }: { calls: CallRow[]; loaded: boolean; go: (v: View, id?: string | null) => void; aiName: string }) {
  const list = calls.slice(0, 14);
  let lastDay = '';
  return (
    <Card className="xl:sticky xl:top-4 xl:self-start" title="Live activity" sub="Newest first. Updates every minute."
      action={<span className="inline-flex items-center gap-1.5 rounded-md bg-green-soft px-2 py-0.5 text-[11.5px] font-semibold text-green"><i className="pulse-dot size-1.5 rounded-full bg-green" />Live</span>}>
      {!loaded && <div className="space-y-3">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-10 w-full" />)}</div>}
      {loaded && !list.length && <p className="text-[13px] text-muted-foreground">No calls in the last 30 days.</p>}
      <ol>
        {list.map((c) => {
          const e = event(c, aiName); const d = dayLabel(c.started_at); const showDay = d !== lastDay; lastDay = d;
          return (
            <React.Fragment key={c.id}>
              {showDay && <li className="pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wide text-faint first:pt-0">{d}</li>}
              <li>
                <button onClick={() => go('calls', c.id)} className="flex w-full gap-3 rounded-lg py-2 pr-1 text-left hover:bg-accent">
                  <span className="w-[58px] flex-none pt-0.5 text-right text-[12px] text-muted-foreground tabular">{fmtTime(c.started_at)}</span>
                  <span className={cn('mt-1.5 size-2 flex-none rounded-full', { green: 'bg-green', red: 'bg-red', amber: 'bg-amber', blue: 'bg-blue', grey: 'bg-faint/50' }[e.tone])} />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[13px] font-semibold">{e.text}</span>
                    <span className="block truncate text-[12.5px] text-muted-foreground">{callerName(c)} · {reasonText(c)}</span>
                    <span className="mt-1 inline-block">{isOpen(c) ? <Pill tone="amber">Needs you</Pill> : <Pill tone="grey">Done</Pill>}</span>
                  </span>
                </button>
              </li>
            </React.Fragment>
          );
        })}
      </ol>
      {calls.length > list.length && <button onClick={() => go('calls')} className="mt-1 text-[13px] font-medium text-brand hover:underline">See all calls</button>}
    </Card>
  );
}
