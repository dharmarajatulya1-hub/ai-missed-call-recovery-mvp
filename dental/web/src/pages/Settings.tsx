import * as React from 'react';
import { useApp, type View } from '@/lib/store';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Empty } from '@/components/bits';
import { Card, Group, Page, PageHead, SegTabs } from '@/components/dash';
import { RetentionLine } from '@/components/retention';
import { Line, SwitchLine, useOfficeDraft } from '@/components/office-draft';
import { KIND_LABEL } from '@/lib/format';
import { IDLE_MS } from '@/lib/auth';
import { officePerms } from '@/lib/team-api';
import { KINDS } from './Agent';
import { AlertsPanel, PeoplePanel, RolesPanel } from './Team';

type Tab = 'office' | 'users' | 'roles' | 'notifications';
/** Settings links keep their old names (#settings/users, #settings/notifications) because emails and notes point at them. */
export function SettingsPage({ sub, go }: { sub?: string | null; go: (v: View, id?: string | null) => void }) {
  const { office, me } = useApp();
  const manages = me.is_admin || officePerms(office).has('manage_users');
  const canEdit = me.editable_offices.some((o) => o.id === office.id);
  const items: [Tab, string][] = [...(canEdit ? [['office', 'Practice']] : []), ...(manages ? [['users', 'People'], ['roles', 'Roles'], ['notifications', 'Alerts']] : [])] as [Tab, string][];
  const want = (sub === 'team' ? 'users' : sub) as Tab;
  const pick = items.some(([k]) => k === want) ? want : items[0]?.[0];
  const [tab, setTabState] = React.useState<Tab | undefined>(pick);
  React.useEffect(() => { setTabState(pick); }, [sub, office.id]);
  const setTab = (t: Tab) => { if (t !== tab) go('settings', t); };
  return (
    <Page>
      <PageHead title="Settings" />
      {!items.length ? <Card><Empty title="Your role can't change settings">Ask an owner or office manager if something needs to change.</Empty></Card> : <>
        <SegTabs label="Settings" value={tab!} onChange={setTab} items={items} />
        <div className="pt-6">{tab === 'users' ? <PeoplePanel /> : tab === 'roles' ? <RolesPanel /> : tab === 'notifications' ? <AlertsPanel /> : <Practice key={office.id} />}</div>
      </>}
    </Page>
  );
}

function Practice() {
  const { office, me, aiName } = useApp();
  const { d, saved, set, bar, failed } = useOfficeDraft(true);
  if (failed) return <Card><Empty title="Could not load these settings">Check your connection and open this page again.</Empty></Card>;
  if (!d || !saved) return <div className="space-y-4"><Skeleton className="h-40 w-full" /><Skeleton className="h-40 w-full" /></div>;
  const dn = d.dental; const tx = dn.texting || {};
  const text = (p: Partial<typeof tx>) => set((x) => { x.dental.texting = { ...x.dental.texting, ...p }; });
  const texts: [keyof typeof tx, string, string][] = [['missed_call_textback', 'Text back callers who hang up', 'Once a day per number, at most.'], ['reminders', 'Day-before reminders', 'Only to patients who agreed on a call.'],
    ['auto_reply', 'Automatic replies', 'Hours, address, parking and booking requests. Everything else goes to the team.'], ['booking_confirmation', 'Booking confirmations', `One text after ${aiName} books a visit.`]];
  const mayDelete = me.is_admin || office.role === 'practice_owner';
  return (
    <>
      <Group title="What a visit is worth" note="Used for the estimates in Reports.">
        {KINDS.map((k) => <Line key={k} label={KIND_LABEL[k]} htmlFor={'v-' + k}><span className="flex items-center gap-1.5">$<Input id={'v-' + k} type="number" min={0} max={20000} className="w-24 text-right" value={dn.visit_values?.[k] ?? ''} onChange={(e) => set((x) => { x.dental.visit_values = { ...x.dental.visit_values, [k]: e.target.value === '' ? (undefined as unknown as number) : Number(e.target.value) }; })} /></span></Line>)}
      </Group>
      <Group title="Recordings">
        <SwitchLine label="Record calls" checked={dn.recording_enabled !== false} onChange={(v) => set((x) => { x.dental.recording_enabled = v; })} />
        {mayDelete && <RetentionLine />}
      </Group>
      <Group title="Email">
        <SwitchLine label="Weekly summary" hint="Counts only, no patient details." checked={dn.weekly_summary === true} onChange={(v) => set((x) => { x.dental.weekly_summary = v; })} />
      </Group>
      <Group title="Texts to patients" note={me.is_admin ? 'Svaraa admins only' : 'Svaraa switches these on for you.'}>
        {texts.map(([k, label, hint]) => me.is_admin ? <SwitchLine key={k} label={label} hint={hint} checked={tx[k] === true} onChange={(v) => text({ [k]: v })} /> : <Line key={k} label={label} hint={hint}><span className="text-muted-foreground">{tx[k] ? 'On' : 'Off'}</span></Line>)}
      </Group>
      <Group title="Sign-in">
        <p className="py-3.5">Everyone enters a one-time code each time they sign in.</p>
        <p className="py-3.5">You are signed out after {Math.round(IDLE_MS / 60000)} minutes without activity.</p>
      </Group>
      {bar}
    </>
  );
}
