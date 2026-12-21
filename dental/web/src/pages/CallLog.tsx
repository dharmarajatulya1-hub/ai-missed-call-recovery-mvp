import * as React from 'react';
import { ArrowDown, ArrowUp, Bot, ChevronLeft, ChevronRight, Download, ListChecks, PhoneIncoming, PhoneMissed, Search, X } from 'lucide-react';
import { api, type CallRow } from '@/lib/api';
import { useApp, RANGE_LABEL, type View } from '@/lib/store';
import { useToast } from '@/components/toast';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet';
import { Empty, Pill } from '@/components/bits';
import { HeadIcon, IconChip, pct, TOPIC_LABEL } from '@/components/dash';
import { callerName, downloadCallsCsv, fmtDur, fmtPhone, fmtWhen, isOpen, isUrgent } from '@/lib/format';
import { handledBy, inRange, inSegment, OUTCOME, outcomeOf, rangeWindow, SEGMENTS, topicOf, type Outcome, type Segment, whilePaused } from '@/lib/calls';
import { cn } from '@/lib/utils';
import { Detail } from './Calls';

/*
 * The call log: every call and text in the top-bar date range as a table, with filters and a drawer for one call.
 * All real data (the last 30 days the app already loads). The drawer is the same call view as the inbox.
 */
type Filters = { q: string; outcome: string; topic: string; length: string; language: string; sentiment: string; owner: string; follow: string; urgent: boolean };
const NONE: Filters = { q: '', outcome: 'any', topic: 'any', length: 'any', language: 'any', sentiment: 'any', owner: 'any', follow: 'any', urgent: false };
const PAGE = 25;
const LANG: Record<string, string> = { en: 'English', es: 'Spanish' };

export function CallLog({ id, go, modeSwitch }: { id: string | null; go: (v: View, id?: string | null) => void; modeSwitch: React.ReactNode }) {
  const { calls, callsLoaded, range, me, aiName, office, offices } = useApp();
  const toast = useToast();
  const [seg, setSeg] = React.useState<Segment>('all');
  const [f, setF] = React.useState<Filters>(NONE);
  const [sort, setSort] = React.useState<{ by: 'time' | 'length'; desc: boolean }>({ by: 'time', desc: true });
  const [page, setPage] = React.useState(0);
  const set = (p: Partial<Filters>) => { setF((x) => ({ ...x, ...p })); setPage(0); };

  const w = React.useMemo(() => rangeWindow(range), [range, calls]);
  const inPeriod = React.useMemo(() => calls.filter((c) => inRange(c, w)), [calls, w]);
  const owners = React.useMemo(() => [...new Set(calls.map((c) => c.assigned_to).filter(Boolean) as string[])].sort(), [calls]);
  const languages = React.useMemo(() => [...new Set(calls.map((c) => c.language || 'en'))].sort(), [calls]);
  const match = React.useCallback((c: CallRow) => keep(c, f, me.email), [f, me.email]);
  const filtered = React.useMemo(() => inPeriod.filter(match), [inPeriod, match]);
  const rows = React.useMemo(() => {
    const l = filtered.filter((c) => inSegment(c, seg));
    const k = (c: CallRow) => (sort.by === 'time' ? Date.parse(c.started_at) : c.duration_seconds ?? -1);
    return [...l].sort((a, b) => (sort.desc ? k(b) - k(a) : k(a) - k(b)));
  }, [filtered, seg, sort]);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE));
  const shown = rows.slice(page * PAGE, page * PAGE + PAGE);

  const voice = inPeriod.filter((c) => c.direction !== 'sms');
  const inbound = voice.filter((c) => c.direction === 'inbound');
  const byAi = inbound.filter((c) => c.outcome !== 'abandoned' && !['transferred', 'warm_transfer'].includes(c.outcome || ''));
  const hungUp = voice.filter((c) => c.outcome === 'abandoned' && !whilePaused(c)).length;
  const open = inPeriod.filter(isOpen).length;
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
      const out = all.filter((c) => inRange(c, w) && match(c) && inSegment(c, seg));
      downloadCallsCsv(out, (oid) => offices.find((o) => o.id === oid)?.name || '');
      toast(`${out.length} ${out.length === 1 ? 'call' : 'calls'} exported`);
    } catch { toast('Export failed', { error: true }); } finally { setExporting(false); }
  };

  const sortBy = (by: 'time' | 'length') => setSort((s) => ({ by, desc: s.by === by ? !s.desc : true }));
  const SortIcon = ({ by }: { by: 'time' | 'length' }) => sort.by !== by ? null : sort.desc ? <ArrowDown className="size-3" /> : <ArrowUp className="size-3" />;

  return (
    <div className="min-h-full bg-ground"><div className="mx-auto max-w-[1400px] px-4 py-5 md:px-7">
      <div className="flex flex-wrap items-start gap-3">
        <HeadIcon><PhoneIncoming /></HeadIcon>
        <div className="min-w-0 flex-1">
          <h1 className="text-[22px] font-bold tracking-tight">Calls</h1>
          <p className="mt-0.5 text-muted-foreground">Every call and text with its summary, transcript and next step. {RANGE_LABEL[range]}.</p>
        </div>
        {modeSwitch}
        <Button variant="outline" size="sm" onClick={exportCsv} disabled={!rows.length || exporting}><Download /> {exporting ? 'Exporting…' : 'Export CSV'}</Button>
      </div>

      <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat tone="blue" icon={<PhoneIncoming />} label="Calls in this period" value={voice.length} sub={`${inbound.length} in · ${voice.length - inbound.length} out`} onClick={() => { setSeg('all'); set(NONE); }} />
        <Stat tone="violet" icon={<Bot />} label={`Handled by ${aiName}`} value={`${pct(byAi.length, inbound.length)}%`} sub={`${byAi.length} of ${inbound.length} inbound`} onClick={() => setSeg('inbound')} />
        <Stat tone="rose" icon={<PhoneMissed />} label="Hung up" value={hungUp} sub="Before the call ended" onClick={() => setSeg('hung_up')} />
        <Stat tone="amber" icon={<ListChecks />} label="Follow-up open" value={open} sub="Still needs a person" onClick={() => { setSeg('all'); set({ ...NONE, follow: 'open' }); }} />
      </div>

      <div className="mt-4 flex gap-1 overflow-x-auto rounded-xl bg-surface p-1 shadow-card">
        {(Object.keys(SEGMENTS) as Segment[]).map((s) => {
          const n = filtered.filter((c) => inSegment(c, s)).length;
          return (
            <button key={s} onClick={() => { setSeg(s); setPage(0); }} className={cn('flex h-8 flex-none items-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-[13px] font-medium',
              seg === s ? 'bg-brand text-white' : 'text-muted-foreground hover:bg-accent hover:text-foreground')}>
              {SEGMENTS[s]}<span className={cn('rounded-full px-1.5 text-[11px] tabular', seg === s ? 'bg-white/20' : 'bg-sel')}>{n}</span>
            </button>
          );
        })}
      </div>

      <div className="mt-3 rounded-xl bg-surface p-3 shadow-card">
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          <div className="relative sm:col-span-2 lg:col-span-1"><Search className="absolute left-2.5 top-2.5 size-4 text-faint" />
            <Input value={f.q} onChange={(e) => set({ q: e.target.value })} placeholder="Name, number or reason" className="pl-8" aria-label="Search calls" /></div>
          <Pick label="Outcome" value={f.outcome} on={(v) => set({ outcome: v })} opts={Object.entries(OUTCOME).map(([k, o]) => [k, o.label])} />
          <Pick label="Called about" value={f.topic} on={(v) => set({ topic: v })} opts={Object.entries(TOPIC_LABEL)} />
          <Pick label="Length" value={f.length} on={(v) => set({ length: v })} opts={[['short', 'Under 1 minute'], ['mid', '1 to 3 minutes'], ['long', 'Over 3 minutes']]} />
          <Pick label="Language" value={f.language} on={(v) => set({ language: v })} opts={languages.map((l) => [l, LANG[l] || l])} />
          <Pick label="Mood" value={f.sentiment} on={(v) => set({ sentiment: v })} opts={[['positive', 'Positive'], ['neutral', 'Neutral'], ['negative', 'Negative']]} />
          <Pick label="Assigned to" value={f.owner} on={(v) => set({ owner: v })} opts={[['me', 'Me'], ['none', 'Nobody yet'], ...owners.filter((o) => o !== me.email).map((o) => [o, o.split('@')[0]] as [string, string])]} />
          <Pick label="Follow-up" value={f.follow} on={(v) => set({ follow: v })} opts={[['open', 'Open'], ['done', 'Done'], ['none', 'None needed']]} />
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-3 text-[13px]">
          <label className="flex cursor-pointer items-center gap-2"><input type="checkbox" checked={f.urgent} onChange={(e) => set({ urgent: e.target.checked })} className="size-4 accent-[var(--red)]" /> Urgent calls only</label>
          {filtersOn && <button onClick={() => set(NONE)} className="flex items-center gap-1 text-muted-foreground hover:text-foreground"><X className="size-3.5" /> Clear filters</button>}
          <span className="ml-auto text-muted-foreground tabular">{rows.length} {rows.length === 1 ? 'call' : 'calls'}</span>
        </div>
      </div>

      <div className="mt-3 overflow-hidden rounded-xl bg-surface shadow-card">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1040px] text-[13.5px]">
            <thead className="border-b bg-tile/60 text-left text-[11.5px] font-semibold uppercase tracking-wide text-faint">
              <tr>
                <th className="px-4 py-2.5">Patient / caller</th><th className="px-3 py-2.5">Direction</th>
                <th className="px-3 py-2.5"><button onClick={() => sortBy('time')} className="flex items-center gap-1 uppercase">Date and time <SortIcon by="time" /></button></th>
                <th className="px-3 py-2.5">Handled by</th><th className="px-3 py-2.5">Called about</th>
                <th className="px-3 py-2.5"><button onClick={() => sortBy('length')} className="flex items-center gap-1 uppercase">Length <SortIcon by="length" /></button></th>
                <th className="px-3 py-2.5">Outcome</th><th className="px-3 py-2.5">Mood</th><th className="px-3 py-2.5">Assigned</th><th className="px-3 py-2.5" />
              </tr>
            </thead>
            <tbody>
              {!callsLoaded && [0, 1, 2, 3, 4, 5].map((i) => <tr key={i} className="border-b"><td colSpan={10} className="px-4 py-3"><Skeleton className="h-8 w-full" /></td></tr>)}
              {shown.map((c) => {
                const o = OUTCOME[outcomeOf(c)];
                return (
                  <tr key={c.id} onClick={() => go('calls', c.id)} className={cn('cursor-pointer border-b last:border-0 hover:bg-accent/60', c.id === id && 'bg-sel')}>
                    <td className="px-4 py-2.5">
                      <div className="flex items-center gap-1.5 font-semibold">{callerName(c)}{isUrgent(c) && <Pill tone="red">Urgent</Pill>}</div>
                      <div className="text-xs text-muted-foreground tabular">{c.caller_name ? fmtPhone(c.from_number) : ''}</div>
                    </td>
                    <td className="px-3 py-2.5 text-muted-foreground">{c.direction === 'sms' ? 'Text' : c.direction === 'outbound' ? 'Outbound' : 'Inbound'}</td>
                    <td className="whitespace-nowrap px-3 py-2.5 tabular">{fmtWhen(c.started_at)}</td>
                    <td className="px-3 py-2.5">{handledBy(c, aiName)}</td>
                    <td className="px-3 py-2.5">{TOPIC_LABEL[topicOf(c)]}</td>
                    <td className="px-3 py-2.5 tabular text-muted-foreground">{fmtDur(c.duration_seconds) || '—'}</td>
                    <td className="px-3 py-2.5"><Pill tone={o.tone} dot>{o.label}</Pill></td>
                    <td className="px-3 py-2.5">{c.sentiment ? <span className={cn('capitalize', c.sentiment === 'negative' ? 'text-red' : c.sentiment === 'positive' ? 'text-green' : 'text-muted-foreground')}>{c.sentiment}</span> : <span className="text-faint">—</span>}</td>
                    <td className="px-3 py-2.5 text-muted-foreground">{c.assigned_to ? (c.assigned_to === me.email ? 'You' : c.assigned_to.split('@')[0]) : '—'}</td>
                    <td className="px-3 py-2.5 text-right"><span className="whitespace-nowrap text-[13px] font-medium text-brand">View call</span></td>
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

      <Sheet open={!!id} onOpenChange={(o) => { if (!o) go('calls'); }}>
        <SheetContent side="right" className="w-full gap-0 p-0 sm:max-w-[720px]">
          <SheetTitle className="sr-only">Call details</SheetTitle>
          {id && <Detail key={id} id={id} go={go} compact />}
        </SheetContent>
      </Sheet>
    </div></div>
  );
}

function Stat({ tone, icon, label, value, sub, onClick }: { tone: 'blue' | 'violet' | 'rose' | 'amber'; icon: React.ReactNode; label: string; value: React.ReactNode; sub: string; onClick: () => void }) {
  return (
    <button onClick={onClick} className="flex items-start gap-3 rounded-xl bg-surface p-4 text-left shadow-card transition-shadow hover:ring-1 hover:ring-brand/30">
      <IconChip tone={tone}>{icon}</IconChip>
      <div className="min-w-0">
        <div className="text-[12.5px] text-muted-foreground">{label}</div>
        <div className="text-[24px] font-bold leading-tight tracking-tight tabular">{value}</div>
        <div className="text-xs text-faint">{sub}</div>
      </div>
    </button>
  );
}

function Pick({ label, value, on, opts }: { label: string; value: string; on: (v: string) => void; opts: [string, string][] }) {
  return (
    <Select value={value} onValueChange={on}>
      <SelectTrigger className={cn('w-full', value !== 'any' && 'border-brand/50 bg-brand-soft/40')} aria-label={label}>
        <span className="mr-1 text-faint">{label}:</span><SelectValue />
      </SelectTrigger>
      <SelectContent><SelectItem value="any">Any</SelectItem>{opts.map(([k, l]) => <SelectItem key={k} value={k}>{l}</SelectItem>)}</SelectContent>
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
  if (q && ![c.caller_name, c.reason, c.summary, c.from_number, fmtPhone(c.from_number)].some((x) => (x || '').toLowerCase().includes(q))) return false;
  return true;
}
