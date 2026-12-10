import * as React from 'react';
import { ExternalLink, FlaskConical, Pause, PhoneOutgoing, ShieldCheck, Sparkles } from 'lucide-react';
import { api, type Campaign, type OutreachInfo } from '@/lib/api';
import { useApp } from '@/lib/store';
import { useToast } from '@/components/toast';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Empty, Pill, SampleTag, Section } from '@/components/bits';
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
    <div className="mx-auto max-w-[1100px] px-4 py-6 md:px-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-[22px] font-bold tracking-tight">Outreach</h1>
          <p className="mt-0.5 max-w-[620px] text-muted-foreground">{aiName} calls patients who are due for a cleaning or have unscheduled treatment, and books them in. You approve every list before anyone is called.</p>
        </div>
        <Button variant="outline" size="sm" onClick={() => location.assign('/app/classic#outreach')}>Upload a list <ExternalLink /></Button>
      </div>

      {info && (
        <div className={cn('mt-5 flex items-start gap-2.5 rounded-xl p-3 text-[13.5px]', info.status.live ? 'bg-green-soft text-green' : 'bg-amber-soft text-amber')}>
          {info.status.live ? <PhoneOutgoing className="mt-0.5 size-4 flex-none" /> : <FlaskConical className="mt-0.5 size-4 flex-none" />}
          <div>{info.status.live ? <><b>Live.</b> Approved lists call real patients during calling hours.</>
            : info.status.enabled ? <><b>Test mode.</b> Calls only go to {info.status.test_numbers} test number{info.status.test_numbers === 1 ? '' : 's'}. No patient is called.</>
            : <><b>Off.</b> No outreach calls are made. Lists can be uploaded and reviewed.</>}</div>
        </div>
      )}

      <Section title="Calling now">
        {!info && !err && <Skeleton className="h-32 w-full" />}
        {err && <Empty title="Could not load outreach" />}
        {info && !active.length && <Empty title="No list is calling right now">Upload a recall list from your practice system to start.</Empty>}
        <div className="space-y-3">{active.map((c) => <CampaignCard key={c.id} c={c} canPause={canManage && c.status === 'running'} onPause={() => pause(c)} />)}</div>
      </Section>

      <Section title="Suggested lists" icon={<Sparkles className="size-3.5" />} action={<SampleTag>Sample · not your data</SampleTag>}>
        <div className="grid gap-3 md:grid-cols-2">
          <Proposal title="Overdue cleanings" count={42} note="Last cleaning 7–12 months ago, nothing booked, has a mobile number." left="6 left out: asked not to be called (2), no consent on file (3), balance hold (1)" />
          <Proposal title="Unscheduled crowns" count={11} note="Crown planned in the last 6 months and never booked." left="2 left out: treatment declined in notes" />
        </div>
        <p className="mt-2 text-xs text-faint">Example of what {aiName} will suggest once your practice system's recall list is connected. These patients and numbers are made up.</p>
      </Section>

      <Section title="Recall funnel · last 90 days" action={<SampleTag />}>
        <div className="grid grid-cols-5 gap-2 rounded-xl p-4 shadow-surface">
          {[['Due', 180], ['Called', 132], ['Reached', 74], ['Want a visit', 39], ['Booked', 31]].map(([l, n], i) => (
            <div key={l as string}>
              <div className="h-20 rounded-md bg-tile"><div className="h-full rounded-md bg-brand-soft" style={{ width: '100%', clipPath: `inset(${100 - ((n as number) / 180) * 100}% 0 0 0)` }} /></div>
              <div className="mt-1.5 text-[18px] font-bold tabular text-muted-foreground">{n}</div>
              <div className="text-xs text-muted-foreground">{l}{i > 0 && ` · ${Math.round(((n as number) / 180) * 100)}%`}</div>
            </div>
          ))}
        </div>
      </Section>

      {done.length > 0 && (
        <Section title="Finished lists">
          <div className="overflow-hidden rounded-xl shadow-surface">
            <table className="w-full text-[13px]">
              <thead className="bg-tile text-left text-xs text-faint"><tr><th className="px-3 py-2 font-semibold">List</th><th className="px-3 py-2 font-semibold">Patients</th><th className="px-3 py-2 font-semibold">Reached</th><th className="hidden px-3 py-2 font-semibold sm:table-cell">Want a visit</th><th className="hidden px-3 py-2 font-semibold sm:table-cell">Started</th></tr></thead>
              <tbody className="divide-y">{done.map((c) => (
                <tr key={c.id}><td className="px-3 py-2.5 font-medium">{c.name} <Pill tone="grey" className="ml-1">{c.status}</Pill></td><td className="px-3 py-2.5 tabular">{c.summary.total}</td><td className="px-3 py-2.5 tabular">{c.summary.reached}</td><td className="hidden px-3 py-2.5 tabular sm:table-cell">{c.summary.requested}</td><td className="hidden px-3 py-2.5 text-muted-foreground sm:table-cell">{ago(c.created_at)}</td></tr>
              ))}</tbody>
            </table>
          </div>
        </Section>
      )}

      <Section title={`Rules ${aiName} always follows`} icon={<ShieldCheck className="size-3.5" />}>
        <ul className="grid gap-2 text-[13.5px] sm:grid-cols-2">
          {['Calls only 9 am – 8 pm patient time, Monday to Saturday.', 'At most one call a day and three a week to any number.',
            'Stops for good the moment someone asks not to be called.', 'Only calls patients your office says agreed to be contacted.',
            'Texting is off. Calls only.'].map((r) => <li key={r} className="flex gap-2 rounded-lg bg-tile px-3 py-2"><ShieldCheck className="mt-0.5 size-4 flex-none text-brand" />{r}</li>)}
        </ul>
      </Section>
    </div>
  );
}

function CampaignCard({ c, canPause, onPause }: { c: Campaign; canPause: boolean; onPause: () => void }) {
  const s = c.summary;
  const steps: [string, number][] = [['Patients', s.total], ['Called', s.called], ['Reached', s.reached], ['Want a visit', s.requested]];
  return (
    <div className="rounded-xl p-4 shadow-surface">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold">{c.name}</span>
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
            <div className="mt-1.5 text-[20px] font-bold leading-tight tabular">{n}</div><div className="text-xs text-muted-foreground">{l}</div>
          </div>
        ))}
      </div>
      <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span>{s.queued} waiting</span><span>{s.voicemail} voicemail</span><span>{s.no_answer} no answer</span><span>{s.opted_out} asked not to be called</span>{!!s.blocked && <span>{s.blocked} skipped by the rules</span>}
      </div>
    </div>
  );
}

function Proposal({ title, count, note, left }: { title: string; count: number; note: string; left: string }) {
  return (
    <div className="rounded-xl border border-dashed p-4">
      <div className="flex items-center gap-2"><span className="font-semibold">{title}</span><span className="ml-auto text-[20px] font-bold tabular text-muted-foreground">{count}</span></div>
      <p className="mt-1 text-[13px] text-muted-foreground">{note}</p>
      <p className="mt-2 text-xs text-faint">{left}</p>
      <Button size="sm" variant="outline" className="mt-3" disabled>Review list · coming soon</Button>
    </div>
  );
}
