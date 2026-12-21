import * as React from 'react';
import { Lock, Plus, Save, ShieldCheck, Trash2, UserPlus } from 'lucide-react';
import { useApp } from '@/lib/store';
import { Empty, Pill } from '@/components/bits';
import { Card } from '@/components/dash';
import { RetentionCard } from '@/components/retention';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import { Skeleton } from '@/components/ui/skeleton';
import { useToast } from '@/components/toast';
import { IDLE_MS } from '@/lib/auth';
import { ApiError } from '@/lib/api';
import { actionText, officePerms, teamApi, type AuditEntry, type Channel, type NotifyPrefs, type Perm, type RoleKey, type RoleOffice, type Team } from '@/lib/team-api';
import { cn } from '@/lib/utils';

/*
 * Settings > Users, Roles, Notifications, Security. All real: the server checks "Manage users and security"
 * on every call (src/dashboard/team-api.js), so these screens only hide what it would refuse.
 */

const ERR: Record<string, string> = {
  owner_only: 'Only a Practice Owner can give or take the Practice Owner role.', not_yourself: "You can't change your own role or access.",
  last_owner: 'The office needs at least one active Practice Owner.', already_on_team: 'That person is already on this team.',
  invites_not_configured: 'Invites are not set up on this server yet.', invite_failed: 'Could not send the invite. Try again.', forbidden: 'Your role does not allow this.'
};
const errText = (e: unknown) => {
  const b = (e as ApiError)?.body as { error?: string; errors?: string[] } | null;
  return b?.errors?.join(' ') || ERR[b?.error || ''] || 'Something went wrong. Try again.';
};
const sel = 'h-9 rounded-md border bg-surface px-2 text-[13.5px] outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-60';
const th = 'px-3 py-2.5 text-left text-[11.5px] font-semibold uppercase tracking-wide text-muted-foreground';
const pretty = (n: string) => { const d = n.replace(/\D/g, '').slice(-10); return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : n; };

function useCanManage() {
  const { office, me } = useApp();
  return me.is_admin || officePerms(office).has('manage_users');
}

function NoAccess() {
  return <Card className="mt-5"><Empty icon={<Lock />} title="Only people who manage users can see this">Ask your Practice Owner if something needs to change.</Empty></Card>;
}

function useTeam() {
  const { office } = useApp();
  const toast = useToast();
  const [team, setTeam] = React.useState<Team | null>(null);
  const load = React.useCallback(() => teamApi.team(office.id).then(setTeam).catch((e) => toast(errText(e), { error: true })), [office.id]);
  React.useEffect(() => { setTeam(null); load(); }, [load]);
  return [team, setTeam, load] as const;
}

/* ---------------- Users ---------------- */
export function UsersPanel() {
  const canManage = useCanManage();
  if (!canManage) return <NoAccess />;
  return <Users />;
}

function Users() {
  const { office } = useApp();
  const toast = useToast();
  const [team, setTeam] = useTeam();
  const [f, setF] = React.useState({ name: '', email: '', role: 'receptionist' as RoleKey, phone: '' });
  const [busy, setBusy] = React.useState(false);
  if (!team) return <div className="mt-5 space-y-3"><Skeleton className="h-28 w-full" /><Skeleton className="h-64 w-full" /></div>;
  const roles = team.roles.filter((r) => r.key !== 'practice_owner' || team.can_assign_owner);

  const invite = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true);
    try {
      const r = await teamApi.invite(office.id, { name: f.name, email: f.email, role: f.role, ...(f.phone ? { phone: f.phone } : {}) });
      setTeam({ ...team, users: [...team.users, r.user] });
      setF({ name: '', email: '', role: f.role, phone: '' });
      toast(r.email_sent ? `Invite sent to ${r.user.email}. They set a password and an authenticator app at first sign-in.` : `${r.user.email} already has a Svaraa sign-in and now has access to this office.`);
    } catch (err) { toast(errText(err), { error: true }); } finally { setBusy(false); }
  };
  const change = async (sub: string, patch: Parameters<typeof teamApi.update>[2], ok: string) => {
    try {
      const r = await teamApi.update(office.id, sub, patch);
      setTeam({ ...team, users: team.users.map((u) => (u.sub === sub ? r.user : u)) });
      toast(ok);
    } catch (err) { toast(errText(err), { error: true }); }
  };

  return (
    <div className="mt-5 space-y-4">
      <Card title="Invite user" sub="They get an email with a temporary password. A one-time code (MFA) is required at every sign-in.">
        <form onSubmit={invite} className="grid gap-3 md:grid-cols-[1fr_1fr_190px_170px_auto] md:items-end">
          <label className="space-y-1.5 text-[13px] font-medium">Name<Input required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Rachel Ortiz" /></label>
          <label className="space-y-1.5 text-[13px] font-medium">Email<Input required type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} placeholder="rachel@practice.com" /></label>
          <label className="space-y-1.5 text-[13px] font-medium">Role
            <select className={cn(sel, 'block w-full')} value={f.role} onChange={(e) => setF({ ...f, role: e.target.value as RoleKey })}>
              {roles.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
            </select>
          </label>
          <label className="space-y-1.5 text-[13px] font-medium">Mobile <span className="font-normal text-faint">(for texts)</span><Input value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} placeholder="Optional" /></label>
          <Button type="submit" disabled={busy || !team.invites_on} className="gap-1.5"><UserPlus className="size-4" />Invite user</Button>
        </form>
      </Card>

      <section className="overflow-x-auto rounded-xl bg-surface shadow-card">
        <table className="w-full min-w-[820px] text-[14px]">
          <thead className="border-b bg-tile"><tr><th className={th}>Name</th><th className={th}>Email</th><th className={th}>Role</th><th className={th}>Mobile</th><th className={th}>Status</th><th className={th}>Access</th></tr></thead>
          <tbody className="divide-y">
            {team.users.map((u) => {
              const self = u.sub === team.me;
              const lockRole = self || (u.role === 'practice_owner' && !team.can_assign_owner);
              return (
                <tr key={u.sub} className={cn(!u.active && 'text-muted-foreground')}>
                  <td className="px-3 py-2.5 font-medium">{u.name || u.email.split('@')[0]}{self && <span className="ml-1.5 text-[12px] font-normal text-faint">(you)</span>}</td>
                  <td className="px-3 py-2.5">{u.email}</td>
                  <td className="px-3 py-2.5">
                    <select aria-label={`Role for ${u.email}`} className={cn(sel, 'w-[170px]')} value={u.role} disabled={lockRole}
                      onChange={(e) => change(u.sub, { role: e.target.value as RoleKey }, `${u.name || u.email} is now ${team.roles.find((r) => r.key === e.target.value)?.label}.`)}>
                      {team.roles.filter((r) => r.key === u.role || r.key !== 'practice_owner' || team.can_assign_owner).map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
                    </select>
                  </td>
                  <td className="px-3 py-2.5"><PhoneCell value={u.phone} onSave={(phone) => change(u.sub, { phone }, phone ? 'Mobile saved.' : 'Mobile removed.')} /></td>
                  <td className="px-3 py-2.5">{u.active ? <Pill tone="green">Active</Pill> : <Pill>Disabled</Pill>}</td>
                  <td className="px-3 py-2.5">
                    {!self && <Button variant="outline" size="sm" disabled={u.role === 'practice_owner' && !team.can_assign_owner}
                      onClick={() => change(u.sub, { active: !u.active }, u.active ? `${u.name || u.email} can no longer sign in to ${office.name}.` : `${u.name || u.email} can sign in again.`)}>
                      {u.active ? 'Disable' : 'Enable'}
                    </Button>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>
      <p className="px-1 text-[12.5px] text-muted-foreground">Disable turns off access to this office right away. Their sign-in stays, in case they work at another office.</p>
    </div>
  );
}

function PhoneCell({ value, onSave }: { value: string; onSave: (v: string) => void }) {
  const [v, setV] = React.useState(value ? pretty(value) : '');
  React.useEffect(() => setV(value ? pretty(value) : ''), [value]);
  const dirty = (v.replace(/\D/g, '').slice(-10)) !== (value || '').replace(/\D/g, '').slice(-10);
  return (
    <div className="flex items-center gap-1.5">
      <Input className="h-8 w-[150px]" value={v} onChange={(e) => setV(e.target.value)} placeholder="Add mobile" onKeyDown={(e) => { if (e.key === 'Enter' && dirty) onSave(v); }} />
      {dirty && <Button size="sm" variant="outline" onClick={() => onSave(v)}>Save</Button>}
    </div>
  );
}

/* ---------------- Roles ---------------- */
export function RolesPanel() {
  const canManage = useCanManage();
  if (!canManage) return <NoAccess />;
  return <Roles />;
}

function Roles() {
  const { office } = useApp();
  const toast = useToast();
  const [team, setTeam] = useTeam();
  const [m, setM] = React.useState<Record<string, Perm[]> | null>(null);
  React.useEffect(() => { if (team) setM(team.matrix); }, [team]);
  if (!team || !m) return <Skeleton className="mt-5 h-80 w-full" />;
  const dirty = JSON.stringify(m) !== JSON.stringify(team.matrix);
  const toggle = (role: RoleKey, p: Perm) => setM({ ...m, [role]: m[role].includes(p) ? m[role].filter((x) => x !== p) : [...m[role], p] });
  const save = async () => {
    try { const r = await teamApi.saveRoles(office.id, m); setTeam({ ...team, matrix: r.matrix }); toast("Saved. It applies to everyone's next click."); }
    catch (e) { toast(errText(e), { error: true }); }
  };
  return (
    <Card className="mt-5" title="Roles and permissions" sub={`Tick what each role may do. ${team.super_admin_label} (Svaraa) always has full access. Checked on the server, not just hidden.`}
      action={<div className="flex gap-2">{dirty && <Button variant="outline" size="sm" onClick={() => setM(team.matrix)}>Undo</Button>}<Button size="sm" className="gap-1.5" disabled={!dirty} onClick={save}><Save className="size-4" />Save</Button></div>}>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[760px] text-[14px]">
          <thead className="border-b"><tr><th className={th}>Permission</th><th className={cn(th, 'text-center')}>{team.super_admin_label}</th>{team.roles.map((r) => <th key={r.key} className={cn(th, 'text-center')}>{r.label}</th>)}</tr></thead>
          <tbody className="divide-y">
            {team.permissions.map((p) => (
              <tr key={p.key}>
                <td className="px-3 py-2.5">{p.label}</td>
                <td className="px-3 py-2.5 text-center"><Checkbox checked disabled aria-label={`${team.super_admin_label}: ${p.label}`} /></td>
                {team.roles.map((r) => {
                  const locked = r.key === 'practice_owner' && p.key === 'manage_users';
                  return <td key={r.key} className="px-3 py-2.5 text-center"><Checkbox checked={m[r.key].includes(p.key)} disabled={locked} onCheckedChange={() => toggle(r.key, p.key)} aria-label={`${r.label}: ${p.label}`} /></td>;
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-3 text-[12.5px] text-muted-foreground">Practice Owners always keep "Manage users and security", so the office can't lock itself out. "See billing conversations" shows only billing and insurance calls.</p>
    </Card>
  );
}

/* ---------------- Notifications ---------------- */
export function NotificationsPanel() {
  const canManage = useCanManage();
  if (!canManage) return <NoAccess />;
  return <Notifications />;
}

const CH_LABEL: Record<Channel, string> = { in_app: 'In app', text: 'Text', email: 'Email' };
function Notifications() {
  const { office } = useApp();
  const toast = useToast();
  const [saved, setSaved] = React.useState<NotifyPrefs | null>(null);
  const [d, setD] = React.useState<Pick<NotifyPrefs, 'roles' | 'numbers'> | null>(null);
  const [role, setRole] = React.useState<RoleKey>('receptionist');
  React.useEffect(() => { teamApi.prefs(office.id).then((p) => { setSaved(p); setD({ roles: p.roles, numbers: p.numbers }); }).catch((e) => toast(errText(e), { error: true })); }, [office.id]);
  if (!saved || !d) return <Skeleton className="mt-5 h-80 w-full" />;
  const dirty = JSON.stringify(d) !== JSON.stringify({ roles: saved.roles, numbers: saved.numbers });
  const flip = (ev: string, ch: Channel) => {
    const cur = d.roles[role][ev] || [];
    setD({ ...d, roles: { ...d.roles, [role]: { ...d.roles[role], [ev]: cur.includes(ch) ? cur.filter((x) => x !== ch) : [...cur, ch] } } });
  };
  const setNum = (i: number, patch: Partial<NotifyPrefs['numbers'][number]>) => setD({ ...d, numbers: d.numbers.map((n, j) => (j === i ? { ...n, ...patch } : n)) });
  const save = async () => {
    try { const p = await teamApi.savePrefs(office.id, d); setSaved({ ...saved, ...p }); setD({ roles: p.roles, numbers: p.numbers }); toast('Saved. The next call uses it.'); }
    catch (e) { toast(errText(e), { error: true }); }
  };
  const events = saved.events.filter((e) => e.key !== 'any_call');
  return (
    <div className="mt-5 space-y-4">
      {(!saved.texts_on || !saved.emails_on) && (
        <div className="rounded-xl border border-amber/30 bg-amber-soft px-4 py-3 text-[13px] text-amber">
          {!saved.texts_on && 'Texts to staff are switched off on this server, so text choices are saved but not sent yet. '}
          {!saved.emails_on && 'Email alerts are not set up on this server yet.'}
        </div>
      )}
      <Card title="Notifications" sub="Choose who is told about what, and how. Texts go to each person's mobile (Users tab). Emails never include patient names, numbers or what was said."
        action={<div className="flex gap-2">{dirty && <Button variant="outline" size="sm" onClick={() => setD({ roles: saved.roles, numbers: saved.numbers })}>Undo</Button>}<Button size="sm" className="gap-1.5" disabled={!dirty} onClick={save}><Save className="size-4" />Save</Button></div>}>
        <label className="mb-3 block w-[230px] space-y-1.5 text-[12.5px] text-muted-foreground">Preferences for role
          <select className={cn(sel, 'block w-full text-foreground')} value={role} onChange={(e) => setRole(e.target.value as RoleKey)}>
            {saved.roles_list.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
          </select>
        </label>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[560px] text-[14px]">
            <thead className="border-b"><tr><th className={th}>Event</th>{saved.channels.map((c) => <th key={c} className={cn(th, 'text-center')}>{CH_LABEL[c]}</th>)}</tr></thead>
            <tbody className="divide-y">
              {events.map((e) => (
                <tr key={e.key}><td className="px-3 py-2.5">{e.label}</td>
                  {saved.channels.map((c) => <td key={c} className="px-3 py-2.5 text-center"><Checkbox checked={(d.roles[role][e.key] || []).includes(c)} onCheckedChange={() => flip(e.key, c)} aria-label={`${e.label} by ${CH_LABEL[c]}`} /></td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <Card title="Other numbers to text" sub="Phones that are not users, like an on-call cell. Each gets a short text for the events ticked."
        action={<Button variant="outline" size="sm" className="gap-1.5" disabled={d.numbers.length >= 10} onClick={() => setD({ ...d, numbers: [...d.numbers, { number: '', label: '', events: ['emergency_call'] }] })}><Plus className="size-4" />Add number</Button>}>
        {!d.numbers.length && <p className="text-[13px] text-muted-foreground">No extra numbers yet.</p>}
        <div className="space-y-3">
          {d.numbers.map((n, i) => (
            <div key={i} className="rounded-lg border p-3">
              <div className="flex flex-wrap items-center gap-2">
                <Input className="h-9 w-[170px]" value={n.number} onChange={(e) => setNum(i, { number: e.target.value })} placeholder="(555) 555-0100" aria-label="Phone number" />
                <Input className="h-9 w-[200px]" value={n.label} onChange={(e) => setNum(i, { label: e.target.value })} placeholder="Label, e.g. On-call cell" aria-label="Label" />
                <Button variant="ghost" size="icon" className="ml-auto" aria-label="Remove number" onClick={() => setD({ ...d, numbers: d.numbers.filter((_, j) => j !== i) })}><Trash2 className="size-4" /></Button>
              </div>
              <div className="mt-2.5 flex flex-wrap gap-x-4 gap-y-2">
                {saved.events.map((e) => (
                  <label key={e.key} className="flex items-center gap-1.5 text-[13px]">
                    <Checkbox checked={n.events.includes(e.key)} onCheckedChange={() => setNum(i, { events: n.events.includes(e.key) ? n.events.filter((x) => x !== e.key) : [...n.events, e.key] })} />{e.label}
                  </label>
                ))}
              </div>
            </div>
          ))}
        </div>
        {!saved.saved && saved.numbers.length > 0 && <p className="mt-3 text-[12.5px] text-muted-foreground">These numbers get a text after every answered call today. Saving keeps them unless you change them.</p>}
      </Card>
    </div>
  );
}

/* ---------------- Security + audit log ---------------- */
export function SecurityPanel() {
  const { me, office } = useApp();
  const canManage = useCanManage();
  const o = office as RoleOffice;
  return (
    <div className="mt-5 grid gap-4 lg:grid-cols-2">
      <div className="space-y-4">
        <Card title={<span className="flex items-center gap-2"><ShieldCheck className="size-4 text-green" />Security</span>} sub="How sign-in and patient details are protected. Always on.">
          <ul className="space-y-2 text-[14px]">
            {[
              'A one-time code (MFA) is required at every sign-in.',
              `You are signed out after ${Math.round(IDLE_MS / 60000)} minutes without activity.`,
              'Only invited people can sign in. Each person sees only their own offices, and only what their role allows.',
              'Opening a call, playing a recording, exporting calls and changing access are all written to the audit log.',
              'Patient details are stored encrypted on HIPAA-eligible AWS services.'
            ].map((t) => <li key={t} className="flex gap-2"><Lock className="mt-0.5 size-4 flex-none text-faint" />{t}</li>)}
          </ul>
        </Card>
        {canManage && <RetentionCard key={office.id} />}
        <Card title="You">
          <div className="flex flex-wrap items-center gap-2 text-[14px]">{me.email}<Pill tone="blue">{o.role_label || 'Staff'}</Pill>{me.is_admin && <Pill tone="green">Svaraa admin</Pill>}</div>
        </Card>
      </div>
      {canManage ? <AuditLog /> : <Card title="Audit log and access history"><p className="text-[13px] text-muted-foreground">Only people who manage users can see the audit log.</p></Card>}
    </div>
  );
}

function AuditLog() {
  const { office } = useApp();
  const [rows, setRows] = React.useState<AuditEntry[] | null>(null);
  const [days, setDays] = React.useState(7);
  React.useEffect(() => { setRows(null); teamApi.audit(office.id, days).then((r) => setRows(r.entries)).catch(() => setRows([])); }, [office.id, days]);
  return (
    <Card title="Audit log and access history" sub="Who opened or changed what, newest first."
      action={<select aria-label="Days" className={sel} value={days} onChange={(e) => setDays(Number(e.target.value))}><option value={1}>Today</option><option value={7}>7 days</option><option value={30}>30 days</option></select>}>
      {!rows ? <Skeleton className="h-60 w-full" /> : !rows.length ? <p className="text-[13px] text-muted-foreground">Nothing in this period.</p> : (
        <ul className="max-h-[520px] divide-y overflow-y-auto">
          {rows.map((e, i) => (
            <li key={i} className="py-2.5">
              <div className="text-[14px]"><span className="font-semibold">{e.who}</span> · {actionText(e)}</div>
              <div className="text-[12px] tabular text-faint">{new Date(e.at).toLocaleString([], { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}</div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
