import * as React from 'react';
import { api, type Usage } from '@/lib/api';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Empty } from '@/components/bits';
import { Bars, Card, Figure } from '@/components/dash';

/** Svaraa admins only (GET /api/admin/usage): calls, minutes, Retell cost and tokens across all offices. PHI-free. */
const usd = (n: number | null | undefined) => (n == null ? 'None' : '$' + n.toFixed(2));

export function UsagePanel() {
  const [days, setDays] = React.useState('30');
  const [u, setU] = React.useState<Usage | null>(null);
  const [err, setErr] = React.useState(false);
  React.useEffect(() => { let on = true; setU(null); setErr(false); api.usage(Number(days)).then((r) => on && setU(r)).catch(() => on && setErr(true)); return () => { on = false; }; }, [days]);
  const t = u?.totals;
  return (
    <>
      <div className="mb-4 flex items-center"><h2 className="flex-1 text-[18px] font-bold tracking-[-.015em]">Usage across all offices</h2>
        <Select value={days} onValueChange={setDays}><SelectTrigger className="bg-surface" aria-label="Period"><SelectValue /></SelectTrigger><SelectContent>{['7', '30', '90'].map((d) => <SelectItem key={d} value={d}>Last {d} days</SelectItem>)}</SelectContent></Select></div>
      {err ? <Card><Empty title="Could not load usage" /></Card> : !u || !t ? <Skeleton className="h-64 w-full" /> : <div className="grid gap-4">
        <Card><div className="grid grid-cols-2 gap-5 lg:grid-cols-4"><Figure label="Calls" value={t.calls} /><Figure label="Minutes" value={t.minutes} /><Figure label="Retell cost" value={usd(t.cost_usd)} /><Figure label="Cost per call" value={usd(t.cost_per_call_usd)} /></div></Card>
        <Card title="Calls per day"><Bars name="Calls per day" data={u.by_day.map((d, i) => { const l = new Date(d.date + 'T12:00:00').toLocaleDateString([], { month: 'short', day: 'numeric' }); return { v: d.calls, label: l, tip: l, on: i === u.by_day.length - 1 }; })} /></Card>
        <div className="overflow-x-auto rounded-[14px] border bg-surface">
          <table className="w-full [&_td]:py-3 [&_td]:pr-4 [&_td:first-child]:pl-5 [&_th]:py-3 [&_th]:pr-4 [&_th]:text-left [&_th]:text-[13px] [&_th]:font-medium [&_th]:text-muted-foreground [&_th:first-child]:pl-5 [&_tr]:border-b [&_tbody_tr:last-child]:border-0">
            <thead><tr>{['Office', 'Calls', 'Minutes', 'Cost', 'Follow-ups', 'Urgent'].map((h) => <th key={h}>{h}</th>)}</tr></thead>
            <tbody>{u.by_office.map((o) => <tr key={o.office_id} className="tabular"><td className="font-medium">{o.name}</td><td>{o.calls}</td><td>{o.minutes}</td><td>{usd(o.cost_usd)}</td><td>{o.follow_ups}</td><td>{o.urgent}</td></tr>)}</tbody>
          </table>
        </div>
        <Card title="More detail"><dl className="grid gap-x-8 sm:grid-cols-2">
          {([['Cost per minute', usd(t.cost_per_minute_usd)], ['Average length', `${Math.floor(t.avg_duration_seconds / 60)}:${String(t.avg_duration_seconds % 60).padStart(2, '0')}`], ['Tokens per call', t.avg_tokens_per_call == null ? 'None' : t.avg_tokens_per_call.toLocaleString('en-US')], ['Reply delay, median', t.latency_p50_ms == null ? 'None' : `${t.latency_p50_ms} ms`],
            ...u.by_product.map((p) => [`Cost of ${p.product}`, usd(p.cost_usd)])] as [string, string][]).map(([k, v]) => <div key={k} className="flex justify-between gap-4 border-b py-2.5"><dt className="text-muted-foreground">{k}</dt><dd className="tabular">{v}</dd></div>)}</dl></Card>
      </div>}
    </>
  );
}
