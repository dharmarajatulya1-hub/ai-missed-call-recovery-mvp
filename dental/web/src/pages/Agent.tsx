import * as React from 'react';
import { BookOpen, Bot, CalendarCheck, Check, ExternalLink, FlaskConical, Mic, PhoneForwarded, ShieldCheck, X } from 'lucide-react';
import { useApp, type View } from '@/lib/store';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Empty, Pill } from '@/components/bits';
import { Card, DemoTag, HeadIcon } from '@/components/dash';
import { PauseCard } from '@/components/pause';
import { KIND_LABEL } from '@/lib/format';
import { cn } from '@/lib/utils';

/*
 * The AI voice agent, in one place. Real: everything read from the office's settings (name, hours, booking,
 * transfers, the facts it may say). Changes are made in Settings, which is where the server checks who may edit.
 * Demo: the voice picker and the automatic test runs; the voice is set by Svaraa today, and tests are done by calling.
 */
type Tab = 'general' | 'behavior' | 'knowledge' | 'voice' | 'testing';
const TABS: Record<Tab, [string, React.ElementType, boolean?]> = {
  general: ['General', Bot], behavior: ['Call handling', PhoneForwarded], knowledge: ['What it may say', BookOpen],
  voice: ['Voice', Mic, true], testing: ['Testing', FlaskConical, true]
};
const DAYS: [string, string][] = [['mon', 'Monday'], ['tue', 'Tuesday'], ['wed', 'Wednesday'], ['thu', 'Thursday'], ['fri', 'Friday'], ['sat', 'Saturday'], ['sun', 'Sunday']];
const SAFETY = [
  'Never diagnoses.', 'Never prescribes medicine or recommends treatment.', 'Gives only the first-aid lines your office approved.',
  'Flags tooth pain, swelling, bleeding and injuries as urgent and puts them at the top of Calls.',
  'Tells callers with trouble breathing or swallowing to call 911.', 'Never reads out card numbers or test results.'
];

export function AgentPage({ go }: { go: (v: View, id?: string | null) => void }) {
  const { settings, aiName, office, me, calls, pause } = useApp();
  const [tab, setTab] = React.useState<Tab>('general');
  const canEdit = me.editable_offices.some((o) => o.id === office.id);
  const lastCall = calls.find((c) => c.direction === 'inbound');
  const active = !!lastCall && Date.now() - Date.parse(lastCall.started_at) < 7 * 864e5;

  return (
    <div className="mx-auto max-w-[1400px] px-4 py-5 md:px-6">
      <div className="flex flex-wrap items-start gap-3">
        <HeadIcon><Bot /></HeadIcon>
        <div className="min-w-0 flex-1">
          <h1 className="text-[22px] font-bold tracking-tight">AI voice agent</h1>
          <p className="mt-0.5 text-muted-foreground">How {aiName} answers, what it may say and when it hands a call to your team.</p>
        </div>
        <Pill tone={!pause ? 'grey' : pause.paused || pause.unsure ? 'amber' : active ? 'green' : 'grey'} dot>{!pause || pause.unsure ? 'Checking who answers' : pause?.paused ? `${aiName} is paused` : active ? `${aiName} is answering` : 'No calls this week'}</Pill>
        {canEdit && <Button size="sm" variant="outline" onClick={() => go('settings')}><ExternalLink /> Change in Settings</Button>}
      </div>

      <PauseCard />

      <div className="mt-4 flex gap-1 overflow-x-auto rounded-xl bg-surface p-1 shadow-card">
        {(Object.keys(TABS) as Tab[]).map((t) => {
          const [label, Icon, demo] = TABS[t];
          return (
            <button key={t} onClick={() => setTab(t)} className={cn('flex h-8 flex-none items-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-[13px] font-medium',
              tab === t ? 'bg-brand text-white' : 'text-muted-foreground hover:bg-accent hover:text-foreground')}>
              <Icon className="size-3.5" />{label}{demo && <span className={cn('rounded border border-dashed px-1 text-[10px] uppercase', tab === t ? 'border-white/50' : 'border-amber/60 text-amber')}>Demo</span>}
            </button>
          );
        })}
      </div>

      {!settings && !['voice', 'testing'].includes(tab) ? (
        canEdit ? <div className="mt-4 space-y-3"><Skeleton className="h-40 w-full rounded-xl" /><Skeleton className="h-32 w-full rounded-xl" /></div>
          : <Card className="mt-4"><Empty title="Only the office owner can see these settings">Ask your office owner if something needs to change.</Empty></Card>
      ) : <div className="mt-4 space-y-4">
        {tab === 'general' && settings && <>
          <Card title="Basics">
            <Rows rows={[
              ['Agent name', aiName], ['Practice', settings.name], ['Time zone', settings.timezone],
              ['Answers in', settings.dental.default_language === 'es' ? 'Spanish first, English too' : 'English, and Spanish when the caller speaks it'],
              ['Booking', settings.booking_mode === 'live' ? 'Books straight into your schedule' : 'Takes a visit request; your team confirms the time'],
              ['Call recordings', settings.dental.recording_enabled === false ? 'Off' : 'On (kept for your team to play back)']
            ]} />
          </Card>
          <Card title="Office hours" sub={`${aiName} answers every call, day and night. Outside these hours it says the office is closed and takes a message or a visit request.`}>
            <Rows rows={DAYS.map(([k, label]) => {
              const h = settings.business_hours?.[k];
              return [label, !h || h.closed ? <span className="text-muted-foreground">Closed</span> : `${h.start} to ${h.end}`];
            })} />
          </Card>
        </>}

        {tab === 'behavior' && settings && <>
          <Card title="When it hands a call to your team">
            <Rows rows={[
              ['Caller asks for a person', settings.dental.staff_transfer?.enabled ? `Transfers to ${mask(settings.dental.staff_transfer.number)}` : 'Takes a message for a call back (transfers are off)'],
              ['Urgent problem', 'Flags it as urgent and puts it at the top of Calls and Tasks for your team to call back. Severe cases are told to call 911.'],
              ['Nobody available', 'Takes a message and adds a call-back task in Tasks']
            ]} />
          </Card>
          <Card title="What it can book">
            <div className="flex flex-wrap gap-1.5">
              {(settings.dental.booking_rules?.bookable_kinds || []).map((k) => <Pill key={k} tone="blue"><CalendarCheck className="size-3" />{KIND_LABEL[k] || k}</Pill>)}
              {!(settings.dental.booking_rules?.bookable_kinds || []).length && <span className="text-[13px] text-muted-foreground">Visit requests only. Your team picks the visit type.</span>}
            </div>
            <Rows className="mt-3" rows={[
              ['Patients cancel on the call', yes(settings.dental.booking_rules?.self_cancel)],
              ['Patients move a visit on the call', yes(settings.dental.booking_rules?.self_reschedule)],
              ['Changes need at least', `${settings.dental.booking_rules?.change_min_hours ?? 24} hours' notice`],
              ['Text back after a missed call', yes(settings.dental.texting?.missed_call_textback)],
              ['Auto replies to simple texts', yes(settings.dental.texting?.auto_reply)]
            ]} />
          </Card>
          <Card title="Safety rules" sub="Always on. These cannot be switched off.">
            <ul className="space-y-1.5 text-[14px]">{SAFETY.map((s) => <li key={s} className="flex gap-2"><ShieldCheck className="mt-0.5 size-4 flex-none text-green" />{s}</li>)}</ul>
          </Card>
        </>}

        {tab === 'knowledge' && settings && <Knowledge />}
        {tab === 'voice' && <Voice />}
        {tab === 'testing' && <Testing />}
      </div>}
    </div>
  );
}

function Knowledge() {
  const { settings, aiName } = useApp();
  const d = settings!.dental;
  const items: [string, string | undefined][] = [
    ['Address', d.address], ['Insurance', [d.insurance_notes, d.accepted_insurance?.length ? `Accepted: ${d.accepted_insurance.join(', ')}` : ''].filter(Boolean).join('\n')],
    ['New patient offer', d.new_patient_offer], ['Payment options', d.payment_options], ['Cancellation policy', d.cancellation_policy],
    ['Parking and directions', d.parking_notes], ['Emergency policy', d.emergency_policy], ['Dentists and hygienists', d.providers?.join(', ')],
    ['Services', d.services?.join(', ')], ['First-aid lines it may give', d.approved_first_aid?.join('\n')], ['Other questions', d.faq]
  ];
  const filled = items.filter(([, v]) => v && v.trim());
  const empty = items.filter(([, v]) => !v || !v.trim());
  return <>
    <p className="text-[13.5px] text-muted-foreground">{aiName} answers only from what is written here. Anything else goes to your team.</p>
    <div className="grid gap-3 md:grid-cols-2">
      {filled.map(([k, v]) => (
        <Card key={k} title={<span className="flex items-center gap-2">{k}<Pill tone="green"><Check className="size-3" />In use</Pill></span>}>
          <p className="line-clamp-6 whitespace-pre-wrap text-[13.5px] leading-relaxed">{v}</p>
        </Card>
      ))}
    </div>
    {empty.length > 0 && <Card title="Not filled in yet" sub="Add these in Settings so the AI can answer them.">
      <div className="flex flex-wrap gap-1.5">{empty.map(([k]) => <Pill key={k} outline><X className="size-3" />{k}</Pill>)}</div>
    </Card>}
  </>;
}

const VOICES = [['Ava', 'Female · warm and professional'], ['Sofia', 'Female · warm and friendly'], ['James', 'Male · calm'], ['Marcus', 'Male · professional'], ['Riley', 'Neutral · conversational'], ['Elena', 'Female · calm and reassuring']];
function Voice() {
  const [pick, setPick] = React.useState('Ava');
  return (
    <Card title={<span className="flex items-center gap-2">Choose a voice <DemoTag /></span>} sub="Svaraa sets the voice for you today. Picking one here is a preview of what is coming; it does not change your line.">
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {VOICES.map(([n, d]) => (
          <button key={n} onClick={() => setPick(n)} className={cn('rounded-xl border p-3 text-left', pick === n ? 'border-brand bg-brand-soft/50' : 'hover:bg-accent')}>
            <div className="flex items-center gap-2 font-semibold">{n}{pick === n && <Check className="size-4 text-brand" />}</div><div className="text-xs text-muted-foreground">{d}</div>
          </button>
        ))}
      </div>
      <div className="mt-4 grid gap-3 text-[13px] sm:grid-cols-3">
        {[['Speaking speed', '100%'], ['Pause before replying', '600 ms'], ['Let callers interrupt', 'On']].map(([k, v]) => <div key={k} className="rounded-lg bg-tile px-3 py-2"><div className="text-muted-foreground">{k}</div><div className="font-semibold">{v}</div></div>)}
      </div>
    </Card>
  );
}

const SCENARIOS = ['New patient asks for a cleaning', 'Existing patient moves a visit', 'Patient cancels a visit', 'Patient asks about insurance', 'Patient asks for office hours',
  'Patient has tooth pain or swelling', 'Caller asks for a person', 'Call comes in after hours', 'Patient asks for a prescription', 'Patient asks a clinical question'];
function Testing() {
  return (
    <Card title={<span className="flex items-center gap-2">Test scenarios <DemoTag /></span>} sub="Automatic test runs are coming later. Today, test by calling your line and trying each of these.">
      <ol className="divide-y">
        {SCENARIOS.map((s, i) => (
          <li key={s} className="flex items-center gap-3 py-2.5 text-[14px]">
            <span className="grid size-6 flex-none place-items-center rounded-full bg-sel text-xs font-semibold tabular">{i + 1}</span>
            <span className="flex-1">{s}</span><span className="text-xs text-faint">Not run</span>
          </li>
        ))}
      </ol>
    </Card>
  );
}

function Rows({ rows, className }: { rows: [string, React.ReactNode][]; className?: string }) {
  return (
    <dl className={cn('divide-y text-[14px]', className)}>
      {rows.map(([k, v]) => <div key={k} className="grid gap-1 py-2 sm:grid-cols-[220px_minmax(0,1fr)]"><dt className="text-muted-foreground">{k}</dt><dd>{v}</dd></div>)}
    </dl>
  );
}
const yes = (b?: boolean) => (b ? <span className="text-green">Yes</span> : <span className="text-muted-foreground">No</span>);
const mask = (n?: string) => { const d = String(n || '').replace(/\D/g, ''); return d.length >= 4 ? `the number ending ${d.slice(-4)}` : 'your team'; };
