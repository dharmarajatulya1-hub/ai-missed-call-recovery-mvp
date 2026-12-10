import * as React from 'react';
import { ExternalLink } from 'lucide-react';
import { useApp } from '@/lib/store';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Empty, Pill } from '@/components/bits';
import { fmtPhone, KIND_LABEL, money } from '@/lib/format';

/*
 * Read-only summary of the office's settings, worded as questions. Editing stays in the classic view for now:
 * its form saves the whole settings object, and a second editor for it is not worth the risk in this release.
 */
const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const DAY = { mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun' } as Record<string, string>;
const t12 = (s?: string) => (s ? new Date(`2000-01-01T${s}`).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '');

export function SettingsPage() {
  const { settings, office, me, aiName } = useApp();
  const canEdit = me.editable_offices.some((o) => o.id === office.id);
  if (!canEdit) return <div className="p-8"><Empty title="Only the office owner can see settings">Ask your office owner if something needs to change.</Empty></div>;
  if (!settings) return <div className="mx-auto max-w-[820px] space-y-3 px-4 py-6 md:px-8"><Skeleton className="h-8 w-40" /><Skeleton className="h-40 w-full" /><Skeleton className="h-40 w-full" /></div>;
  const d = settings.dental || {};
  const on = (b?: boolean) => (b ? <Pill tone="green" dot>On</Pill> : <Pill tone="grey" dot>Off</Pill>);

  return (
    <div className="mx-auto max-w-[820px] px-4 py-6 md:px-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div><h1 className="text-[22px] font-bold tracking-tight">Settings</h1><p className="mt-0.5 text-muted-foreground">How {aiName} answers for {settings.name}.</p></div>
        <Button size="sm" onClick={() => location.assign('/app/classic')}>Edit in classic view <ExternalLink /></Button>
      </div>

      <Group title="When are you open?">
        <div className="grid grid-cols-[48px_1fr] gap-y-1 text-[13.5px]">
          {DAYS.map((k) => { const h = settings.business_hours?.[k]; return <React.Fragment key={k}><span className="text-faint">{DAY[k]}</span><span>{!h || h.closed ? 'Closed' : `${t12(h.start)} – ${t12(h.end)}`}</span></React.Fragment>; })}
        </div>
        <p className="mt-2 text-xs text-muted-foreground">Time zone: {settings.timezone}</p>
      </Group>

      <Group title="What happens with an urgent call?">
        <Line q="Alert the on-call dentist" a={on(d.on_call?.enabled)} />
        {d.on_call?.transfer_number && <Line q="On-call number" a={fmtPhone(d.on_call.transfer_number)} />}
        <Line q="Transfer to the front desk during open hours" a={on(d.staff_transfer?.enabled)} />
      </Group>

      <Group title="Can the AI book visits?">
        <Line q="Booking" a={settings.booking_mode === 'live' ? 'Books straight into your schedule' : 'Takes a request; your team confirms'} />
        <Line q="Visit types it can book" a={(d.booking_rules?.bookable_kinds || []).map((k) => KIND_LABEL[k] || k).join(', ') || '—'} />
        <Line q="Patients can cancel or move visits" a={on(d.booking_rules?.self_cancel || d.booking_rules?.self_reschedule)} />
      </Group>

      <Group title="What is a visit worth to you?">
        <div className="grid gap-2 sm:grid-cols-2">
          {Object.entries(d.visit_values || {}).map(([k, v]) => <div key={k} className="flex justify-between rounded-lg bg-tile px-3 py-2 text-[13.5px]"><span>{KIND_LABEL[k] || k}</span><b className="tabular">{money(v)}</b></div>)}
        </div>
        <p className="mt-2 text-xs text-muted-foreground">Used only for the estimates on Today.</p>
      </Group>

      <Group title="How do we reach patients?">
        <Line q="Record calls" a={on(d.recording_enabled)} />
        <Line q="Outreach calls" a={on(d.outreach?.channels?.voice)} />
        <Line q="Text messages" a={on(d.texting?.missed_call_textback || d.texting?.reminders)} />
      </Group>

      <Group title="How do we keep you posted?">
        <Line q="Email when an urgent call or message comes in" a="Set per office by Svaraa" />
        <Line q="Weekly summary email" a={<Pill tone="grey">Not set up yet</Pill>} />
      </Group>
    </div>
  );
}

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return <section className="mt-6 rounded-xl p-4 shadow-surface"><h2 className="mb-3 text-[15px] font-semibold">{title}</h2>{children}</section>;
}
function Line({ q, a }: { q: string; a: React.ReactNode }) {
  return <div className="flex items-center justify-between gap-4 border-b py-2 text-[13.5px] last:border-0"><span className="text-muted-foreground">{q}</span><span className="text-right">{a}</span></div>;
}
