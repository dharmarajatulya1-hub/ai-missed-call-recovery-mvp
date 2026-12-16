import * as React from 'react';
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from 'recharts';
import { BarChart3, Download, ThumbsUp, Eye } from 'lucide-react';
import { api, type Overview } from '@/lib/api';
import { useApp } from '@/lib/store';
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from '@/components/ui/chart';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { BarRow, Card, HeadIcon, TOPIC_LABEL, hourLabel, money, pct, prevSpanText, spanText } from '@/components/dash';
import { Legend } from '@/pages/Today';
import { cn } from '@/lib/utils';

/** One figure with its value before, for "All the numbers" and "What went well / worth a look". */
type Fig = { area: Area; label: string; now: number; prev: number | null; unit?: 'pct' | 'money' | 'sec'; goodUp?: boolean | null };
type Area = 'calls' | 'visits' | 'value' | 'quality';
const AREA_LABEL: Record<Area, string> = { calls: 'Calls', visits: 'Visits', value: 'Value', quality: 'Call quality' };

function figures(o: Overview, ai: string): Fig[] {
  const n = o.now; const p = o.prev;
  const inb = (t: typeof n) => t.calls; // outreach calls are in the same total; hang-ups are what callers did
  const answerRate = (t: typeof n) => pct(t.calls - t.hung_up, t.calls);
  const resN = o.resolution; const resP = o.prev_resolution;
  const sumN = resN.ai + resN.team + resN.needs_call_back + resN.hung_up; const sumP = resP.ai + resP.team + resP.needs_call_back + resP.hung_up;
  const s = o.quality.sentiment; const sTotal = s.positive + s.neutral + s.negative;
  return [
    { area: 'calls', label: 'Total calls', now: inb(n), prev: inb(p) },
    { area: 'calls', label: 'Answer rate (caller stayed on)', now: answerRate(n), prev: answerRate(p), unit: 'pct' },
    { area: 'calls', label: `Answered by ${ai}`, now: n.answered_by_ai, prev: p.answered_by_ai },
    { area: 'calls', label: 'Passed to your team', now: n.to_team, prev: p.to_team, goodUp: null },
    { area: 'calls', label: 'Hung up early', now: n.hung_up, prev: p.hung_up, goodUp: false },
    { area: 'calls', label: 'After-hours calls', now: o.quality.after_hours, prev: null, goodUp: null },
    { area: 'calls', label: 'Urgent calls', now: o.quality.urgent, prev: null, goodUp: null },
    { area: 'visits', label: 'Visits booked', now: n.booked, prev: p.booked },
    { area: 'visits', label: `Booked on the call by ${ai}`, now: o.visits.booked_by_ai, prev: null },
    { area: 'visits', label: 'Booked by your team after a call back', now: o.visits.booked_by_team, prev: null },
    { area: 'visits', label: 'Requests waiting for your team', now: o.visits.requested_open, prev: null, goodUp: false },
    { area: 'visits', label: 'Visits moved', now: n.moved, prev: p.moved },
    { area: 'visits', label: 'Visits cancelled', now: n.cancelled, prev: p.cancelled, goodUp: false },
    { area: 'value', label: 'Estimated value booked', now: n.value, prev: p.value, unit: 'money' },
    { area: 'value', label: 'Booked after hours', now: o.value.after_hours.value, prev: null, unit: 'money' },
    { area: 'value', label: 'Booked from outreach calls', now: o.value.from_outreach.value, prev: null, unit: 'money' },
    { area: 'value', label: 'Still waiting on your team', now: o.value.waiting.value, prev: null, unit: 'money', goodUp: false },
    { area: 'quality', label: `Handled by ${ai} alone`, now: pct(resN.ai, sumN), prev: sumP ? pct(resP.ai, sumP) : null, unit: 'pct' },
    { area: 'quality', label: 'Average call length', now: o.quality.avg_seconds || 0, prev: null, unit: 'sec', goodUp: null },
    { area: 'quality', label: 'Callers who sounded happy', now: pct(s.positive, sTotal), prev: null, unit: 'pct' },
    { area: 'quality', label: 'Callers who sounded upset', now: pct(s.negative, sTotal), prev: null, unit: 'pct', goodUp: false },
    { area: 'quality', label: 'Calls in Spanish', now: o.quality.languages.es || 0, prev: null, goodUp: null }
  ];
}

const fmt = (v: number, unit?: Fig['unit']) => unit === 'pct' ? `${v}%` : unit === 'money' ? money(v) : unit === 'sec' ? `${Math.floor(v / 60)}m ${v % 60}s` : String(v);
function change(f: Fig): { text: string; good: boolean | null } | null {
  if (f.prev == null) return null;
  if (f.now === f.prev) return { text: 'No change', good: null };
  const up = f.now > f.prev;
  const text = f.unit === 'pct' ? `${up ? 'Up' : 'Down'} ${Math.abs(f.now - f.prev)} pts` : f.prev ? `${up ? 'Up' : 'Down'} ${Math.abs(Math.round(((f.now - f.prev) / f.prev) * 100))}%` : 'New';
  return { text, good: f.goodUp === null ? null : up === (f.goodUp !== false) };
}

/** Biggest moves either way, for "What went well" and "Worth a look". */
function moves(figs: Fig[]) {
  const scored = figs.filter((f) => f.prev != null && f.goodUp !== null && f.now !== f.prev && (f.now >= 2 || (f.prev || 0) >= 2)).map((f) => {
    const rel = f.unit === 'pct' ? Math.abs(f.now - f.prev!) / 100 : Math.abs(f.now - f.prev!) / Math.max(1, f.prev!);
    const good = (f.now > f.prev!) === (f.goodUp !== false);
    return { f, rel, good };
  }).sort((a, b) => b.rel - a.rel);
  return { good: scored.filter((s) => s.good).slice(0, 3), bad: scored.filter((s) => !s.good).slice(0, 3) };
}
const moveText = (f: Fig) => {
  const verb = f.now > f.prev! ? 'rose' : 'fell';
  const by = f.unit === 'pct' ? `${Math.abs(f.now - f.prev!)} pts` : f.prev ? `${Math.abs(Math.round(((f.now - f.prev!) / f.prev!) * 100))}%` : '';
  return `${f.label} ${verb}${by ? ' ' + by : ''} to ${fmt(f.now, f.unit)}`;
};

export function ReportsPage() {
  const { office, range, aiName } = useApp();
  const [o, setO] = React.useState<Overview | null>(null);
  const [err, setErr] = React.useState(false);
  const [area, setArea] = React.useState<Area>('calls');
  React.useEffect(() => { setO(null); setErr(false); api.overview(office.id, range).then(setO).catch(() => setErr(true)); }, [office.id, range]);

  const figs = React.useMemo(() => (o ? figures(o, aiName) : []), [o, aiName]);
  const mv = React.useMemo(() => moves(figs), [figs]);

  const exportSummary = () => {
    if (!o) return;
    const rows = [['Area', 'Figure', `This period (${spanText(o)})`, `Before (${prevSpanText(o)})`], ...figs.map((f) => [AREA_LABEL[f.area], f.label, fmt(f.now, f.unit), f.prev == null ? '' : fmt(f.prev, f.unit)])];
    const csv = '﻿' + rows.map((r) => r.map((c) => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(',')).join('\r\n') + '\r\n';
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a'); a.href = url; a.download = `svaraa-summary-${o.range}-${new Date().toLocaleDateString('en-CA')}.csv`; document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  };

  return (
    <div className="mx-auto max-w-[1400px] space-y-4 px-4 py-5 md:px-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex items-start gap-3"><HeadIcon><BarChart3 /></HeadIcon><div>
          <h1 className="text-[22px] font-bold tracking-tight">Reports</h1>
          <p className="mt-0.5 text-[13px] text-muted-foreground">{o ? `${spanText(o)}, compared with ${prevSpanText(o)}.` : 'Loading…'} Numbers come from your calls.</p>
        </div></div>
        <Button variant="outline" size="sm" className="gap-1.5" disabled={!o} onClick={exportSummary}><Download className="size-4" /> Export summary</Button>
      </div>
      {err && <div className="rounded-xl bg-amber-soft px-4 py-3 text-[13px] text-amber">Could not load the report. Reload the page to try again.</div>}

      {/* The short version */}
      <section className="hero-navy rounded-2xl p-5 text-white shadow-card md:p-6">
        <div className="text-[11.5px] font-semibold uppercase tracking-[0.12em] text-white/70">The short version</div>
        {!o ? <Skeleton className="mt-3 h-7 w-3/4 bg-white/10" /> : <p className="mt-2 max-w-[900px] text-[19px] font-semibold leading-snug md:text-[21px]">{shortVersion(o, aiName)}</p>}
        <p className="mt-2 text-[12.5px] text-white/65">Value is an estimate from your visit values, not collected revenue.</p>
      </section>

      {/* Who answered + four headline figures */}
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,2fr)]">
        <WhoAnswered o={o} aiName={aiName} />
        <div className="grid grid-cols-2 gap-4">
          {o ? [figs[1], figs[8], figs[13], figs[17]].map((f) => <Headline key={f.label} f={f} />) : [0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-[118px] rounded-xl" />)}
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title={<span className="flex items-center gap-2"><ThumbsUp className="size-4 text-green" />What went well</span>}>
          {!o ? <Skeleton className="h-24" /> : mv.good.length ? <ul className="space-y-2.5">{mv.good.map(({ f }) => <MoveRow key={f.label} f={f} good />)}</ul> : <p className="text-[13px] text-muted-foreground">Nothing moved much in the good direction.</p>}
        </Card>
        <Card title={<span className="flex items-center gap-2"><Eye className="size-4 text-amber" />Worth a look</span>}>
          {!o ? <Skeleton className="h-24" /> : mv.bad.length ? <ul className="space-y-2.5">{mv.bad.map(({ f }) => <MoveRow key={f.label} f={f} />)}</ul> : <p className="text-[13px] text-muted-foreground">Nothing got worse. Nice.</p>}
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <PerDay o={o} />
        <Funnel o={o} aiName={aiName} />
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <Heat o={o} />
        <Card title="What patients called about">
          {!o ? <Skeleton className="h-40" /> : (() => {
            const rows = Object.entries(o.topics).sort((a, b) => b[1] - a[1]); const max = Math.max(1, ...rows.map((r) => r[1]));
            return rows.length ? <div className="space-y-3">{rows.map(([k, n]) => <BarRow key={k} label={TOPIC_LABEL[k] || k} n={n} max={max} tone={k === 'urgent' ? 'var(--red)' : 'var(--chart-1)'} />)}</div> : <p className="text-[13px] text-muted-foreground">No calls in this range.</p>;
          })()}
        </Card>
      </div>

      <Card title="All the numbers" sub="Pick an area. Each figure is compared with the period before where we have it."
        action={<Tabs value={area} onValueChange={(v) => setArea(v as Area)}><TabsList>{(Object.keys(AREA_LABEL) as Area[]).map((a) => <TabsTrigger key={a} value={a}>{AREA_LABEL[a]}</TabsTrigger>)}</TabsList></Tabs>}>
        {!o ? <Skeleton className="h-40" /> : (
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {figs.filter((f) => f.area === area).map((f) => { const ch = change(f); return (
              <div key={f.label} className="rounded-lg bg-tile p-3.5">
                <div className="text-[12.5px] text-muted-foreground">{f.label}</div>
                <div className="mt-1 text-[22px] font-bold leading-tight tabular">{fmt(f.now, f.unit)}</div>
                {ch && <div className="mt-0.5 text-[12px]"><span className={cn('font-semibold', ch.good === null ? 'text-muted-foreground' : ch.good ? 'text-green' : 'text-red')}>{ch.text}</span> <span className="text-faint">was {fmt(f.prev!, f.unit)}</span></div>}
              </div>
            ); })}
          </div>
        )}
      </Card>
    </div>
  );
}

function shortVersion(o: Overview, ai: string) {
  if (!o.now.calls) return 'No calls came in during this period.';
  const answered = pct(o.now.calls - o.now.hung_up, o.now.calls);
  const parts = [`${answered}% of ${o.now.calls} calls were handled`, `${o.now.booked} visit${o.now.booked === 1 ? ' was' : 's were'} booked`];
  if (o.now.value) parts.push(`about ${money(o.now.value)} in visits came in`);
  let s = parts.slice(0, -1).join(', ') + ' and ' + parts.at(-1) + '.';
  if (o.visits.requested_open) s += ` ${o.visits.requested_open} request${o.visits.requested_open === 1 ? ' is' : 's are'} still waiting on your team.`;
  else s += ` ${ai} left nothing waiting on your team.`;
  return s;
}

function Headline({ f }: { f: Fig }) {
  const ch = change(f);
  return (
    <div className="rounded-xl bg-surface p-4 shadow-card">
      {ch && <div className={cn('text-[12px] font-semibold', ch.good === null ? 'text-muted-foreground' : ch.good ? 'text-green' : 'text-red')}>{ch.text}</div>}
      <div className="mt-1 text-[13px] text-muted-foreground">{f.label}</div>
      <div className="mt-1 text-[28px] font-bold leading-none tracking-tight tabular">{fmt(f.now, f.unit)}</div>
      {f.prev != null && <div className="mt-1.5 text-[12px] text-faint">{fmt(f.prev, f.unit)} in the period before</div>}
    </div>
  );
}

function MoveRow({ f, good }: { f: Fig; good?: boolean }) {
  return (
    <li className="flex gap-2.5 text-[13.5px]">
      <i className={cn('mt-1.5 size-2 flex-none rounded-full', good ? 'bg-green' : 'bg-amber')} />
      <div><div className="font-medium">{moveText(f)}</div><div className="text-[12px] text-muted-foreground">Was {fmt(f.prev!, f.unit)} · {AREA_LABEL[f.area]}</div></div>
    </li>
  );
}

function WhoAnswered({ o, aiName }: { o: Overview | null; aiName: string }) {
  const r = o?.resolution; const total = r ? r.ai + r.team + r.needs_call_back + r.hung_up : 0;
  const rows = r ? [[`${aiName}, start to finish`, r.ai, 'var(--chart-4)'], ['Your team finished it', r.team, 'var(--chart-2)'], ['Waiting on your team', r.needs_call_back, 'var(--chart-3)'], ['Hung up early', r.hung_up, 'var(--chart-5)']] as [string, number, string][] : [];
  return (
    <Card title="Who handled the calls">
      {!o ? <Skeleton className="h-24" /> : <>
        <div className="flex h-3 overflow-hidden rounded-full bg-tile">{rows.map(([l, n, c]) => <div key={l} style={{ width: `${pct(n, total)}%`, background: c }} />)}</div>
        <div className="mt-4 space-y-2.5">
          {rows.map(([l, n, c]) => <div key={l} className="flex items-center gap-2 text-[13.5px]"><i className="size-2.5 rounded-full" style={{ background: c }} /><span className="flex-1">{l}</span><span className="font-semibold tabular">{pct(n, total)}%</span><span className="w-10 text-right text-[12px] text-muted-foreground tabular">{n}</span></div>)}
        </div>
      </>}
    </Card>
  );
}

const perDayCfg = { now: { label: 'This period', color: 'var(--chart-1)' }, before: { label: 'Period before', color: 'var(--chart-5)' } } satisfies ChartConfig;
function PerDay({ o }: { o: Overview | null }) {
  const data = o ? o.series.calls.map((n, i) => ({
    label: o.bucket === 'hour' ? hourLabel(Number(o.labels[i])) : new Date(String(o.labels[i]) + 'T12:00:00').toLocaleDateString([], { month: 'short', day: 'numeric' }),
    now: n, before: o.prev_calls[i] || 0
  })) : [];
  return (
    <Card title={o?.bucket === 'hour' ? 'Calls per hour' : 'Calls per day'} sub="This period against the one before.">
      {!o ? <Skeleton className="h-[240px]" /> : (
        <ChartContainer config={perDayCfg} className="aspect-auto h-[240px] w-full">
          <BarChart data={data} margin={{ left: -18, right: 4, top: 6 }} barGap={2}>
            <CartesianGrid vertical={false} strokeDasharray="3 3" />
            <XAxis dataKey="label" tickLine={false} axisLine={false} fontSize={11} interval="preserveStartEnd" minTickGap={14} />
            <YAxis allowDecimals={false} tickLine={false} axisLine={false} fontSize={11} width={36} />
            <ChartTooltip content={<ChartTooltipContent />} />
            <Bar dataKey="before" fill="var(--color-before)" radius={[3, 3, 0, 0]} isAnimationActive={false} />
            <Bar dataKey="now" fill="var(--color-now)" radius={[3, 3, 0, 0]} isAnimationActive={false} />
          </BarChart>
        </ChartContainer>
      )}
      <Legend items={[['This period', 'var(--chart-1)'], ['Period before', 'var(--chart-5)']]} />
    </Card>
  );
}

function Funnel({ o, aiName }: { o: Overview | null; aiName: string }) {
  const f = o?.funnel;
  const steps: [string, number][] = f ? [['Calls', f.calls], ['Caller stayed on', f.answered], [`Handled by ${aiName} alone`, f.ai_alone], ['Ended with a visit booked, moved or requested', f.visit]] : [];
  return (
    <Card title="From ring to booked" sub="How calls narrowed down in this period.">
      {!f ? <Skeleton className="h-[240px]" /> : (
        <div className="space-y-3">
          {steps.map(([l, n], i) => (
            <div key={l}>
              <div className="flex items-baseline justify-between text-[13px]"><span>{l}</span><span><b className="tabular">{n}</b> <span className="text-muted-foreground tabular">{pct(n, f.calls)}%</span></span></div>
              <div className="mt-1 h-7 overflow-hidden rounded-md bg-tile"><div className="h-full rounded-md" style={{ width: `${pct(n, f.calls)}%`, background: `color-mix(in srgb, var(--chart-1) ${100 - i * 20}%, var(--chart-2))` }} /></div>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

const BAND_LABEL = (a: number, b: number) => (a === 0 ? 'Before 8' : b === 24 ? 'After 6' : `${hourLabel(a)}–${hourLabel(b)}`);
const DAY_NAME: Record<string, string> = { mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun' };
function Heat({ o }: { o: Overview | null }) {
  if (!o) return <Card title="Busiest times"><Skeleton className="h-[220px]" /></Card>;
  const max = Math.max(1, ...o.heat.grid.flat());
  let best = { d: 0, b: 0, n: 0 }; o.heat.grid.forEach((r, d) => r.forEach((n, b) => { if (n > best.n) best = { d, b, n }; }));
  return (
    <Card title="Busiest times" sub={best.n ? `Most calls came in on ${DAY_NAME[o.heat.days[best.d]]}, ${BAND_LABEL(...o.heat.bands[best.b])} (${best.n}).` : 'Not enough calls yet to show a pattern.'}>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[520px] border-separate border-spacing-1 text-[12px]">
          <thead><tr><th />{o.heat.bands.map(([a, b]) => <th key={a} className="px-1 pb-1 text-center font-medium text-muted-foreground">{BAND_LABEL(a, b)}</th>)}</tr></thead>
          <tbody>{o.heat.grid.map((row, d) => (
            <tr key={d}><th className="pr-2 text-left font-medium text-muted-foreground">{DAY_NAME[o.heat.days[d]]}</th>
              {row.map((n, b) => <td key={b} title={`${n} calls`} className="h-8 rounded-md text-center font-semibold tabular"
                style={{ background: n ? `color-mix(in srgb, var(--chart-1) ${12 + (n / max) * 78}%, transparent)` : 'var(--tile)', color: n / max > 0.55 ? '#fff' : undefined }}>{n || ''}</td>)}
            </tr>))}
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-[12px] text-faint">Darker means more calls. Times are in the office's time zone.</p>
    </Card>
  );
}
