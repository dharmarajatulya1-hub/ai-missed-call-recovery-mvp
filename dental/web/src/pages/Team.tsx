import * as React from 'react';
import { Plus, Search, Trash2, UserPlus } from 'lucide-react';
import { useApp } from '@/lib/store';
import { Empty, Status } from '@/components/bits';
import { Card } from '@/components/dash';
import { useUnsaved } from '@/lib/unsaved';
import { selectCls } from '@/components/office-draft';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import { Switch } from '@/components/ui/switch';
import { Skeleton } from '@/components/ui/skeleton';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useToast } from '@/components/toast';
import { ApiError } from '@/lib/api';
import { fmtPhone } from '@/lib/format';
import { teamApi, type Channel, type NotifyPrefs, type Perm, type RoleKey, type Team, type TeamUser } from '@/lib/team-api';
import { cn } from '@/lib/utils';

/*
 * Settings > People, Roles, Alerts. The server checks "Manage people, roles and alerts" on every call
 * (src/dashboard/team-api.js), so these screens only hide what it would refuse.
 */

const ERR: Record<string, string> = {
  changed_elsewhere: 'Someone else just changed these permissions. Reload the page to see them, then make your change.',
  owner_only: 'Only an owner can change an owner or make someone an owner.', not_yourself: "You can't change your own role or access.",
  own_role: "You can't change what your own role or the owner role can do.", owner_alerts: "Only an owner can change the owner's alerts.", last_owner: 'The office needs at least one active owner.', already_on_team: 'That person is already on this team.',
  invites_not_configured: 'Invites are not set up on this server yet.', invite_failed: 'Could not send the invite. Try again.', forbidden: 'Your role does not allow this.'
};
const errText = (e: unknown) => {
  const b = (e as ApiError)?.body as { error?: string; errors?: string[] } | null;
  return b?.errors?.join(' ') || ERR[b?.error || ''] || 'Something went wrong. Try again.';
};
const table = 'w-full [&_td]:py-3 [&_td]:pr-4 [&_td:first-child]:pl-5 [&_th]:py-3 [&_th]:pr-4 [&_th]:text-left [&_th]:text-[13px] [&_th]:font-medium [&_th]:text-muted-foreground [&_th:first-child]:pl-5 [&_tr]:border-b [&_tbody_tr:last-child]:border-0';
/** Short role names; the server's labels stay as they are for emails and the activity log. */
const ROLE: Record<RoleKey, string> = { practice_owner: 'Owner', office_manager: 'Office manager', receptionist: 'Front desk', dentist: 'Dentist', billing_staff: 'Billing' };
const nameOf = (u: TeamUser) => u.name || u.email.split('@')[0];

const LoadFailed = () => <Card><Empty title="Could not load this page">Check your connection, then reload.</Empty></Card>;

function useTeam() {
  const { office } = useApp();
  const [team, setTeam] = React.useState<Team | null>(null); const [failed, setFailed] = React.useState(false);
  React.useEffect(() => { let on = true; setTeam(null); setFailed(false); teamApi.team(office.id).then((t) => on && setTeam(t)).catch(() => on && setFailed(true)); return () => { on = false; }; }, [office.id]);
  return [team, setTeam, failed] as const;
}

export function PeoplePanel() {
  const [team, setTeam, failed] = useTeam();
  const [q, setQ] = React.useState('');
  const [edit, setEdit] = React.useState<TeamUser | 'new' | null>(null);
  if (failed) return <LoadFailed />;
  if (!team) return <Skeleton className="h-64 w-full" />;
  const s = q.trim().toLowerCase();
  const list = team.users.filter((u) => !s || `${u.name} ${u.email}`.toLowerCase().includes(s));
  return (
    <>
      <div className="mb-4 flex items-center gap-3">
        <div className="relative w-full max-w-[320px]"><Search className="absolute left-3 top-2.5 size-4 text-muted-foreground" /><Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name or email" aria-label="Search people" className="bg-surface pl-9" /></div>
        <Button className="ml-auto" disabled={!team.invites_on} onClick={() => setEdit('new')}><UserPlus /> Invite</Button>
      </div>
      <div className="overflow-x-auto rounded-[14px] border bg-surface">
        <table className={table}>
          <thead><tr><th>Person</th><th>Role</th><th className="max-md:hidden">Mobile</th><th className="max-sm:hidden">Access</th></tr></thead>
          <tbody>{list.map((u) => (
            <tr key={u.sub} onClick={() => setEdit(u)} className="cursor-pointer hover:bg-tile">
              <td className="max-w-0 w-1/2"><button className="text-left font-medium hover:text-brand-ink">{nameOf(u)}{u.sub === team.me && ' (you)'}</button><span className="block truncate text-muted-foreground">{u.email}</span>{!u.active && <Status className="sm:hidden">Access off</Status>}</td>
              <td>{ROLE[u.role]}</td><td className="text-muted-foreground tabular max-md:hidden">{fmtPhone(u.phone) || 'None'}</td>
              <td className="max-sm:hidden">{u.active ? 'On' : <Status className="text-[14px]">Off</Status>}</td>
            </tr>))}</tbody>
        </table>
        {!list.length && <Empty title="No matches" />}
      </div>
      {edit && <PersonDialog key={edit === 'new' ? 'new' : edit.sub} team={team} user={edit === 'new' ? null : edit} close={() => setEdit(null)}
        done={(u) => { setTeam({ ...team, users: team.users.some((x) => x.sub === u.sub) ? team.users.map((x) => (x.sub === u.sub ? u : x)) : [...team.users, u] }); setEdit(null); }} />}
    </>
  );
}

function PersonDialog({ team, user, close, done }: { team: Team; user: TeamUser | null; close: () => void; done: (u: TeamUser) => void }) {
  const { office } = useApp();
  const toast = useToast();
  const [f, setF] = React.useState({ name: user?.name || '', email: user?.email || '', role: user?.role || ('receptionist' as RoleKey), phone: user?.phone ? fmtPhone(user.phone) : '', active: user?.active ?? true });
  const [busy, setBusy] = React.useState(false);
  const self = user?.sub === team.me;
  const locked = user?.role === 'practice_owner' && !team.can_assign_owner; // only an owner may edit an owner
  const digits = (n: string) => n.replace(/\D/g, '').slice(-10);
  const save = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true);
    try {
      if (!user) {
        const r = await teamApi.invite(office.id, { name: f.name, email: f.email, role: f.role, ...(f.phone ? { phone: f.phone } : {}) });
        toast(r.email_sent ? 'Invite sent' : `${nameOf(r.user)} already had a sign-in and can now open this office`); done(r.user); return;
      }
      const patch: Parameters<typeof teamApi.update>[2] = {};
      if (f.name.trim() !== user.name) patch.name = f.name;
      if (digits(f.phone) !== digits(user.phone)) patch.phone = f.phone;
      if (f.role !== user.role) patch.role = f.role;
      if (f.active !== user.active) patch.active = f.active;
      if (!Object.keys(patch).length) { close(); return; }
      const r = await teamApi.update(office.id, user.sub, patch); toast('Saved'); done(r.user);
    } catch (err) { toast(errText(err), { error: true }); } finally { setBusy(false); }
  };
  const roles = team.roles.filter((r) => r.key !== 'practice_owner' || team.can_assign_owner || user?.role === 'practice_owner');
  const L = ({ label, children }: { label: string; children: React.ReactNode }) => <label className="block"><span className="mb-1.5 block font-medium">{label}</span>{children}</label>;
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && close()}>
      <DialogContent className="sm:max-w-[480px]">
        <DialogHeader><DialogTitle>{user ? nameOf(user) : 'Invite someone'}</DialogTitle><DialogDescription>{user ? (locked ? 'Only an owner can change an owner.' : user.email) : 'They get an email with a temporary password.'}</DialogDescription></DialogHeader>
        <form onSubmit={save} className="space-y-4">
          {L({ label: 'Name', children: <Input required maxLength={80} disabled={locked} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /> })}
          {!user && L({ label: 'Email', children: <Input required type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /> })}
          {L({ label: 'Role', children: <select className={cn(selectCls, 'w-full')} disabled={self || locked} value={f.role} onChange={(e) => setF({ ...f, role: e.target.value as RoleKey })}>{roles.map((r) => <option key={r.key} value={r.key}>{ROLE[r.key]}</option>)}</select> })}
          {L({ label: 'Mobile for alerts', children: <Input type="tel" disabled={locked} value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} placeholder="Optional" /> })}
          {user && !self && !locked && <div className="flex items-center gap-4"><div className="flex-1"><span className="font-medium">Access to {office.name}</span></div><Switch checked={f.active} onCheckedChange={(v) => setF({ ...f, active: v })} aria-label={`Access to ${office.name}`} /></div>}
          <DialogFooter><Button type="button" variant="ghost" onClick={close}>{locked ? 'Close' : 'Cancel'}</Button>{!locked && <Button type="submit" disabled={busy}>{busy ? 'Saving' : user ? 'Save' : 'Send invite'}</Button>}</DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const PERM_GROUPS: [string, Perm[]][] = [['Calls and texts', ['view_calls', 'view_billing', 'play_recordings', 'manage_appointments']], ['Daily work', ['manage_lab']], ['Office', ['view_insights', 'change_ai', 'manage_users', 'view_activity']]];

export function RolesPanel() {
  const { office } = useApp();
  const toast = useToast();
  const [team, setTeam, failed] = useTeam();
  const [m, setM] = React.useState<Record<string, Perm[]> | null>(null);
  const [one, setOne] = React.useState<RoleKey>('receptionist');
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => { setM(team?.matrix || null); }, [team]);
  useUnsaved(!!team && !!m && team.roles.some((r) => [...m[r.key]].sort().join() !== [...team.matrix[r.key]].sort().join()));
  if (failed) return <LoadFailed />;
  if (!team || !m) return <Skeleton className="h-80 w-full" />;
  const changed = team.roles.filter((r) => [...m[r.key]].sort().join() !== [...team.matrix[r.key]].sort().join()).map((r) => r.key); const dirty = changed.length > 0;
  const toggle = (role: RoleKey, p: Perm) => setM({ ...m, [role]: m[role].includes(p) ? m[role].filter((x) => x !== p) : [...m[role], p] });
  const save = async () => {
    setBusy(true);
    try { const r = await teamApi.saveRoles(office.id, Object.fromEntries(changed.map((k) => [k, m[k]])), Object.fromEntries(changed.map((k) => [k, team.matrix[k]]))); setTeam({ ...team, matrix: r.matrix }); toast('Saved'); } catch (e) { toast(errText(e), { error: true }); } finally { setBusy(false); }
  };
  const hide = (k: RoleKey) => (k === one ? '' : 'max-md:hidden'); // a phone shows one role at a time
  const people = (k: RoleKey) => { const n = team.users.filter((u) => u.active && u.role === k).length; return n === 1 ? '1 person' : `${n} people`; };
  return (
    <>
      <div className="mb-4 flex items-center gap-3 md:hidden"><label htmlFor="roles-one" className="font-medium">Role</label><select id="roles-one" className={selectCls} value={one} onChange={(e) => setOne(e.target.value as RoleKey)}>{team.roles.map((r) => <option key={r.key} value={r.key}>{ROLE[r.key]}</option>)}</select></div>
      <div className="overflow-x-auto rounded-[14px] border bg-surface">
        <table className={cn(table, '[&_td:not(:first-child)]:text-center [&_th:not(:first-child)]:text-center')}>
          <thead><tr><th><span className="sr-only">Permission</span></th>{team.roles.map((r) => <th key={r.key} className={cn('!text-[14px] !text-foreground', hide(r.key))}>{ROLE[r.key]}<span className="block text-[13px] font-normal text-muted-foreground">{people(r.key)}</span></th>)}</tr></thead>
          <tbody>{PERM_GROUPS.map(([title, keys]) => <React.Fragment key={title}>
            <tr><th colSpan={6} scope="colgroup" className="!pb-2.5 !pt-6 !text-left !text-[14px] !font-bold !text-foreground">{title}</th></tr>
            {keys.map((k) => { const p = team.permissions.find((x) => x.key === k); return p && (
              <tr key={k}><td>{p.label}</td>{team.roles.map((r) => {
                const covered = k === 'view_billing' && m[r.key].includes('view_calls'); // seeing every call includes these
                const fixed = covered || team.locked_roles.includes(r.key) || (r.key === 'practice_owner' && ['manage_users', 'view_activity'].includes(k));
                return <td key={r.key} className={hide(r.key)}><Checkbox className="size-5 align-middle" checked={covered || m[r.key].includes(k)} disabled={fixed} onCheckedChange={() => toggle(r.key, k)} aria-label={`${ROLE[r.key]}: ${p.label}`} /></td>;
              })}</tr>); })}
          </React.Fragment>)}</tbody>
        </table>
      </div>
      {team.locked_roles.length > 0 && <p className="mt-3 text-muted-foreground">Only an owner can change your role or the owner role.</p>}
      {dirty && <div className="sticky bottom-3 z-20 mt-6 flex flex-wrap items-center gap-2 rounded-[14px] border bg-surface py-3 pl-5 pr-3 shadow-float"><span className="mr-auto font-medium max-sm:w-full">Changes not saved yet</span><Button variant="ghost" onClick={() => setM(team.matrix)}>Discard</Button><Button disabled={busy} onClick={save}>Save changes</Button></div>}
    </>
  );
}

const CH_LABEL: Record<Channel, string> = { in_app: 'In app', text: 'Text', email: 'Email' };
const SHOWN: Channel[] = ['text', 'email']; // in-app choices are kept as saved: Home and the Inbox show every open call;
export function AlertsPanel() {
  const { office, me } = useApp();
  const toast = useToast();
  const [saved, setSaved] = React.useState<NotifyPrefs | null>(null);
  const [d, setD] = React.useState<Pick<NotifyPrefs, 'roles' | 'numbers'> | null>(null);
  const [role, setRole] = React.useState<RoleKey>('receptionist'); const [failed, setFailed] = React.useState(false);
  const [people, setPeople] = React.useState<TeamUser[] | null>(null);
  React.useEffect(() => { let on = true; setPeople(null); teamApi.team(office.id).then((t) => on && setPeople(t.users)).catch(() => {}); return () => { on = false; }; }, [office.id]);
  const dirty = !!d && !!saved && JSON.stringify(d) !== JSON.stringify({ roles: saved.roles, numbers: saved.numbers });
  useUnsaved(dirty);
  React.useEffect(() => { let on = true; setSaved(null); setD(null); setFailed(false); teamApi.prefs(office.id).then((p) => { if (on) { setSaved(p); setD({ roles: p.roles, numbers: p.numbers }); } }).catch(() => on && setFailed(true)); return () => { on = false; }; }, [office.id]);
  if (failed) return <LoadFailed />;
  if (!saved || !d) return <Skeleton className="h-80 w-full" />;
  const flip = (ev: string, ch: Channel) => {
    const cur = d.roles[role][ev] || [];
    setD({ ...d, roles: { ...d.roles, [role]: { ...d.roles[role], [ev]: cur.includes(ch) ? cur.filter((x) => x !== ch) : [...cur, ch] } } });
  };
  const setNum = (i: number, patch: Partial<NotifyPrefs['numbers'][number]>) => setD({ ...d, numbers: d.numbers.map((n, j) => (j === i ? { ...n, ...patch } : n)) });
  const save = async () => {
    try { const p = await teamApi.savePrefs(office.id, { roles: Object.fromEntries(Object.entries(d.roles).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(saved.roles[k as RoleKey]))) as NotifyPrefs['roles'], ...(JSON.stringify(d.numbers) !== JSON.stringify(saved.numbers) ? { numbers: d.numbers } : {}) }); setSaved({ ...saved, ...p }); setD({ roles: p.roles, numbers: p.numbers }); toast('Saved. The next call uses it.'); }
    catch (e) { toast(errText(e), { error: true }); }
  };
  const locked = role === 'practice_owner' && !me.is_admin && office.role !== 'owner' && office.role !== 'practice_owner';
  const nobody = !!people && Object.values(d.roles[role] || {}).some((c) => c.includes('text')) && !people.some((u) => u.active && u.role === role && u.phone);
  const events = saved.events.filter((e) => e.key !== 'any_call');
  const off = [!saved.texts_on && 'Texts to staff are switched off for now, so text choices are saved but not sent.', !saved.emails_on && 'Email alerts are not set up yet.'].filter(Boolean);
  return (
    <>
      {off.length > 0 && <p className="mb-5 text-amber">{off.join(' ')}</p>}
      <div className="mb-4 flex items-center gap-3"><label htmlFor="alert-role" className="font-medium">Alerts for</label><select id="alert-role" className={selectCls} value={role} onChange={(e) => setRole(e.target.value as RoleKey)}>{saved.roles_list.map((r) => <option key={r.key} value={r.key}>{ROLE[r.key]}</option>)}</select></div>
      <div className="overflow-x-auto rounded-[14px] border bg-surface">
        <table className={cn(table, '[&_td:not(:first-child)]:text-center [&_th:not(:first-child)]:text-center')}>
          <thead><tr><th>When</th>{SHOWN.map((c) => <th key={c}>{CH_LABEL[c]}</th>)}</tr></thead>
          <tbody>{events.map((e) => <tr key={e.key}><td>{e.label}</td>{SHOWN.map((c) => <td key={c}><Checkbox className="size-5 align-middle" disabled={locked} checked={(d.roles[role][e.key] || []).includes(c)} onCheckedChange={() => flip(e.key, c)} aria-label={`${e.label}: ${CH_LABEL[c]}`} /></td>)}</tr>)}</tbody>
        </table>
      </div>
      {nobody && <p className="mt-3 text-amber">Nobody with this role has a mobile number, so these texts go to no one. Add one under People.</p>}
      <p className="mt-3 text-muted-foreground">Alerts by text and email never include patient names or what was said.</p>

      <Card className="mt-6" title="Other phones to text" action={<Button variant="outline" disabled={d.numbers.length >= 10} onClick={() => setD({ ...d, numbers: [...d.numbers, { number: '', label: '', events: ['emergency_call'] }] })}><Plus /> Add a phone</Button>}>
        {!d.numbers.length && <p className="text-muted-foreground">For phones that don't belong to one person, like an on-call cell.</p>}
        <div className="divide-y">
          {d.numbers.map((n, i) => (
            <div key={i} className="py-4">
              <div className="flex flex-wrap items-center gap-2">
                <Input className="w-[170px]" value={n.number} onChange={(e) => setNum(i, { number: e.target.value })} placeholder="(555) 555-0100" aria-label="Phone number" />
                <Input className="w-[200px]" value={n.label} onChange={(e) => setNum(i, { label: e.target.value })} placeholder="On-call cell" aria-label="Name for this phone" />
                <Button variant="ghost" size="icon" className="ml-auto" aria-label="Remove this phone" onClick={() => setD({ ...d, numbers: d.numbers.filter((_, j) => j !== i) })}><Trash2 /></Button>
              </div>
              <div className="mt-3 grid gap-2 sm:grid-cols-2">{saved.events.map((e) => (
                <label key={e.key} className="flex items-center gap-2"><Checkbox checked={n.events.includes(e.key)} onCheckedChange={() => setNum(i, { events: n.events.includes(e.key) ? n.events.filter((x) => x !== e.key) : [...n.events, e.key] })} />{e.label}</label>))}</div>
            </div>
          ))}
        </div>
        {!saved.saved && saved.numbers.length > 0 && <p className="mt-2 text-muted-foreground">These phones get a text after every answered call today. Saving keeps them unless you change them.</p>}
      </Card>
      {dirty && <div className="sticky bottom-3 z-20 mt-6 flex flex-wrap items-center gap-2 rounded-[14px] border bg-surface py-3 pl-5 pr-3 shadow-float"><span className="mr-auto font-medium max-sm:w-full">Changes not saved yet</span><Button variant="ghost" onClick={() => setD({ roles: saved.roles, numbers: saved.numbers })}>Discard</Button><Button onClick={save}>Save changes</Button></div>}
    </>
  );
}
