import * as React from 'react';
import { Megaphone, ShieldCheck, Upload } from 'lucide-react';
import { api, type OutreachInfo } from '@/lib/api';
import { useApp } from '@/lib/store';
import { CAMP_LABEL, CAMP_TONE, CampaignReview, NewCampaign } from './CampaignFlow';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Empty, Status } from '@/components/bits';
import { Card, Figure, PageHead } from '@/components/dash';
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
    <div className="mx-auto max-w-[1180px] space-y-4 px-4 pb-24 pt-6 md:px-9 md:pt-[30px]">
      <PageHead title="Campaigns">
        {info && <Status tone={info.status.live ? 'green' : info.status.enabled ? 'amber' : 'grey'}>{info.status.live ? 'Live' : info.status.enabled ? `Test mode, ${info.status.test_numbers} test number${info.status.test_numbers === 1 ? '' : 's'}` : 'Off'}</Status>}
        <Button onClick={upload} disabled={!canManage}><Upload /> Upload a list</Button>
      </PageHead>
      <Card><div className="grid grid-cols-2 gap-5 lg:grid-cols-4">
        <Figure label="Lists calling now" value={info ? active.filter((c) => c.status === 'running').length : ''} />
        <Figure label="Patients on lists" value={info ? sum('total') : ''} />
        <Figure label="Reached" value={info ? sum('reached') : ''} />
        <Figure label="Want a visit" value={info ? sum('requested') : ''} />
      </div></Card>

      <Card title="Your lists">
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
                    <td className="px-3 py-2.5"><Status tone={CAMP_TONE[c.status] || 'grey'}>{CAMP_LABEL[c.status] || c.status}</Status></td>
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

      <div>
        <Card title={`Rules ${aiName} always follows`}>
          <ul className="space-y-2 text-[13.5px]">
            {['9 AM to 8 PM patient time, Monday to Saturday', 'At most 1 call a day, 3 a week', 'Stops for good when asked', 'Only patients who agreed to be contacted', 'Calls only, no texts']
              .map((r) => <li key={r} className="flex items-center gap-2"><ShieldCheck className="size-4 flex-none text-green" />{r}</li>)}
          </ul>
        </Card>
      </div>
    </div>
  );
}

