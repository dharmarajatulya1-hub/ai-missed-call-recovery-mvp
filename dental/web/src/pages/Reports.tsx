import * as React from 'react';
import { Download } from 'lucide-react';
import { api, type Overview } from '@/lib/api';
import { RANGE_LABEL, useApp, type RangeKey, type View } from '@/lib/store';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Empty } from '@/components/bits';
import { BarRow, Bars, Card, Delta, Figure, hourLabel, money, Page, PageHead, prevSpanText, SegTabs, shares, spanText, TOPIC_LABEL } from '@/components/dash';
import { officePerms } from '@/lib/team-api';
import { CallLog } from './CallLog';

type Go = (v: View, id?: string | null) => void;
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

export function ReportsPage({ sub, go }: { sub: string | null; go: Go }) {
  const { office, range, setRange, aiName, me } = useApp();
  const seesCalls = me.is_admin || officePerms(office).has('view_calls');
  const tab = sub === 'calls' && seesCalls ? 'calls' : 'overview';
  const [o, setO] = React.useState<Overview | null>(null);
  const [err, setErr] = React.useState(false);
  React.useEffect(() => { let on = true; setO(null); setErr(false); api.overview(office.id, range).then((r) => on && setO(r)).catch(() => on && setErr(true)); return () => { on = false; }; }, [office.id, range]);
  return (
    <Page>
      <PageHead title="Reports">
        <Select value={range} onValueChange={(v) => setRange(v as RangeKey)}><SelectTrigger className="bg-surface" aria-label="Period"><SelectValue /></SelectTrigger><SelectContent>{Object.entries(RANGE_LABEL).map(([k, l]) => <SelectItem key={k} value={k}>{l}</SelectItem>)}</SelectContent></Select>
        {tab === 'overview' && <Button variant="outline" disabled={!o} onClick={() => o && exportSummary(o, aiName)}><Download /> Export</Button>}
      </PageHead>
      {seesCalls && <SegTabs className="mb-5" label="Reports" value={tab} onChange={(t) => go('reports', t === 'calls' ? 'calls' : null)} items={[['overview', 'Overview'], ['calls', 'Calls']]} />}
      {tab === 'calls' ? <CallLog go={go} /> : err ? <Card><Empty title="Could not load the report">Check your connection and open this page again.</Empty></Card>
        : !o ? <div className="grid gap-4"><Skeleton className="h-28 w-full" /><Skeleton className="h-60 w-full" /><Skeleton className="h-60 w-full" /></div> : <Body o={o} ai={aiName} />}
    </Page>
  );
}

function Body({ o, ai }: { o: Overview; ai: string }) {
  const { now, prev, resolution: r } = o; const total = r.ai + r.team + r.needs_call_back + r.hung_up;
  const who: [string, number][] = [[ai, r.ai], ['Your team', r.team], ['Waiting on your team', r.needs_call_back], ['Hung up early', r.hung_up]];
  const last = o.series.calls.length - 1; const closed = o.hours.closed;
  const bars = o.series.calls.map((v, i) => {
    const l = o.bucket === 'hour' ? hourLabel(Number(o.labels[i])) : new Date(String(o.labels[i]) + 'T12:00:00').toLocaleDateString([], last > 7 ? { month: 'short', day: 'numeric' } : { weekday: 'short' });
    return { v, label: l, tip: o.bucket === 'hour' ? l : new Date(String(o.labels[i]) + 'T12:00:00').toLocaleDateString([], { month: 'short', day: 'numeric' }), on: o.bucket !== 'hour' && i === last && o.range !== 'yesterday' };
  });
  return (
    <div className="grid gap-4">
      <Card>
        <div className="grid grid-cols-2 gap-5 lg:grid-cols-4">
          <Figure label="Calls" value={now.calls}><Delta now={now.calls} prev={prev.calls} /></Figure>
          <Figure label="Visits booked" value={now.booked}><Delta now={now.booked} prev={prev.booked} /></Figure>
          <Figure label="Booked while closed" value={closed.booked}><span className="text-[13px] text-muted-foreground tabular">of {plural(closed.n, 'call')}</span></Figure>
          <Figure label="Estimated value booked" value={money(now.value)}><Delta now={now.value} prev={prev.value} money /></Figure>
        </div>
      </Card>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <Card title={o.bucket === 'hour' ? 'Calls by hour' : 'Calls by day'}>{bars.some((b) => b.v) ? <Bars name={o.bucket === 'hour' ? 'Calls by hour' : 'Calls by day'} data={bars} /> : <p className="py-8 text-center text-muted-foreground">No calls in this period.</p>}</Card>
        <Card title="Who handled them">{total ? who.map(([l, n], i) => <BarRow key={l} label={l} n={n} max={total} on={i === 0} right={`${shares(who.map((x) => x[1]))[i]}%`} />) : <p className="py-8 text-center text-muted-foreground">No calls in this period.</p>}</Card>
      </div>
      <Reasons o={o} />
      <Heat o={o} />
    </div>
  );
}

/** Each reason people called, how many, and how many of those ended with a visit booked. */
function Reasons({ o }: { o: Overview }) {
  const rows = Object.entries(o.topic_detail).filter(([, d]) => d.n || d.prev).sort((a, b) => b[1].n - a[1].n);
  const max = Math.max(1, ...rows.map(([, d]) => d.n));
  return (
    <Card title="Why people called">
      {!rows.length ? <p className="py-8 text-center text-muted-foreground">No calls in this period.</p> : (
        <table className="w-full tabular [&_td]:py-2.5 [&_td]:pl-4 [&_td:first-child]:pl-0 [&_th]:pb-1.5 [&_th]:pl-4 [&_th]:whitespace-nowrap [&_th]:text-right [&_th]:text-[13px] [&_th]:font-medium [&_th]:text-muted-foreground">
          <thead><tr><th><span className="sr-only">Reason</span></th><th><i className="mr-1.5 inline-block size-2.5 rounded-[2px] bg-bar" />Calls</th><th><i className="mr-1.5 inline-block size-2.5 rounded-[2px] bg-brand" />Booked</th><th className="max-sm:hidden">Period before</th></tr></thead>
          <tbody>{rows.map(([k, d]) => (
            <tr key={k} className="border-t">
              <td className="w-full"><div className="grid items-center gap-x-4 gap-y-1.5 md:grid-cols-[190px_minmax(0,1fr)]"><span className="font-medium">{TOPIC_LABEL[k] || k}</span>
                <span className="block h-2.5"><i className="block h-full overflow-hidden rounded-r bg-bar" style={{ width: `${(d.n / max) * 100}%` }}><i className="block h-full bg-brand" style={{ width: `${d.n ? (d.booked / d.n) * 100 : 0}%` }} /></i></span></div></td>
              <td className="text-right font-medium">{d.n}</td><td className="text-right">{d.booked}</td><td className="text-right text-muted-foreground max-sm:hidden">{d.prev}</td>
            </tr>))}</tbody>
        </table>)}
    </Card>
  );
}

const bandLabel = (a: number, b: number) => (a === 0 ? `Before ${b}` : b === 24 ? `After ${a > 12 ? a - 12 : a}` : `${a > 12 ? a - 12 : a} to ${b > 12 ? b - 12 : b}`);
const DAY_NAME: Record<string, string> = { mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday', sun: 'Sunday' };
function Heat({ o }: { o: Overview }) {
  const max = Math.max(1, ...o.heat.grid.flat());
  return (
    <Card title="Busiest times">
      <div className="overflow-x-auto">
        <table className="w-full table-fixed border-separate border-spacing-[3px] tabular max-sm:text-[12px]">
          <thead><tr><th className="w-10 sm:w-24"><span className="sr-only">Day</span></th>{o.heat.bands.map(([a, b]) => <th key={a} className="pb-1 text-center align-bottom text-[13px] max-sm:text-[12px] font-medium text-muted-foreground">{bandLabel(a, b)}</th>)}</tr></thead>
          <tbody>{o.heat.grid.map((row, d) => (
            <tr key={d}><th className="text-left font-normal"><span className="sm:hidden">{DAY_NAME[o.heat.days[d]].slice(0, 3)}</span><span className="max-sm:hidden">{DAY_NAME[o.heat.days[d]]}</span></th>
              {row.map((n, b) => <td key={b} className="h-9 rounded-md text-center" style={{ background: n ? `color-mix(in srgb, var(--slab) ${Math.round(10 + (n / max) * 42)}%, var(--surface))` : 'var(--tile)' }}>{n || ''}</td>)}
            </tr>))}</tbody>
        </table>
      </div>
    </Card>
  );
}

function exportSummary(o: Overview, ai: string) {
  const len = o.quality.avg_seconds || 0; const { now: n, prev: p, resolution: r, prev_resolution: q } = o;
  const rows: (string | number)[][] = [['Figure', spanText(o), prevSpanText(o)], ['Calls', n.calls, p.calls], [`Handled by ${ai} alone`, r.ai, q.ai], ['Finished by your team', r.team, q.team], ['Waiting on your team', r.needs_call_back, q.needs_call_back], ['Hung up early', r.hung_up, q.hung_up],
    ['Visits booked', n.booked, p.booked], ['Visits moved', n.moved, p.moved], ['Visits cancelled', n.cancelled, p.cancelled], ['Estimated value booked', Math.round(n.value), Math.round(p.value)], ['Calls while closed', o.hours.closed.n, ''], ['Booked while closed', o.hours.closed.booked, ''],
    ['Urgent calls', o.quality.urgent, ''], ['New patients', o.quality.new_patients, ''], ['Calls in Spanish', o.quality.languages.es || 0, ''], ['Average call length', `${Math.floor(len / 60)}m ${len % 60}s`, ''],
    ...Object.entries(o.topic_detail).map(([k, d]) => [`Reason: ${TOPIC_LABEL[k] || k}`, d.n, d.prev])];
  const csv = '\ufeff' + rows.map((x) => x.map((c) => (/[",\n]/.test(String(c)) ? `"${String(c).replace(/"/g, '""')}"` : c)).join(',')).join('\r\n') + '\r\n';
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a'); a.href = url; a.download = `svaraa-summary-${o.range}-${new Date().toLocaleDateString('en-CA')}.csv`; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
