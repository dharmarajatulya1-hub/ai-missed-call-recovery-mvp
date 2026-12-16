import * as React from 'react';
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from 'recharts';
import { api, type Usage } from '@/lib/api';
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from '@/components/ui/chart';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Skeleton } from '@/components/ui/skeleton';
import { Empty } from '@/components/bits';

/** Svaraa admins only (GET /api/admin/usage): calls, minutes, Retell cost and tokens across all offices. PHI-free. */
const cfg = { calls: { label: 'Calls', color: 'var(--chart-1)' } } satisfies ChartConfig;
const usd = (n: number | null | undefined) => (n == null ? '—' : '$' + n.toFixed(2));

export function UsagePanel() {
  const [days, setDays] = React.useState(30);
  const [u, setU] = React.useState<Usage | null>(null);
  const [err, setErr] = React.useState(false);
  React.useEffect(() => { setU(null); api.usage(days).then(setU).catch(() => setErr(true)); }, [days]);
  if (err) return <Empty title="Could not load usage" />;
  return (
    <div className="mt-6 space-y-3">
      <div className="flex items-center justify-between"><p className="text-[13px] text-muted-foreground">All offices · no patient details</p>
        <ToggleGroup type="single" variant="outline" size="sm" value={String(days)} onValueChange={(v) => v && setDays(Number(v))}>
          {[7, 30, 90].map((d) => <ToggleGroupItem key={d} value={String(d)} className="px-3">{d} days</ToggleGroupItem>)}
        </ToggleGroup>
      </div>
      {!u ? <Skeleton className="h-64 w-full" /> : <>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          {[['Calls', String(u.totals.calls)], ['Minutes', String(u.totals.minutes)], ['Retell cost', usd(u.totals.cost_usd)], ['Per call', usd(u.totals.cost_per_call_usd)],
            ['Per minute', usd(u.totals.cost_per_minute_usd)], ['Avg length', `${Math.floor(u.totals.avg_duration_seconds / 60)}:${String(u.totals.avg_duration_seconds % 60).padStart(2, '0')}`],
            ['Tokens / call', u.totals.avg_tokens_per_call == null ? '—' : u.totals.avg_tokens_per_call.toLocaleString('en-US')], ['Latency p50', u.totals.latency_p50_ms == null ? '—' : `${u.totals.latency_p50_ms} ms`]]
            .map(([k, v]) => <div key={k} className="rounded-xl bg-surface p-3 shadow-card"><div className="text-xs text-muted-foreground">{k}</div><div className="text-[20px] font-bold tabular">{v}</div></div>)}
        </div>
        <div className="rounded-xl bg-surface p-4 shadow-card">
          <div className="text-xs font-semibold text-faint">Calls per day</div>
          <ChartContainer config={cfg} className="mt-2 aspect-auto h-[180px] w-full">
            <BarChart data={u.by_day} margin={{ left: -12, right: 4, top: 8 }}>
              <CartesianGrid vertical={false} strokeDasharray="3 3" />
              <XAxis dataKey="date" tickLine={false} axisLine={false} fontSize={11} tickFormatter={(d: string) => d.slice(5)} />
              <YAxis allowDecimals={false} tickLine={false} axisLine={false} fontSize={11} width={40} />
              <ChartTooltip content={<ChartTooltipContent />} />
              <Bar dataKey="calls" fill="var(--color-calls)" radius={3} isAnimationActive={false} />
            </BarChart>
          </ChartContainer>
        </div>
        <div className="overflow-x-auto rounded-xl bg-surface shadow-card">
          <table className="w-full text-[13px]">
            <thead className="bg-tile text-left text-xs text-faint"><tr>{['Office', 'Calls', 'Minutes', 'Cost', 'Follow-ups', 'Urgent'].map((h) => <th key={h} className="px-3 py-2 font-semibold">{h}</th>)}</tr></thead>
            <tbody className="divide-y">{u.by_office.map((o) => <tr key={o.office_id}><td className="px-3 py-2 font-medium">{o.name}</td><td className="px-3 py-2 tabular">{o.calls}</td><td className="px-3 py-2 tabular">{o.minutes}</td><td className="px-3 py-2 tabular">{usd(o.cost_usd)}</td><td className="px-3 py-2 tabular">{o.follow_ups}</td><td className="px-3 py-2 tabular">{o.urgent}</td></tr>)}</tbody>
          </table>
        </div>
        {u.by_product.length > 0 && <p className="text-xs text-muted-foreground">Cost by product: {u.by_product.map((p) => `${p.product} ${usd(p.cost_usd)}`).join(' · ')}</p>}
      </>}
    </div>
  );
}
