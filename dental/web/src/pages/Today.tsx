import * as React from 'react';
import { Area, AreaChart, CartesianGrid, XAxis, YAxis } from 'recharts';
import { ArrowRight, CheckCircle2, MessageSquare, Moon, PhoneCall, PhoneIncoming, UserPlus, CalendarCheck } from 'lucide-react';
import { api, type CallRow, type Revenue } from '@/lib/api';
import { useApp, type View } from '@/lib/store';
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from '@/components/ui/chart';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Empty, Initials, Pill } from '@/components/bits';
import { afterHours, ago, callerName, isOpen, isUrgent, kindOf, money, outcomeGroup, reasonText } from '@/lib/format';
import { cn } from '@/lib/utils';

const RANGES = { 1: 'Yesterday', 7: '7 days', 30: '30 days' } as const;
type Range = keyof typeof RANGES;

function hello() {
  const h = new Date().getHours();
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

export function TodayPage({ go }: { go: (v: View, id?: string | null) => void }) {
  const { office, calls, callsLoaded, aiName, settings } = useApp();
  const [range, setRange] = React.useState<Range>(7);
  const [rev, setRev] = React.useState<{ now: Revenue; prev: Revenue } | null>(null);

  React.useEffect(() => {
    setRev(null);
    Promise.all([api.revenue(office.id, range), api.revenue(office.id, range * 2)])
      .then(([now, both]) => setRev({ now, prev: { ...both, totals: Object.fromEntries(Object.entries(both.totals).map(([k, v]) => [k, v - (now.totals as Record<string, number>)[k]])) as Revenue['totals'] } }))
      .catch(() => {});
  }, [office.id, range]);

  const [texts, setTexts] = React.useState<{ received: number; sent: number; auto: number; sending: boolean; auto_reply: boolean } | null>(null);
  React.useEffect(() => { setTexts(null); api.textSummary(office.id).then((r) => setTexts({ ...r.today, sending: r.sending, auto_reply: r.auto_reply })).catch(() => {}); }, [office.id]);

  const values = rev?.now.values || settings?.dental?.visit_values || {};
  const queue = React.useMemo(() => calls.filter(isOpen).sort((a, b) => Number(isUrgent(b)) - Number(isUrgent(a)) || b.started_at.localeCompare(a.started_at)), [calls]);
  const queueValue = queue.reduce((s, c) => s + (values[kindOf(c)] || 0), 0);
  const since = Date.now() - range * 864e5;
  // Answered calls only: outreach (outbound) calls have their own page and are not counted here, same as /api/revenue.
  const inbound = React.useMemo(() => calls.filter((c) => c.direction !== 'outbound' && c.direction !== 'sms'), [calls]);
  const inRange = inbound.filter((c) => new Date(c.started_at).getTime() >= since);

  const t = rev?.now.totals; const p = rev?.prev.totals;
  return (
    <div className="mx-auto max-w-[1180px] px-4 py-6 md:px-8">
      <h1 className="text-[22px] font-bold tracking-tight">{hello()}</h1>
      <p className="mt-0.5 text-muted-foreground">{new Date().toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })} · {office.name}</p>

      {/* Next step: the call-back queue */}
      <div className="mt-5 grid overflow-hidden rounded-2xl shadow-surface md:grid-cols-[300px_minmax(0,1fr)]">
        <div className="flex flex-col justify-between gap-4 bg-tile p-5">
          <div>
            <div className="text-xs font-semibold text-faint">Your next step</div>
            {!callsLoaded ? <Skeleton className="mt-2 h-12 w-24" /> : (
              <div className="mt-1 flex items-baseline gap-2"><span className="text-[44px] font-bold leading-none tracking-tight tabular">{queue.length}</span>
                <span className="text-[15px] font-semibold">{queue.length === 1 ? 'call-back needed' : 'call-backs needed'}</span></div>
            )}
            <p className="mt-2 text-[13px] text-muted-foreground">
              {queue.length ? <>About <b className="text-foreground">{money(queueValue)}</b> in visits waiting, at your visit values.</> : 'Nothing is waiting on your team. Nice.'}
            </p>
          </div>
          <Button className="w-full justify-between" disabled={!queue.length} onClick={() => go('calls', queue[0]?.id)}>Start calling back <ArrowRight /></Button>
        </div>
        <div className="divide-y">
          {!callsLoaded && [0, 1, 2].map((i) => <div key={i} className="p-4"><Skeleton className="h-9 w-full" /></div>)}
          {callsLoaded && !queue.length && <Empty icon={<CheckCircle2 className="size-5" />} title="All caught up">{aiName} handled everything else start to finish.</Empty>}
          {queue.slice(0, 4).map((c) => <QueueRow key={c.id} c={c} value={values[kindOf(c)]} onClick={() => go('calls', c.id)} />)}
          {queue.length > 4 && <button className="w-full px-4 py-2.5 text-left text-[13px] font-medium text-muted-foreground hover:bg-accent" onClick={() => go('calls')}>{queue.length - 4} more in Calls →</button>}
        </div>
      </div>

      {/* Texts: their own small figure, never counted as calls, revenue or usage minutes */}
      {texts && (texts.sending || texts.received + texts.sent > 0) && (
        <button onClick={() => go('calls')} className="mt-3 flex w-full flex-wrap items-center gap-x-3 gap-y-1 rounded-xl bg-tile px-4 py-2.5 text-left text-[13px] hover:bg-accent">
          <MessageSquare className="size-4 text-faint" />
          <span className="font-semibold">Texts today</span>
          <span><b className="tabular">{texts.received}</b> <span className="text-muted-foreground">received</span></span>
          <span><b className="tabular">{texts.sent}</b> <span className="text-muted-foreground">sent{texts.auto ? ` (${texts.auto} automatic)` : ''}</span></span>
          <span className="ml-auto text-xs text-faint">{texts.sending ? (texts.auto_reply ? 'Auto replies on' : 'Auto replies off') : 'Texting is off'} · not counted as calls</span>
        </button>
      )}

      {/* Headline + range */}
      <div className="mt-8 flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="text-xs font-semibold text-faint">How {aiName} did</div>
          <p className="mt-1 max-w-[640px] text-[17px] font-semibold leading-snug">{t ? headline(t, range, aiName) : <Skeleton className="h-6 w-80" />}</p>
        </div>
        <ToggleGroup type="single" variant="outline" size="sm" value={String(range)} onValueChange={(v) => v && setRange(Number(v) as Range)}>
          {Object.entries(RANGES).map(([k, l]) => <ToggleGroupItem key={k} value={k} className="px-3">{l}</ToggleGroupItem>)}
        </ToggleGroup>
      </div>

      <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat icon={<PhoneIncoming />} label="Calls answered" now={t?.calls} prev={p?.calls} spark={daily(inbound, range, () => true)} />
        <Stat icon={<Moon />} label="After hours" now={t?.after_hours} prev={p?.after_hours} spark={daily(inbound, range, (c) => afterHours(c.started_at))} sub="while the office was closed" />
        <Stat icon={<CalendarCheck />} label="Visits booked" now={t?.won} prev={p?.won} spark={daily(inbound, range, (c) => c.follow_up_status === 'booked' || c.outcome === 'booked')} sub={t ? `≈ ${money(t.estimated_value)} estimated` : undefined} />
        <Stat icon={<UserPlus />} label="New patients" now={t?.new_patients} prev={p?.new_patients} spark={daily(inbound, range, (c) => c.intent === 'new_patient' || /^new patient/i.test(c.reason || ''))} />
      </div>

      <div className="mt-3 grid gap-3 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <TrendCard calls={inbound} />
        <OutcomesCard calls={inRange} range={range} />
      </div>

      <div className="mt-3 grid gap-3 lg:grid-cols-2">
        <OvernightCard calls={inbound} go={go} />
        <HeatCard calls={inbound} />
      </div>
      <p className="mt-6 text-xs text-faint">Dollar amounts are estimates from your visit values in Settings, not your practice system's production numbers.</p>
    </div>
  );
}

function headline(t: Revenue['totals'], range: Range, ai: string) {
  const when = range === 1 ? 'Yesterday' : `In the last ${range} days`;
  if (!t.calls) return `${when}, no calls came in.`;
  const parts = [`${when}, ${ai} answered ${t.calls} call${t.calls === 1 ? '' : 's'}`];
  if (t.after_hours) parts.push(`${t.after_hours} after hours`);
  let s = parts.join(', ');
  s += t.won ? ` and booked ${t.won} visit${t.won === 1 ? '' : 's'} worth about ${money(t.estimated_value)}.` : '.';
  return s;
}

function QueueRow({ c, value, onClick }: { c: CallRow; value?: number; onClick: () => void }) {
  return (
    <button onClick={onClick} className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-accent">
      <Initials name={callerName(c)} urgent={isUrgent(c)} />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2"><span className="truncate font-semibold">{callerName(c)}</span>{isUrgent(c) && <Pill tone="red">Urgent</Pill>}</div>
        <div className="truncate text-[13px] text-muted-foreground">{reasonText(c)}</div>
      </div>
      <div className="hidden flex-none text-right text-xs text-muted-foreground sm:block">
        <div>{c.callback_count ? `${c.callback_count} ${c.callback_count === 1 ? 'try' : 'tries'} · last ${c.last_callback_result === 'texted' ? 'by text' : 'by call'} ${ago(c.last_callback_at!)}` : c.direction === 'sms' ? `Texted ${ago(c.last_text_at || c.started_at)}` : `Called ${ago(c.started_at)}`}</div>
        {!!value && <div className="font-semibold text-foreground tabular">~{money(value)}</div>}
      </div>
    </button>
  );
}

function daily(calls: CallRow[], range: Range, f: (c: CallRow) => boolean) {
  const n = range === 1 ? 7 : range; // a sparkline needs more than one point
  const out = Array.from({ length: n }, () => 0);
  const start = new Date(); start.setHours(0, 0, 0, 0);
  for (const c of calls) {
    const d = Math.floor((start.getTime() - new Date(c.started_at).setHours(0, 0, 0, 0)) / 864e5);
    if (d >= 0 && d < n && f(c)) out[n - 1 - d]++;
  }
  return out;
}

function Spark({ data }: { data: number[] }) {
  const max = Math.max(1, ...data);
  const pts = data.map((v, i) => `${(i / Math.max(1, data.length - 1)) * 100},${28 - (v / max) * 24}`).join(' ');
  return <svg viewBox="0 0 100 30" preserveAspectRatio="none" className="h-8 w-full text-brand" aria-hidden><polyline points={pts} fill="none" stroke="currentColor" strokeWidth="1.6" vectorEffect="non-scaling-stroke" /></svg>;
}

function Stat({ icon, label, now, prev, spark, sub }: { icon: React.ReactElement; label: string; now?: number; prev?: number; spark: number[]; sub?: string }) {
  const diff = now != null && prev != null ? now - prev : null;
  return (
    <div className="rounded-xl p-4 shadow-surface">
      <div className="flex items-center gap-1.5 text-[12.5px] font-medium text-muted-foreground [&_svg]:size-3.5">{icon}{label}</div>
      <div className="mt-1.5 flex items-baseline gap-2">
        {now == null ? <Skeleton className="h-8 w-14" /> : <span className="text-[28px] font-bold leading-none tracking-tight tabular">{now}</span>}
        {diff != null && diff !== 0 && <span className={cn('text-xs font-semibold tabular', diff > 0 ? 'text-green' : 'text-muted-foreground')}>{diff > 0 ? '+' : ''}{diff} vs before</span>}
      </div>
      {sub && <div className="mt-0.5 truncate text-xs text-muted-foreground">{sub}</div>}
      <div className="mt-2"><Spark data={spark} /></div>
    </div>
  );
}

const trendConfig = { calls: { label: 'Calls', color: 'var(--chart-1)' }, booked: { label: 'Booked', color: 'var(--chart-2)' } } satisfies ChartConfig;

function TrendCard({ calls }: { calls: CallRow[] }) {
  const data = React.useMemo(() => {
    const all = daily(calls, 30, () => true); const booked = daily(calls, 30, (c) => c.follow_up_status === 'booked' || c.outcome === 'booked');
    return all.map((v, i) => { const d = new Date(Date.now() - (29 - i) * 864e5); return { day: d.toLocaleDateString([], { month: 'short', day: 'numeric' }), calls: v, booked: booked[i] }; });
  }, [calls]);
  const total = data.reduce((s, d) => s + d.calls, 0); const booked = data.reduce((s, d) => s + d.booked, 0);
  const busiest = data.reduce((a, b) => (b.calls > a.calls ? b : a), data[0]);
  return (
    <div className="rounded-xl p-4 shadow-surface">
      <div className="text-xs font-semibold text-faint">Last 30 days</div>
      <p className="mt-0.5 font-semibold">{total ? `${total} calls, ${booked} booked. Busiest day was ${busiest.day} with ${busiest.calls}.` : 'No calls in the last 30 days yet.'}</p>
      <ChartContainer config={trendConfig} className="mt-3 aspect-auto h-[200px] w-full">
        <AreaChart data={data} margin={{ left: -24, right: 4, top: 4 }}>
          <CartesianGrid vertical={false} strokeDasharray="3 3" />
          <XAxis dataKey="day" tickLine={false} axisLine={false} interval={6} fontSize={11} />
          <YAxis allowDecimals={false} tickLine={false} axisLine={false} fontSize={11} width={40} />
          <ChartTooltip content={<ChartTooltipContent indicator="line" />} />
          <Area dataKey="calls" type="monotone" stroke="var(--color-calls)" fill="var(--color-calls)" fillOpacity={0.14} strokeWidth={2} isAnimationActive={false} />
          <Area dataKey="booked" type="monotone" stroke="var(--color-booked)" fill="var(--color-booked)" fillOpacity={0.06} strokeWidth={1.6} isAnimationActive={false} />
        </AreaChart>
      </ChartContainer>
    </div>
  );
}

function OutcomesCard({ calls, range }: { calls: CallRow[]; range: Range }) {
  const groups = React.useMemo(() => {
    const m = new Map<string, number>(); for (const c of calls) m.set(outcomeGroup(c), (m.get(outcomeGroup(c)) || 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [calls]);
  const handled = calls.filter((c) => !isOpen(c)).length;
  const pct = calls.length ? Math.round((handled / calls.length) * 100) : 0;
  const max = Math.max(1, ...groups.map((g) => g[1]));
  return (
    <div className="rounded-xl p-4 shadow-surface">
      <div className="text-xs font-semibold text-faint">How calls ended · {RANGES[range].toLowerCase()}</div>
      <p className="mt-0.5 font-semibold">{calls.length ? `${pct}% needed nothing more from your team.` : 'No calls in this range.'}</p>
      <div className="mt-3 space-y-2">
        {groups.map(([label, n]) => (
          <div key={label} className="grid grid-cols-[minmax(0,1fr)_32px] items-center gap-2 text-[13px]">
            <div className="relative h-7 overflow-hidden rounded-md bg-tile">
              <div className="absolute inset-y-0 left-0 rounded-md bg-brand-soft" style={{ width: `${(n / max) * 100}%` }} />
              <span className="relative flex h-full items-center px-2 font-medium">{label}</span>
            </div>
            <span className="text-right font-semibold tabular">{n}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function OvernightCard({ calls, go }: { calls: CallRow[]; go: (v: View, id?: string | null) => void }) {
  // Calls since 6 pm yesterday, before 8 am today, or on the weekend: the "while you were closed" feed.
  const start = new Date(); start.setDate(start.getDate() - 1); start.setHours(18, 0, 0, 0);
  const list = calls.filter((c) => new Date(c.started_at) >= start && (new Date(c.started_at).getHours() >= 18 || new Date(c.started_at).getHours() < 8)).slice(0, 6);
  return (
    <div className="rounded-xl p-4 shadow-surface">
      <div className="flex items-center gap-1.5 text-xs font-semibold text-faint"><Moon className="size-3.5" />While the office was closed</div>
      <p className="mt-0.5 font-semibold">{list.length ? `${list.length} call${list.length === 1 ? '' : 's'} overnight.` : 'A quiet night: no calls after 6 pm.'}</p>
      <div className="mt-2 divide-y">
        {list.map((c) => (
          <button key={c.id} onClick={() => go('calls', c.id)} className="flex w-full items-center gap-3 py-2.5 text-left text-[13px] hover:bg-accent">
            <span className="w-16 flex-none text-muted-foreground tabular">{new Date(c.started_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</span>
            <span className="min-w-0 flex-1 truncate"><b className="font-semibold">{callerName(c)}</b> · {reasonText(c)}</span>
            {isOpen(c) ? <Pill tone="amber">Needs you</Pill> : <Pill tone="grey">Handled</Pill>}
          </button>
        ))}
      </div>
    </div>
  );
}

function HeatCard({ calls }: { calls: CallRow[] }) {
  const HOURS = [7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20];
  const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const grid = DAYS.map(() => HOURS.map(() => 0));
  for (const c of calls) {
    const d = new Date(c.started_at); const hi = HOURS.indexOf(d.getHours());
    if (hi >= 0) grid[(d.getDay() + 6) % 7][hi]++;
  }
  const max = Math.max(1, ...grid.flat());
  let best = { d: 0, h: 0, n: 0 }; grid.forEach((r, d) => r.forEach((n, h) => { if (n > best.n) best = { d, h, n }; }));
  const hourLabel = (h: number) => new Date(2000, 0, 1, h).toLocaleTimeString([], { hour: 'numeric' });
  return (
    <div className="rounded-xl p-4 shadow-surface">
      <div className="flex items-center gap-1.5 text-xs font-semibold text-faint"><PhoneCall className="size-3.5" />When patients call · 30 days</div>
      <p className="mt-0.5 font-semibold">{best.n ? `Busiest: ${DAYS[best.d]} around ${hourLabel(HOURS[best.h])}.` : 'Not enough calls yet to show a pattern.'}</p>
      <div className="mt-3 grid grid-cols-[32px_repeat(14,minmax(0,1fr))] gap-[3px] text-[10px] text-faint">
        <span />{HOURS.map((h, i) => <span key={h} className="text-center">{i % 3 === 0 ? hourLabel(h).replace(' ', '').toLowerCase() : ''}</span>)}
        {grid.map((row, d) => (
          <React.Fragment key={d}>
            <span className="self-center">{DAYS[d]}</span>
            {row.map((n, h) => <span key={h} title={`${DAYS[d]} ${hourLabel(HOURS[h])}: ${n}`} className="aspect-square rounded-[3px] bg-tile"
              style={n ? { background: `color-mix(in srgb, var(--brand) ${15 + (n / max) * 75}%, transparent)` } : undefined} />)}
          </React.Fragment>
        ))}
      </div>
    </div>
  );
}

