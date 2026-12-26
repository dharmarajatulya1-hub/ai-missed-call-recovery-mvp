import * as React from 'react';
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, Download, Search } from 'lucide-react';
import { api, type CallRow } from '@/lib/api';
import { useApp, RANGE_LABEL, type View } from '@/lib/store';
import { useToast } from '@/components/toast';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Empty, Status } from '@/components/bits';
import { TOPIC_LABEL } from '@/components/dash';
import { callerName, downloadCallsCsv, fmtDur, fmtPhone, fmtWhen, isUrgent } from '@/lib/format';
import { handledBy, inRange, inSegment, OUTCOME, outcomeOf, rangeWindow, SEGMENTS, topicOf, type Outcome, type Segment } from '@/lib/calls';
import { cn } from '@/lib/utils';

/* The call list on Reports: every call and text in the date range, with filters. A row opens the conversation in the Inbox. */
type Filters = { q: string; outcome: string; topic: string; length: string; language: string; sentiment: string; owner: string; follow: string; urgent: boolean };
const NONE: Filters = { q: '', outcome: 'any', topic: 'any', length: 'any', language: 'any', sentiment: 'any', owner: 'any', follow: 'any', urgent: false };
const PAGE = 25;
const LANG: Record<string, string> = { en: 'English', es: 'Spanish' };

export function CallLog({ go }: { go: (v: View, id?: string | null) => void }) {
  const { calls, callsLoaded, range, me, aiName, office, offices } = useApp();
  const toast = useToast();
  const [seg, setSeg] = React.useState<Segment>('all');
  const [f, setF] = React.useState<Filters>(NONE);
  const [sort, setSort] = React.useState<{ by: 'time' | 'length'; desc: boolean }>({ by: 'time', desc: true });
  const [page, setPage] = React.useState(0);
  const set = (p: Partial<Filters>) => { setF((x) => ({ ...x, ...p })); setPage(0); };

  React.useEffect(() => setPage(0), [range, office.id]);
  const w = React.useMemo(() => rangeWindow(range, office.timezone), [range, calls, office.timezone]);
  const inPeriod = React.useMemo(() => calls.filter((c) => inRange(c, w)), [calls, w]);
  const owners = React.useMemo(() => [...new Set(calls.map((c) => c.assigned_to).filter(Boolean) as string[])].sort(), [calls]);
  const languages = React.useMemo(() => [...new Set(calls.map((c) => c.language || 'en'))].sort(), [calls]);
  const match = React.useCallback((c: CallRow) => keep(c, f, me.email), [f, me.email]);
  const filtered = React.useMemo(() => inPeriod.filter(match), [inPeriod, match]);
  const rows = React.useMemo(() => {
    const l = filtered.filter((c) => inSegment(c, seg, office));
    const k = (c: CallRow) => (sort.by === 'time' ? Date.parse(c.started_at) : c.duration_seconds ?? -1);
    return [...l].sort((a, b) => (sort.desc ? k(b) - k(a) : k(a) - k(b)));
  }, [filtered, seg, sort]);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE));
  const shown = rows.slice(page * PAGE, page * PAGE + PAGE);

  const filtersOn = JSON.stringify(f) !== JSON.stringify(NONE);

  const [exporting, setExporting] = React.useState(false);
  // Fetched again through /api/calls?purpose=export so the access log shows the export, then the same filters applied.
  const exportCsv = async () => {
    setExporting(true);
    try {
      let all: CallRow[] = [];
      while (all.length < 2000) {
        const got = await api.calls({ office_id: office.id, limit: 200, purpose: 'export', before: all.at(-1)?.started_at });
        all = all.concat(got);
        if (got.length < 200 || Date.parse(got.at(-1)!.started_at) < w[0]) break;
      }
      const out = all.filter((c) => inRange(c, w) && match(c) && inSegment(c, seg, office));
      downloadCallsCsv(out, (oid) => offices.find((o) => o.id === oid)?.name || '', { head: ['Called about', 'Answered by', 'Outcome'], of: (c) => [TOPIC_LABEL[topicOf(c)], handledBy(c, aiName), OUTCOME[outcomeOf(c)].label] });
      toast(`${out.length} ${out.length === 1 ? 'call' : 'calls'} exported`);
    } catch { toast('Export failed', { error: true }); } finally { setExporting(false); }
  };

  const sortBy = (by: 'time' | 'length') => setSort((s) => ({ by, desc: s.by === by ? !s.desc : true }));
  const SortIcon = ({ by }: { by: 'time' | 'length' }) => sort.by !== by ? null : sort.desc ? <ArrowDown className="size-3" /> : <ArrowUp className="size-3" />;

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-full sm:w-[200px]"><Search className="absolute left-3 top-2.5 size-4 text-muted-foreground" />
          <Input value={f.q} onChange={(e) => set({ q: e.target.value })} placeholder="Name, number or reason" className="bg-surface pl-9" aria-label="Search calls" /></div>
        <Select value={seg} onValueChange={(v) => { setSeg(v as Segment); setPage(0); }}><SelectTrigger className="bg-surface" aria-label="Which calls"><SelectValue /></SelectTrigger>
          <SelectContent>{(Object.keys(SEGMENTS) as Segment[]).map((k) => <SelectItem key={k} value={k}>{SEGMENTS[k]}</SelectItem>)}</SelectContent></Select>
        <Pick label="Outcome" value={f.outcome} on={(v) => set({ outcome: v })} opts={Object.entries(OUTCOME).map(([k, o]) => [k, o.label])} />
        <Pick label="Called about" value={f.topic} on={(v) => set({ topic: v })} opts={Object.entries(TOPIC_LABEL)} />
        {languages.length > 1 && <Pick label="Language" value={f.language} on={(v) => set({ language: v })} opts={languages.map((l) => [l, LANG[l] || l])} />}
        <Pick label="Length" value={f.length} on={(v) => set({ length: v })} opts={[['short', 'Under 1 minute'], ['mid', '1 to 3 minutes'], ['long', 'Over 3 minutes']]} />
        <Pick label="Assigned to" value={f.owner} on={(v) => set({ owner: v })} opts={[['me', 'Me'], ['none', 'Nobody yet'], ...owners.filter((o) => o !== me.email).map((o) => [o, o.split('@')[0]] as [string, string])]} />
        {(filtersOn || seg !== 'all') && <Button variant="ghost" onClick={() => { set(NONE); setSeg('all'); }}>Clear</Button>}
        <Button variant="outline" className="ml-auto" onClick={exportCsv} disabled={!rows.length || exporting}><Download /> {exporting ? 'Exporting' : 'Export'}</Button>
      </div>

      <div className="mt-4 overflow-hidden rounded-[14px] border bg-surface">
        <div className="overflow-x-auto">
          <table className="w-full xl:min-w-[860px]">
            <thead className="border-b text-left text-[13px] text-muted-foreground [&_th]:py-2.5 [&_th]:pr-4 [&_th]:font-medium [&_th:first-child]:pl-5">
              <tr><th>Caller</th><th><button onClick={() => sortBy('time')} className="flex items-center gap-1">When <SortIcon by="time" /></button></th><th className="max-lg:hidden">Called about</th><th className="max-xl:hidden">Answered by</th>
                <th className="max-xl:hidden"><button onClick={() => sortBy('length')} className="flex items-center gap-1">Length <SortIcon by="length" /></button></th><th>Outcome</th></tr>
            </thead>
            <tbody>
              {!callsLoaded && [0, 1, 2, 3, 4, 5].map((i) => <tr key={i} className="border-b"><td colSpan={6} className="px-5 py-3"><Skeleton className="h-8 w-full" /></td></tr>)}
              {shown.map((c) => {
                const o = OUTCOME[outcomeOf(c)];
                return (
                  <tr key={c.id} onClick={() => go('calls', c.id)} className="cursor-pointer border-b align-top last:border-0 hover:bg-tile [&>td]:py-3 [&>td]:pr-4 [&>td:first-child]:pl-5">
                    <td><button className="text-left font-medium hover:text-brand-ink">{callerName(c)}</button>{c.caller_name && <span className="block whitespace-nowrap text-[13px] text-muted-foreground tabular">{fmtPhone(c.from_number)}</span>}</td>
                    <td className="tabular sm:whitespace-nowrap">{fmtWhen(c.started_at)}{c.direction !== 'inbound' && <span className="block text-[13px] text-muted-foreground">{c.direction === 'sms' ? 'Text' : 'Outbound'}</span>}</td>
                    <td className="max-lg:hidden">{TOPIC_LABEL[topicOf(c)]}</td>
                    <td className="max-xl:hidden">{handledBy(c, aiName)}</td>
                    <td className="text-muted-foreground tabular max-xl:hidden">{fmtDur(c.duration_seconds)}</td>
                    <td><Status tone={o.tone} className="text-[14px]">{o.label}</Status></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {callsLoaded && !rows.length && <Empty title="No calls match">{filtersOn || seg !== 'all' ? 'Try clearing the filters or picking a longer date range.' : `No calls in ${RANGE_LABEL[range].toLowerCase()}.`}</Empty>}
        {rows.length > PAGE && (
          <div className="flex items-center justify-between border-t px-4 py-2.5 text-[13px] text-muted-foreground">
            <span>{rows.length} calls</span>
            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" disabled={page === 0} onClick={() => setPage(page - 1)}><ChevronLeft /> Previous</Button>
              <span className="tabular">Page {page + 1} of {pages}</span>
              <Button variant="outline" size="sm" disabled={page >= pages - 1} onClick={() => setPage(page + 1)}>Next <ChevronRight /></Button>
            </div>
          </div>
        )}
      </div>

    </div>
  );
}

function Pick({ label, value, on, opts }: { label: string; value: string; on: (v: string) => void; opts: [string, string][] }) {
  return (
    <Select value={value} onValueChange={on}>
      <SelectTrigger className={cn('bg-surface', value !== 'any' && 'border-brand')} aria-label={label}>
        {value === 'any' ? label : <SelectValue />}
      </SelectTrigger>
      <SelectContent position="popper"><SelectItem value="any">Any</SelectItem>{opts.map(([k, l]) => <SelectItem key={k} value={k}>{l}</SelectItem>)}</SelectContent>
    </Select>
  );
}

function keep(c: CallRow, f: Filters, me: string): boolean {
  if (f.urgent && !isUrgent(c)) return false;
  if (f.outcome !== 'any' && outcomeOf(c) !== (f.outcome as Outcome)) return false;
  if (f.topic !== 'any' && topicOf(c) !== f.topic) return false;
  const s = c.duration_seconds ?? 0;
  if (f.length === 'short' && !(s < 60)) return false;
  if (f.length === 'mid' && !(s >= 60 && s <= 180)) return false;
  if (f.length === 'long' && !(s > 180)) return false;
  if (f.language !== 'any' && (c.language || 'en') !== f.language) return false;
  if (f.sentiment !== 'any' && c.sentiment !== f.sentiment) return false;
  if (f.owner === 'me' && c.assigned_to !== me) return false;
  if (f.owner === 'none' && c.assigned_to) return false;
  if (!['any', 'me', 'none'].includes(f.owner) && c.assigned_to !== f.owner) return false;
  const st = c.follow_up_status || 'none';
  if (f.follow === 'open' && st !== 'open') return false;
  if (f.follow === 'done' && !['booked', 'called_back', 'closed'].includes(st)) return false;
  if (f.follow === 'none' && st !== 'none') return false;
  const q = f.q.trim().toLowerCase();
  if (q && ![c.caller_name, c.reason, c.summary, TOPIC_LABEL[topicOf(c)], OUTCOME[outcomeOf(c)].label, c.from_number, fmtPhone(c.from_number)].some((x) => (x || '').toLowerCase().includes(q))) return false;
  return true;
}
