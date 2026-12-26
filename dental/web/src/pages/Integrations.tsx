import { local } from '@/lib/format';
import * as React from 'react';
import { api } from '@/lib/api';
import { useApp } from '@/lib/store';
import { Status } from '@/components/bits';
import { Group, Page, PageHead } from '@/components/dash';
import { Line } from '@/components/office-draft';
import type { Tone } from '@/lib/format';

type State = 'on' | 'off' | 'test' | 'loading';
const SAY: Record<State, [Tone, string]> = { on: ['green', 'Connected'], off: ['grey', 'Not connected'], test: ['amber', 'Test connection'], loading: ['grey', 'Checking'] };

/** What the office is connected to. Svaraa admins only for now. Real states where we know them. */
export function IntegrationsPage() {
  const { office, settings } = useApp();
  const [pms, setPms] = React.useState<State>('loading');
  React.useEffect(() => {
    let on = true; setPms('loading');
    api.schedule(office.id, local().toLocaleDateString('en-CA'), 1).then((s) => on && setPms(!s.connected ? 'off' : s.source === 'live' ? 'on' : 'test')).catch(() => on && setPms('off'));
    return () => { on = false; };
  }, [office.id]);
  const tx = settings?.dental?.texting;
  const row = (name: string, what: string, s: State) => <Line label={name} hint={what}><Status tone={SAY[s][0]} className="text-[14px]">{SAY[s][1]}</Status></Line>;
  return (
    <Page>
      <PageHead title="Integrations" />
      <Group title="Practice system">{row('NexHealth', 'Dentrix, Eaglesoft, Open Dental and others. Reads the schedule and books visits.', pms)}</Group>
      <Group title="Messages">{row('Texts to patients', 'Text backs, reminders and automatic replies.', !settings ? 'loading' : tx && Object.values(tx).some(Boolean) ? 'on' : 'off')}</Group>
      <Group title="Insurance">{row('Coverage checks', "Checks tomorrow's patients each evening.", office.verification ? 'on' : 'off')}</Group>
    </Page>
  );
}
