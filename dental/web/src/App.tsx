import { okToLeave } from '@/lib/unsaved';
import * as React from 'react';
import { BarChart3, CalendarDays, Check, ChevronsUpDown, FlaskConical, History, Home, Inbox, LogOut, Menu, Moon, PhoneCall, Search, Settings as SettingsIcon, SlidersHorizontal, Sun, Undo2, Users } from 'lucide-react';
import { api, type CallRow, type Me } from '@/lib/api';
import { DEV, onSignInProblem, signOut, startIdleLogoff } from '@/lib/auth';
import { AppProvider, useApp, useRoute, VIEWS, type View } from '@/lib/store';
import { ToastProvider } from '@/components/toast';
import { PauseBanner } from '@/components/pause';
import { TooltipProvider } from '@/components/ui/tooltip';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet';
import { CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { Initials } from '@/components/bits';
import { callerName, isOpen, isUrgent, reasonText } from '@/lib/format';
import { cn } from '@/lib/utils';
import { officePerms } from '@/lib/team-api';
import { TodayPage } from '@/pages/Today';
import { CallsPage } from '@/pages/Calls';
import { OutreachPage } from '@/pages/Outreach';
import { ReportsPage } from '@/pages/Reports';
import { AppointmentsPage } from '@/pages/Appointments';
import { LabPage } from '@/pages/Lab';
import { labApi } from '@/lib/lab-api';
import { PatientsPage } from '@/pages/Patients';
import { IntegrationsPage } from '@/pages/Integrations';
import { InsurancePage } from '@/pages/Insurance';
import { SettingsPage } from '@/pages/Settings';
import { AgentPage } from '@/pages/Agent';
import { ActivityPage } from '@/pages/Activity';
import { AdminPage } from '@/pages/Admin';

export function Root() {
  const [me, setMe] = React.useState<Me | null>(null);
  const [problem, setProblem] = React.useState<string | null>(null);
  const [noOffice, setNoOffice] = React.useState(false);
  React.useEffect(() => {
    onSignInProblem(setProblem);
    startIdleLogoff();
    api.me().then(setMe).catch((e) => { setNoOffice(e?.status === 403); setProblem(e?.status === 403 ? 'Your account does not have access to an office. Ask your office owner or your Svaraa contact.' : 'Could not load your dashboard. Check your connection and reload.'); });
  }, []);
  if (problem) return <Center><p className="max-w-sm text-center text-muted-foreground">{problem}</p><Button className="mt-4" onClick={() => (noOffice ? signOut() : location.assign('/app'))}>{noOffice ? 'Sign out' : 'Sign in again'}</Button></Center>;
  if (!me) return <Center><Mark /><p className="mt-3 text-sm text-muted-foreground">Loading…</p></Center>;
  return (
    <TooltipProvider delayDuration={300}>
      <ToastProvider>
        <AppProvider me={me}><Shell /></AppProvider>
      </ToastProvider>
    </TooltipProvider>
  );
}

const Center = ({ children }: { children: React.ReactNode }) => <div className="grid h-full place-items-center p-6"><div className="flex flex-col items-center">{children}</div></div>;

const Mark = () => (
  <span className="grid size-7 flex-none place-items-center rounded-lg bg-brand text-white">
    <svg viewBox="0 0 24 24" className="size-[18px]" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden><path d="M4 12c2-5 4-5 6 0s4 5 6 0 3-4 4-2" /></svg>
  </span>
);

/** What this person can open. The server checks every request as well; this only keeps dead ends out of the menu. */
function useAccess() {
  const { office, me, pause } = useApp();
  const perms = officePerms(office); const any = me.is_admin;
  const calls = any || perms.has('view_calls');
  return {
    calls, inbox: calls || perms.has('view_billing'), schedule: any || calls || perms.has('manage_appointments'),
    insights: any || perms.has('view_insights'), lab: any || perms.has('manage_lab'), settings: me.editable_offices.some((o) => o.id === office.id) || any || perms.has('manage_users'), activity: any || perms.has('view_activity'), admin: any,
    agent: any || me.editable_offices.some((o) => o.id === office.id) || !!(pause?.can_change && (pause.available || pause.paused))
  };
}
type Access = ReturnType<typeof useAccess>;
const ALLOWED: Record<View, (a: Access) => boolean> = {
  today: () => true, calls: (a) => a.inbox, appointments: (a) => a.schedule, patients: (a) => a.calls, lab: (a) => a.lab, reports: (a) => a.insights,
  agent: (a) => a.agent, settings: (a) => a.settings, activity: (a) => a.activity, admin: (a) => a.admin, outreach: (a) => a.admin, insurance: (a) => a.admin, integrations: (a) => a.admin
};
const MAIN: [View, React.ElementType][] = [['today', Home], ['calls', Inbox], ['appointments', CalendarDays], ['patients', Users], ['lab', FlaskConical], ['reports', BarChart3]];

function Shell() {
  const { office, calls, aiName } = useApp();
  const [wanted, id, go] = useRoute();
  const [palette, setPalette] = React.useState(false);
  const [menu, setMenu] = React.useState(false);
  const access = useAccess();
  const view: View = ALLOWED[wanted](access) ? wanted : 'today';
  const name = (v: View) => (v === 'agent' ? aiName : VIEWS[v]);
  const counts: Partial<Record<View, number>> = { calls: calls.filter(isOpen).length, lab: useLabUnread(office.id, access.lab, `${view}/${id}`) };
  const open = (v: View, i?: string | null) => { setMenu(false); go(v, i); };

  React.useEffect(() => {
    const on = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setPalette((p) => !p); } };
    addEventListener('keydown', on); return () => removeEventListener('keydown', on);
  }, []);
  React.useEffect(() => { document.title = `${name(view)} | Svaraa`; }, [view, aiName]);

  const page = view === 'calls' ? <CallsPage id={id} go={go} />
    : view === 'agent' ? <AgentPage sub={id} go={go} />
    : view === 'reports' ? <ReportsPage sub={id} go={go} />
    : view === 'appointments' ? <AppointmentsPage go={go} />
    : view === 'lab' ? <LabPage id={id} go={go} />
    : view === 'patients' ? <PatientsPage id={id} go={go} />
    : view === 'integrations' ? <IntegrationsPage />
    : view === 'outreach' ? <OutreachPage />
    : view === 'insurance' ? <InsurancePage />
    : view === 'activity' ? <ActivityPage go={go} />
    : view === 'admin' ? <AdminPage go={go} />
    : view === 'settings' ? <SettingsPage go={go} sub={id} />
    : <TodayPage go={go} />;

  const side = (
    <div className="flex h-full flex-col gap-0.5 overflow-y-auto px-2.5 py-3.5">
      <OfficeMenu />
      <button onClick={() => { setMenu(false); setPalette(true); }} className={navCls(false)}><Search className="size-4" /><span className="flex-1">Search</span><kbd className="font-sans text-[13px]">⌘K</kbd></button>
      <div className="h-3.5 flex-none" />
      <nav className="flex flex-col gap-0.5" aria-label="Main">
        {MAIN.filter(([v]) => ALLOWED[v](access)).map(([v, Icon]) => <NavItem key={v} active={view === v} onClick={() => open(v)} icon={<Icon className="size-4" />} label={name(v)} count={counts[v]} />)}
      </nav>
      <nav className="mt-auto flex flex-col gap-0.5 pt-4" aria-label="Setup">
        {!access.agent ? <div className="flex h-9 flex-none items-center gap-2.5 px-2.5 text-muted-foreground"><PhoneCall className="size-4" /><span className="flex-1 truncate">{aiName}</span><Answering /></div>
          : <NavItem active={view === 'agent'} onClick={() => open('agent')} icon={<PhoneCall className="size-4" />} label={aiName} right={<Answering />} />}
        {access.activity && <NavItem active={view === 'activity'} onClick={() => open('activity')} icon={<History className="size-4" />} label="Activity log" />}
        {access.settings && <NavItem active={view === 'settings'} onClick={() => open('settings')} icon={<SettingsIcon className="size-4" />} label="Settings" />}
        {access.admin && <NavItem active={['admin', 'outreach', 'insurance', 'integrations'].includes(view)} onClick={() => open('admin')} icon={<SlidersHorizontal className="size-4" />} label="Svaraa admin" />}
        <UserMenu />
      </nav>
    </div>
  );

  return (
    <div className="flex h-full">
      <aside className="hidden w-[232px] flex-none border-r bg-ground md:block">{side}</aside>
      <main className="flex min-w-0 flex-1 flex-col overflow-hidden bg-ground">
        <header className="flex h-[54px] flex-none items-center gap-1 border-b bg-surface pl-2 pr-3 md:hidden">
          <Button variant="ghost" size="icon" aria-label={counts.lab ? 'Menu, new lab messages' : 'Menu'} className="relative" onClick={() => setMenu(true)}><Menu />{!!counts.lab && <i className="absolute right-1.5 top-1.5 size-2 rounded-full bg-brand" />}</Button>
          <span className="min-w-0 flex-1 truncate font-medium">{office.name}</span>
          <Button variant="ghost" size="icon" aria-label="Search" onClick={() => setPalette(true)}><Search /></Button>
        </header>
        <PauseBanner />
        <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden pb-14 md:pb-0">{page}</div>
      </main>

      <Sheet open={menu} onOpenChange={setMenu}>
        <SheetContent side="left" showCloseButton={false} className="w-[264px] gap-0 bg-ground p-0" aria-describedby={undefined}><SheetTitle className="sr-only">Menu</SheetTitle>{side}</SheetContent>
      </Sheet>

      <nav aria-label="Main" className="fixed inset-x-0 bottom-0 z-40 flex h-14 border-t bg-surface md:hidden">
        {MAIN.filter(([v]) => v !== 'lab' && ALLOWED[v](access)).map(([v, Icon]) => (
          <button key={v} onClick={() => go(v)} aria-current={view === v ? 'page' : undefined} className={cn('relative flex flex-1 flex-col items-center justify-center gap-0.5 text-[12px] font-medium', view === v ? 'text-foreground [&_svg]:text-brand-ink' : 'text-muted-foreground')}>
            <span className="relative"><Icon className="size-[18px]" />{!!counts[v] && <span className="absolute left-full top-[-5px] ml-0.5 text-[12px] leading-none text-brand-ink tabular">{counts[v]}</span>}</span>{name(v)}
          </button>
        ))}
      </nav>

      <Palette open={palette} setOpen={setPalette} go={go} access={access} name={name} />
    </div>
  );
}

/** Who picks up right now, next to the assistant's name. Says nothing until we know. */
function Answering() {
  const { pause } = useApp();
  if (!pause) return null;
  const off = pause.paused || pause.unsure;
  return <span className={cn('flex items-center gap-1.5 text-[13px] font-normal', off ? 'text-amber' : 'text-muted-foreground')}><i className={cn('size-2 rounded-full', off ? 'bg-amber' : 'bg-green')} />{pause.unsure ? 'Checking' : pause.paused ? 'Paused' : 'On'}</span>;
}

const navCls = (active: boolean) => cn('flex h-9 w-full flex-none items-center gap-2.5 rounded-lg px-2.5 text-left font-medium',
  active ? 'bg-surface text-foreground shadow-[0_0_0_1px_var(--border)] [&>svg]:text-brand-ink' : 'text-muted-foreground hover:bg-accent hover:text-foreground');

function NavItem({ active, onClick, icon, label, count, right }: { active: boolean; onClick: () => void; icon: React.ReactNode; label: string; count?: number; right?: React.ReactNode }) {
  return <button onClick={onClick} aria-current={active ? 'page' : undefined} className={navCls(active)}>{icon}<span className="min-w-0 flex-1 truncate">{label}</span>{right}{!!count && <span className="text-[13px] text-brand-ink tabular">{count}</span>}</button>;
}

function OfficeMenu() {
  const { office, offices, setOffice } = useApp();
  const inner = <><Mark /><span className="min-w-0 flex-1 truncate font-medium">{office.name}</span></>;
  if (offices.length < 2) return <div className="mb-2 flex items-center gap-2.5 p-2">{inner}</div>;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-label={`Office: ${office.name}. Change office`} className="mb-2 flex w-full flex-none items-center gap-2.5 rounded-lg p-2 text-left hover:bg-accent">{inner}<ChevronsUpDown className="size-4 flex-none text-muted-foreground" /></DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-[240px]">
        {offices.map((o) => <DropdownMenuItem key={o.id} onSelect={() => { if (o.id === office.id || !okToLeave()) return; setOffice(o.id); location.hash = location.hash.split('/')[0]; }}><span className="min-w-0 flex-1 truncate">{o.name}</span>{o.id === office.id && <Check className="text-brand-ink" />}</DropdownMenuItem>)}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function UserMenu() {
  const { me, office, dark, setDark } = useApp();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className="mt-1.5 flex w-full flex-none items-center gap-2.5 rounded-lg p-2 text-left hover:bg-accent">
        <Initials name={me.email} size="sm" />
        <span className="min-w-0 flex-1"><span className="block truncate font-medium leading-tight">{me.email.split('@')[0]}</span><span className="block truncate text-[13px] leading-tight text-muted-foreground">{(office as { role_label?: string }).role_label}{DEV && ', local preview'}</span></span>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" side="top" className="w-[220px]">
        <DropdownMenuLabel className="truncate font-normal text-muted-foreground">{me.email}</DropdownMenuLabel>
        <DropdownMenuItem onSelect={() => setDark(!dark)}>{dark ? <Sun /> : <Moon />} {dark ? 'Light mode' : 'Dark mode'}</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => location.assign('/app/classic')}><Undo2 /> Classic view</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => { if (okToLeave()) signOut(); }}><LogOut /> Sign out</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Cases with a message from the lab nobody has read, for the menu. Counts only; checked every minute and after each page change. */
function useLabUnread(officeId: string, on: boolean, at: string) {
  const [n, setN] = React.useState(0);
  React.useEffect(() => {
    if (!on) { setN(0); return; }
    let live = true;
    const load = () => { if (document.visibilityState === 'visible') labApi.summary(officeId).then((s) => live && setN(s.unread)).catch(() => {}); };
    load(); const t = setInterval(load, 60000);
    return () => { live = false; clearInterval(t); };
  }, [officeId, on, at]);
  return n;
}

function Palette({ open, setOpen, go, access, name }: { open: boolean; setOpen: (o: boolean) => void; go: (v: View, id?: string | null) => void; access: Access; name: (v: View) => string }) {
  const { calls, setDark, dark } = useApp();
  const run = (fn: () => void) => { setOpen(false); fn(); };
  const [q, setQ] = React.useState('');
  React.useEffect(() => { if (!open) setQ(''); }, [open]);
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean); const digits = q.replace(/\D/g, '');
  const phone = digits.length > 2 && !/[a-z]/i.test(q);
  const hit = (c: CallRow) => !words.length || (phone ? (c.from_number || '').includes(digits) : words.every((w) => `${callerName(c)} ${reasonText(c)}`.toLowerCase().includes(w)));
  const found = calls.filter(hit); const todo = found.filter(isOpen).slice(0, 6); const rest = found.filter((c) => !todo.includes(c)).slice(0, 40);
  return (
    <CommandDialog open={open} onOpenChange={setOpen} title="Search" description="Jump to a page or a call" filter={(v, s, k) => (k?.[0] === 'hit' || v.toLowerCase().includes(s.trim().toLowerCase()) ? 1 : 0)}>
      <CommandInput value={q} onValueChange={setQ} placeholder="Name, phone number or page" />
      <CommandList>
        <CommandEmpty>Nothing found.</CommandEmpty>
        <CommandGroup heading="Go to">
          {(Object.keys(VIEWS) as View[]).filter((v) => ALLOWED[v](access)).map((v) => <CommandItem key={v} onSelect={() => run(() => go(v))}>{name(v)}</CommandItem>)}
        </CommandGroup>
        {todo.length > 0 && (
          <CommandGroup heading="Waiting on you">
            {todo.map((c) => <CommandItem key={c.id} value={'open-' + c.id} keywords={['hit']} onSelect={() => run(() => go('calls', c.id))}>
              {isUrgent(c) && <i className="size-1.5 rounded-full bg-red" />}{callerName(c)}<span className="ml-auto truncate text-xs text-muted-foreground">{reasonText(c)}</span>
            </CommandItem>)}
          </CommandGroup>
        )}
        <CommandGroup heading="Calls">
          {rest.map((c) => <CommandItem key={c.id} value={'call-' + c.id} keywords={['hit']} onSelect={() => run(() => go('calls', c.id))}>
            {callerName(c)}<span className="ml-auto truncate text-xs text-muted-foreground">{reasonText(c)}</span>
          </CommandItem>)}
        </CommandGroup>
        <CommandGroup heading="Actions">
          <CommandItem onSelect={() => run(() => setDark(!dark))}>{dark ? 'Light mode' : 'Dark mode'}</CommandItem>
          <CommandItem onSelect={() => run(() => location.assign('/app/classic'))}>Open classic view</CommandItem>
          <CommandItem onSelect={() => run(() => { if (okToLeave()) signOut(); })}>Sign out</CommandItem>
        </CommandGroup>
      </CommandList>
    </CommandDialog>
  );
}

