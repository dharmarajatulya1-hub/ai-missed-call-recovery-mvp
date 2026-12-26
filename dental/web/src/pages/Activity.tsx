import * as React from 'react';
import { ArrowRight } from 'lucide-react';
import { useApp, type View } from '@/lib/store';
import { actionText, teamApi, type AuditEntry } from '@/lib/team-api';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Empty } from '@/components/bits';
import { Page, PageHead, SegTabs } from '@/components/dash';
import { dayLabel, fmtTime } from '@/lib/format';

type Kind = 'all' | 'changes' | 'views';
const LOOKED = /^(view_|list_|play_recording|admin_usage|text_counts|lab_viewed|lab_opened)/;
const DAYS: Record<string, string> = { 1: 'Last 24 hours', 7: 'Last 7 days', 30: 'Last 30 days' };

/** The audit trail: who opened or changed what, newest first. The server keeps it; nobody can edit it here. */
export function ActivityPage({ go }: { go: (v: View, id?: string | null) => void }) {
  const { office } = useApp();
  const [rows, setRows] = React.useState<AuditEntry[] | null>(null);
  const [failed, setFailed] = React.useState(false);
  const [days, setDays] = React.useState('7'); const [who, setWho] = React.useState('all'); const [kind, setKind] = React.useState<Kind>('changes');
  React.useEffect(() => { let on = true; setRows(null); setFailed(false); teamApi.audit(office.id, Number(days)).then((r) => on && setRows(r.entries)).catch(() => on && setFailed(true)); return () => { on = false; }; }, [office.id, days]);
  const people = [...new Set((rows || []).map((r) => r.who))].sort();
  const list = (rows || []).filter((r) => (who === 'all' || r.who === who) && (kind === 'all' || LOOKED.test(r.action) === (kind === 'views')));
  let last = '';
  return (
    <Page>
      <PageHead title="Activity log">
        <Select value={people.includes(who) ? who : 'all'} onValueChange={setWho}><SelectTrigger className="bg-surface" aria-label="Person"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all">Everyone</SelectItem>{people.map((p) => <SelectItem key={p} value={p}>{p}</SelectItem>)}</SelectContent></Select>
        <Select value={days} onValueChange={setDays}><SelectTrigger className="bg-surface" aria-label="Period"><SelectValue /></SelectTrigger><SelectContent>{Object.entries(DAYS).map(([k, l]) => <SelectItem key={k} value={k}>{l}</SelectItem>)}</SelectContent></Select>
      </PageHead>
      <SegTabs label="Kind of activity" value={kind} onChange={setKind} items={[['changes', 'Changes'], ['views', 'Opened or played'], ['all', 'Everything']]} />
      <div className="mt-4 rounded-[14px] border bg-surface px-5">
        {failed ? <Empty title="Could not load the activity log">Check your connection and open this page again.</Empty>
          : !rows ? <div className="space-y-3 py-5">{[0, 1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-8 w-full" />)}</div>
          : !list.length ? <Empty title="Nothing in this period" />
          : list.map((e, i) => { const d = dayLabel(e.at); const head = d !== last; last = d; return (
            <React.Fragment key={i}>
              {head && <h2 className={(i ? 'border-t pt-6' : 'pt-4') + ' pb-2 text-[16px] font-bold tracking-[-.01em]'}>{d}</h2>}
              <div className="grid grid-cols-[72px_minmax(0,1fr)_auto] gap-x-4 border-t py-2.5 sm:grid-cols-[84px_190px_minmax(0,1fr)_auto]">
                <span className="text-muted-foreground tabular">{fmtTime(e.at)}</span><span className="truncate font-medium max-sm:col-span-2">{e.who}</span>
                <span className="max-sm:col-start-2">{actionText(e)}</span>
                {e.call_id ? <button onClick={() => go('calls', e.call_id)} aria-label="Open this call" className="flex items-center gap-1 font-medium text-brand-ink hover:underline">Open <ArrowRight className="size-3.5" /></button> : <span />}
              </div>
            </React.Fragment>); })}
      </div>
      {rows?.length === 300 && <p className="mt-3 text-muted-foreground">Showing the latest 300 entries.</p>}
    </Page>
  );
}
