import * as React from 'react';
import { ArrowDown, Workflow } from 'lucide-react';
import { Pill } from '@/components/bits';
import { Card, DemoTag, HeadIcon } from '@/components/dash';
import { useApp } from '@/lib/store';
import { cn } from '@/lib/utils';

type Flow = { name: string; on: boolean; runs: number; errors: number; trigger: string; condition: string; actions: string[]; result: string; built: boolean };
const FLOWS = (ai: string): Flow[] => [
  { name: 'Urgent call alert', on: true, runs: 17, errors: 0, built: true, trigger: 'A caller describes tooth pain, swelling or an injury', condition: 'The office is closed, or the team is busy',
    actions: [`${ai} flags the call as urgent`, 'Gives approved first-aid lines only, never medical advice', 'Texts and emails the team a link to the call'], result: 'Someone calls the patient back fast' },
  { name: 'Missed-call text back', on: false, runs: 0, errors: 0, built: true, trigger: 'A caller hangs up before the call ends', condition: 'The number can get texts and has not opted out',
    actions: ['Sends a short text with the office name', 'Replies to the patient by text', 'Adds the thread to Calls'], result: 'The patient books by text or asks for a call back' },
  { name: 'Appointment reminders', on: false, runs: 0, errors: 0, built: true, trigger: 'A visit is 2 days away', condition: 'Patient agreed to texts',
    actions: ['Texts a reminder', 'Patient replies C to confirm', 'Marks the visit confirmed'], result: 'Fewer no-shows' },
  { name: 'Overdue cleaning calls', on: true, runs: 96, errors: 1, built: true, trigger: 'Your team uploads a recall list', condition: 'Allowed hours, not on the do-not-call list',
    actions: [`${ai} calls each patient`, 'Offers two times', 'Takes a visit request or leaves a voicemail'], result: 'Requests land in Calls for your team to confirm' },
  { name: 'Morning summary email', on: true, runs: 64, errors: 0, built: true, trigger: 'Every morning at 8', condition: 'There were calls since yesterday',
    actions: ['Counts calls, bookings and call-backs', 'Emails the office (no patient details)'], result: 'The team starts the day knowing what is waiting' },
  { name: 'Cancellation backfill', on: false, runs: 0, errors: 0, built: false, trigger: 'A patient cancels a visit', condition: 'The visit is within 48 hours',
    actions: ['Finds patients who want an earlier time', 'Texts them the opening', 'Books the first yes'], result: 'The opening is filled or handed to the front desk' }
];
const RUNS = [
  ['Today, 9:51 AM', 'Urgent call alert', 'Team texted about a cracked tooth, called back in 6 minutes', 'Done'],
  ['Today, 8:00 AM', 'Morning summary email', '14 calls, 5 bookings, 3 call-backs', 'Done'],
  ['Yesterday, 4:02 PM', 'Overdue cleaning calls', '12 patients called, 4 visit requests, 5 voicemails', 'Done'],
  ['Yesterday, 3:40 PM', 'Overdue cleaning calls', 'One number could not be reached', 'Error'],
  ['Sun, 7:58 AM', 'Urgent call alert', 'After-hours call flagged, team texted', 'Done']
];

/** Automations. Shown with sample runs: the switches here are not wired to the office yet. */
export function WorkflowsPage() {
  const { aiName } = useApp();
  const flows = FLOWS(aiName);
  const [pick, setPick] = React.useState(0);
  const f = flows[pick];
  return (
    <div className="mx-auto max-w-[1400px] space-y-4 px-4 py-5 md:px-6">
      <div className="flex items-start gap-3"><HeadIcon><Workflow /></HeadIcon><div>
        <div className="flex items-center gap-2"><h1 className="text-[22px] font-bold tracking-tight">Workflows</h1><DemoTag /></div>
        <p className="text-[13px] text-muted-foreground">What happens automatically: trigger, condition, actions, result. Sample runs; the switches are not live yet. Most of these already run behind the scenes and are set up by Svaraa today.</p>
      </div></div>
      <div className="grid gap-4 lg:grid-cols-[320px_minmax(0,1fr)]">
        <div className="space-y-1.5 rounded-xl bg-surface p-2 shadow-card">
          {flows.map((w, i) => (
            <button key={w.name} onClick={() => setPick(i)} className={cn('flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left', i === pick ? 'bg-sel' : 'hover:bg-accent')}>
              <i className={cn('size-2 flex-none rounded-full', w.on ? 'bg-green' : 'bg-faint/40')} />
              <span className="min-w-0 flex-1"><span className="block truncate text-[13.5px] font-semibold">{w.name}</span>
                <span className="block text-[12px] text-muted-foreground">{w.on ? 'On' : 'Off'} · {w.runs} runs{w.errors ? ` · ${w.errors} error` : ''}{!w.built && ' · not built yet'}</span></span>
            </button>
          ))}
        </div>
        <Card title={<span className="flex items-center gap-2">{f.name}<Pill tone={f.on ? 'green' : 'grey'}>{f.on ? 'On' : 'Off'}</Pill>{!f.built && <Pill outline>Not built yet</Pill>}</span>}>
          <div className="mx-auto max-w-[560px] space-y-1">
            <Step label="Trigger" tone="blue">{f.trigger}</Step><Arrow />
            <Step label="Condition" tone="amber">{f.condition}</Step><Arrow />
            <Step label="Actions" tone="violet"><ol className="list-decimal space-y-0.5 pl-4">{f.actions.map((a) => <li key={a}>{a}</li>)}</ol></Step><Arrow />
            <Step label="Result" tone="green">{f.result}</Step>
          </div>
        </Card>
      </div>
      <Card title="Recent runs" sub="Sample runs across all workflows.">
        <div className="overflow-x-auto"><table className="w-full min-w-[700px] text-[13px]">
          <thead className="text-left text-[11.5px] uppercase tracking-wide text-faint"><tr>{['When', 'Workflow', 'What happened', 'Status'].map((h) => <th key={h} className="px-3 py-2 font-semibold">{h}</th>)}</tr></thead>
          <tbody className="divide-y">{RUNS.map((r) => <tr key={r[0] + r[2]}><td className="px-3 py-2.5 text-muted-foreground">{r[0]}</td><td className="px-3 py-2.5 font-medium">{r[1]}</td><td className="px-3 py-2.5">{r[2]}</td><td className="px-3 py-2.5"><Pill tone={r[3] === 'Done' ? 'green' : 'red'}>{r[3]}</Pill></td></tr>)}</tbody>
        </table></div>
      </Card>
    </div>
  );
}

const TONES = { blue: 'border-l-blue bg-blue-soft', amber: 'border-l-amber bg-amber-soft', violet: 'border-l-violet bg-violet-soft', green: 'border-l-green bg-green-soft' };
function Step({ label, tone, children }: { label: string; tone: keyof typeof TONES; children: React.ReactNode }) {
  return <div className={cn('rounded-lg border-l-4 px-4 py-3 text-[13.5px]', TONES[tone])}><div className="mb-0.5 text-[11px] font-bold uppercase tracking-wider text-muted-foreground">{label}</div>{children}</div>;
}
const Arrow = () => <div className="flex justify-center py-0.5 text-faint"><ArrowDown className="size-4" /></div>;
