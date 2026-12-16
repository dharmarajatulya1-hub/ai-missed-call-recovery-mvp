import * as React from 'react';
import { ExternalLink, FlaskConical, Pause, PhoneOutgoing, ShieldCheck, Sparkles } from 'lucide-react';
import { api, type Campaign, type OutreachInfo } from '@/lib/api';
import { useApp } from '@/lib/store';
import { useToast } from '@/components/toast';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Empty, Fold, Pill, SampleTag, Section } from '@/components/bits';
import { ago } from '@/lib/format';
import { cn } from '@/lib/utils';

/*
 * Outreach (recall calls). Real: the office's lists and their progress, and Pause.
 * Starting or resuming a list stays in the classic view for now (its upload, consent and review steps are there).
 * "Suggested lists" and the recall funnel are SAMPLE DATA until the practice-system recall feed is connected.
 */
export function OutreachPage() {
  const { office, aiName } = useApp();
  const toast = useToast();
  const [info, setInfo] = React.useState<OutreachInfo | null>(null);
  const [err, setErr] = React.useState(false);
  const load = React.useCallback(() => api.outreach(office.id).then(setInfo).catch(() => setErr(true)), [office.id]);
  React.useEffect(() => { setInfo(null); load(); }, [load]);

  const mine = info?.campaigns.filter((c) => c.office_id === office.id) || [];
  const active = mine.filter((c) => c.status === 'running' || c.status === 'paused' || c.status === 'scheduled');
  const done = mine.filter((c) => !active.includes(c));
  const canManage = !!info?.can_manage.includes(office.id);

  const pause = async (c: Campaign) => {
    try { await api.campaignStatus(c.id, 'paused'); toast(`Paused “${c.name}”`); load(); } catch { toast('Could not pause. Try again.', { error: true }); }
  };

  return (
    <div className="mx-auto max-w-[1000px] px-4 py-6 md:px-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-[20px] font-bold tracking-tight">Campaigns</h1>
          <p className="mt-0.5 text-muted-foreground">{aiName} calls overdue patients. You approve every list.</p>
        </div>
        <Button variant="outline" size="sm" onClick={() => location.assign('/app/classic#outreach')}>Upload a list <ExternalLink /></Button>
      </div>

      {info && (
        <div className={cn('mt-4 flex items-center gap-2 text-[13px]', info.status.live ? 'text-green' : 'text-amber')}>
          {info.status.live ? <PhoneOutgoing className="size-3.5 flex-none" /> : <FlaskConical className="size-3.5 flex-none" />}
          <span>{info.status.live ? 'Live: approved lists call real patients.'
            : info.status.enabled ? `Test mode: calls go only to ${info.status.test_numbers} test number${info.status.test_numbers === 1 ? '' : 's'}.`
            : 'Off: no calls are made. You can still upload and review lists.'}</span>
        </div>
      )}

      <Section title="Calling now" className="mt-6">
        {!info && !err && <Skeleton className="h-32 w-full" />}
        {err && <Empty title="Could not load outreach" />}
        {info && !active.length && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl p-4 shadow-surface">
            <div><div className="font-medium">No list is calling</div><div className="text-[13px] text-muted-foreground">Next step: upload a recall list.</div></div>
            <Button size="sm" onClick={() => location.assign('/app/classic#outreach')}>Upload a list <ExternalLink /></Button>
          </div>
        )}
        <div className="space-y-3">{active.map((c) => <CampaignCard key={c.id} c={c} canPause={canManage && c.status === 'running'} onPause={() => pause(c)} />)}</div>
      </Section>

      {done.length > 0 && (
        <Fold title="Finished lists" hint={done.length}>
          <div className="overflow-hidden rounded-xl shadow-surface">
            <table className="w-full text-[13px]">
              <thead className="text-left text-xs text-muted-foreground"><tr className="border-b"><th className="px-3 py-2 font-normal">List</th><th className="px-3 py-2 font-normal">Patients</th><th className="px-3 py-2 font-normal">Reached</th><th className="hidden px-3 py-2 font-normal sm:table-cell">Want a visit</th><th className="hidden px-3 py-2 font-normal sm:table-cell">Started</th></tr></thead>
              <tbody className="divide-y">{done.map((c) => (
                <tr key={c.id}><td className="px-3 py-2.5">{c.name} <span className="ml-1 text-xs text-muted-foreground">{c.status}</span></td><td className="px-3 py-2.5 tabular">{c.summary.total}</td><td className="px-3 py-2.5 tabular">{c.summary.reached}</td><td className="hidden px-3 py-2.5 tabular sm:table-cell">{c.summary.requested}</td><td className="hidden px-3 py-2.5 text-muted-foreground sm:table-cell">{ago(c.created_at)}</td></tr>
              ))}</tbody>
            </table>
          </div>
        </Fold>
      )}

      <Fold title="Preview: what you'll see once your practice system is connected" hint={<SampleTag>Sample · not your data</SampleTag>}>
        <div className="mb-2 flex items-center gap-1.5 text-xs text-muted-foreground"><Sparkles className="size-3.5" />Suggested lists</div>
        <div className="grid gap-3 md:grid-cols-2">
          <Proposal title="Overdue cleanings" count={42} note="Last cleaning 7–12 months ago" left="6 left out (no consent, opted out, balance hold)" />
          <Proposal title="Unscheduled crowns" count={11} note="Planned, never booked" left="2 left out (declined)" />
        </div>
        <div className="mb-2 mt-5 text-xs text-muted-foreground">Recall funnel · last 90 days</div>
        <div className="grid grid-cols-5 gap-2 rounded-xl p-4 shadow-surface">
          {[['Due', 180], ['Called', 132], ['Reached', 74], ['Want a visit', 39], ['Booked', 31]].map(([l, n], i) => (
            <div key={l as string}>
              <div className="h-16 rounded-md bg-tile"><div className="h-full rounded-md bg-brand-soft" style={{ width: '100%', clipPath: `inset(${100 - ((n as number) / 180) * 100}% 0 0 0)` }} /></div>
              <div className="mt-1.5 text-[16px] font-medium tabular text-muted-foreground">{n}</div>
              <div className="text-xs text-muted-foreground">{l}{i > 0 && ` · ${Math.round(((n as number) / 180) * 100)}%`}</div>
            </div>
          ))}
        </div>
        <p className="mt-2 text-xs text-muted-foreground">Made-up patients and numbers.</p>
      </Fold>

      <Fold title={`Rules ${aiName} always follows`}>
        <ul className="grid gap-1.5 text-[13px] text-muted-foreground sm:grid-cols-2">
          {['9 AM–8 PM patient time, Mon–Sat', 'At most 1 call a day, 3 a week', 'Stops for good when asked', 'Only patients who agreed to be contacted',
            'Calls only, no texts'].map((r) => <li key={r} className="flex items-center gap-2"><ShieldCheck className="size-3.5 flex-none text-brand-ink" />{r}</li>)}
        </ul>
      </Fold>
    </div>
  );
}

function CampaignCard({ c, canPause, onPause }: { c: Campaign; canPause: boolean; onPause: () => void }) {
  const s = c.summary;
  const steps: [string, number][] = [['Patients', s.total], ['Called', s.called], ['Reached', s.reached], ['Want a visit', s.requested]];
  return (
    <div className="rounded-xl p-4 shadow-surface">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{c.name}</span>
        <Pill tone={c.status === 'running' ? 'green' : 'amber'} dot>{c.status === 'running' ? 'Calling' : c.status === 'paused' ? 'Paused' : c.status}</Pill>
        <span className="text-xs text-muted-foreground">started {ago(c.started_at || c.created_at)} by {c.created_by.split('@')[0]}</span>
        <div className="ml-auto flex gap-2">
          {canPause && <Button size="sm" variant="outline" onClick={onPause}><Pause /> Pause</Button>}
          {c.status === 'paused' && <Button size="sm" variant="ghost" onClick={() => location.assign('/app/classic#outreach')}>Resume in classic view <ExternalLink /></Button>}
        </div>
      </div>
      <div className="mt-4 grid grid-cols-4 gap-2">
        {steps.map(([l, n]) => (
          <div key={l}>
            <div className="h-1.5 overflow-hidden rounded-full bg-tile"><div className="h-full rounded-full bg-brand" style={{ width: `${s.total ? (n / s.total) * 100 : 0}%` }} /></div>
            <div className="mt-1.5 text-[18px] font-medium leading-tight tabular">{n}</div><div className="text-xs text-muted-foreground">{l}</div>
          </div>
        ))}
      </div>
      <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span>{s.queued} waiting</span><span>{s.voicemail} voicemail</span><span>{s.no_answer} no answer</span><span>{s.opted_out} opted out</span>{!!s.blocked && <span>{s.blocked} skipped</span>}
      </div>
    </div>
  );
}

function Proposal({ title, count, note, left }: { title: string; count: number; note: string; left: string }) {
  return (
    <div className="rounded-xl border border-dashed p-4">
      <div className="flex items-center gap-2"><span className="font-medium">{title}</span><span className="ml-auto text-[18px] font-medium tabular text-muted-foreground">{count}</span></div>
      <p className="mt-1 text-[13px] text-muted-foreground">{note}</p>
      <p className="mt-2 text-xs text-faint">{left}</p>
      <Button size="sm" variant="outline" className="mt-3" disabled>Review · coming soon</Button>
    </div>
  );
}
