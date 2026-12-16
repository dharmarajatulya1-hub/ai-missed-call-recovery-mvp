import * as React from 'react';
import { CalendarDays, CheckCircle2, CircleDashed, Clock, CreditCard, Database, FlaskConical, Mail, MessageSquare, Phone, Plug, ShieldCheck, Globe } from 'lucide-react';
import { api } from '@/lib/api';
import { useApp } from '@/lib/store';
import { Pill } from '@/components/bits';
import { Card, DemoTag, IconChip, PageHead, StatCard, type ChipTone } from '@/components/dash';

type Row = { name: string; what: string; icon: React.ReactNode; tone: ChipTone; state: 'on' | 'off' | 'test' | 'later' | 'loading'; note: string };

/** What the office is connected to. Real states where we know them; the rest say "Coming later", never a fake "Connected". */
export function IntegrationsPage() {
  const { office, settings, calls } = useApp();
  const [pms, setPms] = React.useState<'on' | 'off' | 'test' | 'loading'>('loading');
  React.useEffect(() => {
    const d = new Date().toLocaleDateString('en-CA');
    api.schedule(office.id, d, 1).then((s) => setPms(!s.connected ? 'off' : s.source === 'live' ? 'on' : 'test')).catch(() => setPms('off'));
  }, [office.id]);
  const texting = settings?.dental?.texting;
  const rows: Row[] = [
    { name: 'Phone line', what: 'Calls to your number reach the AI receptionist', icon: <Phone />, tone: 'blue', state: 'on', note: calls[0] ? `Last call ${new Date(calls[0].started_at).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}` : 'No calls yet' },
    { name: 'Practice system', what: 'Dentrix, Eaglesoft, Open Dental and others, through NexHealth. Reads your schedule and patients; books visits straight into it.', icon: <Database />, tone: 'violet', state: pms,
      note: pms === 'on' ? 'Live' : pms === 'test' ? 'Test connection' : office.booking_mode === 'live' ? 'Books into your schedule' : 'Not linked yet: the AI takes visit requests for your team' },
    { name: 'Email alerts', what: 'New call, urgent call and morning summary emails (no patient details)', icon: <Mail />, tone: 'teal', state: 'on', note: 'Sent to your office address' },
    { name: 'Texting', what: 'Missed-call text back, reminders, two-way texts', icon: <MessageSquare />, tone: 'green', state: texting?.missed_call_textback || texting?.reminders ? 'on' : 'off', note: texting?.missed_call_textback || texting?.reminders ? 'On' : 'Off until the texting number is approved' },
    { name: 'Insurance checks', what: 'Checks coverage for tomorrow\'s patients overnight', icon: <ShieldCheck />, tone: 'amber', state: office.verification ? 'on' : 'off', note: office.verification ? 'On' : 'Off' },
    { name: 'Google Calendar / Outlook', what: 'Show visits on a staff calendar', icon: <CalendarDays />, tone: 'grey', state: 'later', note: 'Coming later' },
    { name: 'Payments', what: 'Take a deposit or a balance by text link', icon: <CreditCard />, tone: 'grey', state: 'later', note: 'Coming later' },
    { name: 'Website chat', what: 'Let website visitors chat with the AI receptionist', icon: <Globe />, tone: 'grey', state: 'later', note: 'Coming later' }
  ];
  const tag = { on: <Pill tone="green" dot>Connected</Pill>, off: <Pill tone="grey">Not connected</Pill>, test: <Pill tone="amber">Test only</Pill>, later: <DemoTag>Coming later</DemoTag>, loading: <Pill outline>Checking…</Pill> };
  const groups: [string, Row[]][] = [['Practice system', rows.slice(1, 2)], ['Phone and messaging', [rows[0], rows[3], rows[2]]], ['Coverage and more', rows.slice(4)]];
  const n = (st: Row['state'][]) => rows.filter((r) => st.includes(r.state)).length;
  return (
    <div className="mx-auto max-w-[1400px] space-y-4 px-4 py-5 md:px-6">
      <PageHead icon={<Plug />} title="Integrations" sub="What your office is connected to. Svaraa sets these up with you." />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard tone="green" icon={<CheckCircle2 />} label="Connected" value={n(['on'])} sub="working now" />
        <StatCard tone="amber" icon={<FlaskConical />} label="Test only" value={n(['test'])} sub="test connection" />
        <StatCard tone="grey" icon={<CircleDashed />} label="Not connected" value={n(['off', 'loading'])} sub="ask Svaraa to set up" />
        <StatCard tone="blue" icon={<Clock />} label="Coming later" value={n(['later'])} sub="not built yet" />
      </div>
      {groups.map(([title, list]) => (
        <section key={title}>
          <h2 className="mb-2 mt-2 text-[14px] font-semibold">{title}</h2>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {list.map((r) => (
              <Card key={r.name} className="flex flex-col gap-3">
                <div className="flex items-start gap-3"><IconChip tone={r.tone}>{r.icon}</IconChip>
                  <div className="min-w-0 flex-1"><div className="text-[14px] font-semibold leading-snug">{r.name}</div><div className="mt-1">{tag[r.state]}</div></div></div>
                <p className="flex-1 text-[12.5px] text-muted-foreground">{r.what}</p>
                <div className="border-t pt-2.5 text-[12px] text-faint">{r.note}</div>
              </Card>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
