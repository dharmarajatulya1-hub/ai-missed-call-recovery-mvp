import * as React from 'react';
import { CalendarCheck, Megaphone, PhoneOutgoing, ShieldCheck, Upload, Users } from 'lucide-react';
import { api, type OutreachInfo } from '@/lib/api';
import { useApp } from '@/lib/store';
import { CAMP_LABEL, CAMP_TONE, CampaignReview, NewCampaign } from './CampaignFlow';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Empty, Pill } from '@/components/bits';
import { Card, DemoTag, PageHead, StatCard } from '@/components/dash';
import { ago } from '@/lib/format';
import { cn } from '@/lib/utils';

/*
 * Outreach (recall calls). Real: the office's lists and their progress, and Pause.
 * Upload, review, start, pause, resume and cancel live in CampaignFlow.tsx (same API and checks as the classic tab).
 * "Suggested lists" and the recall funnel are SAMPLE DATA until the practice-system recall feed is connected.
 */
export function OutreachPage() {
  const { office, aiName } = useApp();
  const [info, setInfo] = React.useState<OutreachInfo | null>(null);
  const [pick, setPick] = React.useState<string | null>(null);
  const [newOpen, setNewOpen] = React.useState(false);
  const [err, setErr] = React.useState(false);
  const load = React.useCallback(() => api.outreach(office.id).then(setInfo).catch(() => setErr(true)), [office.id]);
  React.useEffect(() => { setInfo(null); load(); }, [load]);

  const mine = info?.campaigns.filter((c) => c.office_id === office.id) || [];
  const active = mine.filter((c) => ['running', 'paused', 'scheduled', 'draft'].includes(c.status));
  const done = mine.filter((c) => !active.includes(c));
  const canManage = !!info?.can_manage.includes(office.id);


  const all = [...active, ...done];
  const sel = all.find((c) => c.id === pick) || active[0] || done[0] || null;
  const sum = (k: 'total' | 'queued' | 'called' | 'reached' | 'requested') => mine.reduce((n, c) => n + (c.summary[k] || 0), 0);
  const upload = () => setNewOpen(true);

  return (
    <div className="mx-auto max-w-[1400px] space-y-4 px-4 py-6 md:px-8">
      <PageHead icon={<Megaphone />} title="Campaigns" sub={`Recall and reactivation calls. ${aiName} calls overdue patients; you approve every list.`}
        tag={info && <Pill tone={info.status.live ? 'green' : info.status.enabled ? 'amber' : 'grey'} dot>{info.status.live ? 'Live' : info.status.enabled ? `Test mode · ${info.status.test_numbers} test number${info.status.test_numbers === 1 ? '' : 's'}` : 'Off'}</Pill>}>
        <Button size="sm" onClick={upload} disabled={!canManage} title={canManage ? undefined : 'Only the office owner can add a list'}><Upload /> Upload a list</Button>
      </PageHead>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard tone="blue" icon={<Megaphone />} label="Lists calling now" value={info ? active.filter((c) => c.status === 'running').length : '—'} sub={`${mine.length} lists in all`} />
        <StatCard tone="violet" icon={<Users />} label="Patients on lists" value={info ? sum('total') : '—'} sub={`${sum('queued')} still waiting`} />
        <StatCard tone="teal" icon={<PhoneOutgoing />} label="Reached" value={info ? sum('reached') : '—'} sub={`${sum('called')} called`} />
        <StatCard tone="green" icon={<CalendarCheck />} label="Want a visit" value={info ? sum('requested') : '—'} sub={`${pctOf(sum('requested'), sum('reached'))}% of reached`} />
      </div>

      <Card title="Your lists" sub="Every list your office approved, newest first.">
        {!info && !err && <div className="p-4"><Skeleton className="h-32 w-full" /></div>}
        {err && <Empty title="Could not load campaigns" />}
        {info && !all.length && (
          <Empty icon={<Megaphone className="size-5" />} title="No lists yet">
            <span className="block">Upload a recall list to start. {aiName} only calls patients who agreed to be contacted.</span>
            {canManage && <Button size="sm" className="mt-3" onClick={upload}><Upload /> Upload a list</Button>}
          </Empty>
        )}
        {all.length > 0 && (
          <div className="-mx-4 -mb-4 overflow-x-auto md:-mx-5 md:-mb-5">
            <table className="w-full min-w-[760px] text-[13.5px]">
              <thead className="border-y bg-tile/60 text-left text-[11.5px] font-semibold uppercase tracking-wide text-faint">
                <tr><th className="px-4 py-2.5">Campaign</th><th className="px-3 py-2.5">Channel</th><th className="px-3 py-2.5">Status</th><th className="px-3 py-2.5">Started</th>
                  <th className="px-3 py-2.5 text-right">Patients</th><th className="px-3 py-2.5 text-right">Reached</th><th className="px-3 py-2.5 text-right">Want a visit</th><th className="px-3 py-2.5" /></tr>
              </thead>
              <tbody>
                {all.map((c) => (
                  <tr key={c.id} onClick={() => setPick(c.id)} className={cn('cursor-pointer border-b last:border-0 hover:bg-accent/60', sel?.id === c.id && 'bg-sel')}>
                    <td className="px-4 py-2.5 font-semibold">{c.name}</td>
                    <td className="px-3 py-2.5 text-muted-foreground">{c.channel === 'sms' ? 'Text' : 'AI voice call'}</td>
                    <td className="px-3 py-2.5"><Pill tone={CAMP_TONE[c.status] || 'grey'} dot>{CAMP_LABEL[c.status] || c.status}</Pill></td>
                    <td className="px-3 py-2.5 text-muted-foreground">{ago(c.started_at || c.created_at)}</td>
                    <td className="px-3 py-2.5 text-right tabular">{c.summary.total}</td>
                    <td className="px-3 py-2.5 text-right tabular">{c.summary.reached}</td>
                    <td className="px-3 py-2.5 text-right tabular">{c.summary.requested}</td>
                    <td className="px-3 py-2.5 text-right text-[13px] font-medium text-brand">Results</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {sel && <CampaignReview id={sel.id} onChanged={load} />}
      {info && <NewCampaign open={newOpen} onOpenChange={setNewOpen} info={info} onCreated={(c) => { setPick(c.id); load(); }} />}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        <Card title={<span className="flex items-center gap-2">Suggested lists <DemoTag /></span>} sub="Once your practice system is linked, Svaraa suggests who is due. Made-up patients and numbers.">
          <div className="grid gap-3 md:grid-cols-2">
            <Proposal title="Overdue cleanings" count={42} note="Last cleaning 7–12 months ago" left="6 left out (no consent, opted out, balance hold)" />
            <Proposal title="Unscheduled crowns" count={11} note="Planned, never booked" left="2 left out (declined)" />
          </div>
          <div className="mb-2 mt-5 text-xs text-muted-foreground">Recall funnel · last 90 days</div>
          <div className="grid grid-cols-5 gap-2">
            {[['Due', 180], ['Called', 132], ['Reached', 74], ['Want a visit', 39], ['Booked', 31]].map(([l, n], i) => (
              <div key={l as string}>
                <div className="h-16 rounded-md bg-tile"><div className="h-full rounded-md bg-brand-soft" style={{ clipPath: `inset(${100 - ((n as number) / 180) * 100}% 0 0 0)` }} /></div>
                <div className="mt-1.5 text-[16px] font-semibold tabular">{n}</div>
                <div className="text-xs text-muted-foreground">{l}{i > 0 && ` · ${Math.round(((n as number) / 180) * 100)}%`}</div>
              </div>
            ))}
          </div>
        </Card>
        <Card title={`Rules ${aiName} always follows`}>
          <ul className="space-y-2 text-[13.5px]">
            {['9 AM–8 PM patient time, Mon–Sat', 'At most 1 call a day, 3 a week', 'Stops for good when asked', 'Only patients who agreed to be contacted', 'Calls only, no texts']
              .map((r) => <li key={r} className="flex items-center gap-2"><ShieldCheck className="size-4 flex-none text-green" />{r}</li>)}
          </ul>
        </Card>
      </div>
    </div>
  );
}

const pctOf = (n: number, d: number) => (d ? Math.round((n / d) * 100) : 0);

function Proposal({ title, count, note, left }: { title: string; count: number; note: string; left: string }) {
  return (
    <div className="rounded-xl border border-dashed bg-tile/40 p-4">
      <div className="flex items-center gap-2"><span className="font-medium">{title}</span><span className="ml-auto text-[18px] font-medium tabular text-muted-foreground">{count}</span></div>
      <p className="mt-1 text-[13px] text-muted-foreground">{note}</p>
      <p className="mt-2 text-xs text-faint">{left}</p>
      <Button size="sm" variant="outline" className="mt-3" disabled>Review · coming soon</Button>
    </div>
  );
}
