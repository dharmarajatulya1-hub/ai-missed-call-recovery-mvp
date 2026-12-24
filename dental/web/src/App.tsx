import * as React from 'react';
import { BarChart3, Bell, Bot, CalendarDays, FlaskConical, Plug, Users, Workflow, Command as CommandIcon, LayoutDashboard, LogOut, MapPin, Megaphone, Moon, Phone, PhoneCall, Plus, Search, Settings as SettingsIcon, ShieldCheck, Sun, Undo2 } from 'lucide-react';
import { api, type Me } from '@/lib/api';
import { DEV, onSignInProblem, signOut, startIdleLogoff } from '@/lib/auth';
import { AppProvider, RANGE_LABEL, useApp, useRoute, VIEWS, type RangeKey, type View } from '@/lib/store';
import { ToastProvider } from '@/components/toast';
import { PauseBanner } from '@/components/pause';
import { TooltipProvider } from '@/components/ui/tooltip';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { Initials, Kbd } from '@/components/bits';
import { callerName, isOpen, isUrgent, reasonText } from '@/lib/format';
import { cn } from '@/lib/utils';
import { officePerms, wantsInApp } from '@/lib/team-api';
import { TodayPage } from '@/pages/Today';
import { CallsPage } from '@/pages/Calls';
import { OutreachPage } from '@/pages/Outreach';
import { ReportsPage } from '@/pages/Reports';
import { AppointmentsPage } from '@/pages/Appointments';
import { LabPage } from '@/pages/Lab';
import { labApi } from '@/lib/lab-api';
import { PatientsPage } from '@/pages/Patients';
import { WorkflowsPage } from '@/pages/Workflows';
import { IntegrationsPage } from '@/pages/Integrations';
import { InsurancePage } from '@/pages/Insurance';
import { SettingsPage } from '@/pages/Settings';
import { AgentPage } from '@/pages/Agent';

export function Root() {
  const [me, setMe] = React.useState<Me | null>(null);
  const [problem, setProblem] = React.useState<string | null>(null);
  React.useEffect(() => {
    onSignInProblem(setProblem);
    startIdleLogoff();
    api.me().then(setMe).catch((e) => setProblem(e?.status === 403 ? 'Your account is not linked to an office yet. Ask your Svaraa contact to add you.' : 'Could not load your dashboard. Check your connection and reload.'));
  }, []);
  if (problem) return <Center><p className="max-w-sm text-center text-muted-foreground">{problem}</p><Button className="mt-4" onClick={() => location.assign('/app')}>Sign in again</Button></Center>;
  if (!me) return <Center><Logo /><p className="mt-3 text-sm text-muted-foreground">Loading…</p></Center>;
  return (
    <TooltipProvider delayDuration={300}>
      <ToastProvider>
        <AppProvider me={me}><Shell /></AppProvider>
      </ToastProvider>
    </TooltipProvider>
  );
}

const Center = ({ children }: { children: React.ReactNode }) => <div className="grid h-full place-items-center p-6"><div className="flex flex-col items-center">{children}</div></div>;

function Logo({ small, onDark }: { small?: boolean; onDark?: boolean }) {
  return (
    <div className="flex items-center gap-2">
      <span className={cn('grid place-items-center rounded-lg bg-brand text-white', small ? 'size-6' : 'size-7')}>
        <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"><path d="M4 12c2-5 4-5 6 0s4 5 6 0 3-4 4-2" /></svg>
      </span>
      <span className={cn('text-[15px] font-bold tracking-tight', onDark && 'text-white')}>Svaraa</span>
    </div>
  );
}

const NAV: { view: View; icon: React.ElementType; demo?: boolean }[] = [
  { view: 'today', icon: LayoutDashboard }, { view: 'calls', icon: Phone }, { view: 'appointments', icon: CalendarDays }, { view: 'lab', icon: FlaskConical }, { view: 'patients', icon: Users, demo: true }, { view: 'reports', icon: BarChart3 }, { view: 'outreach', icon: Megaphone }, { view: 'insurance', icon: ShieldCheck }
];

function Shell() {
  const { me, office, calls, aiName, pause } = useApp();
  const [view, id, go] = useRoute();
  const [palette, setPalette] = React.useState(false);
  const openCount = calls.filter(isOpen).length;
  const lab = officePerms(office).has('manage_lab');
  const counts: Partial<Record<View, number>> = { calls: openCount, lab: useLabUnread(office.id, lab, `${view}/${id}`) };
  const isOwner = officePerms(office).has('manage_users') || me.is_admin;
  const insights = officePerms(office).has('view_insights') || me.is_admin;
  const nav = NAV.filter((n) => (insights || n.view !== 'reports') && (lab || n.view !== 'lab'));

  React.useEffect(() => {
    const on = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setPalette((p) => !p); } };
    addEventListener('keydown', on); return () => removeEventListener('keydown', on);
  }, []);
  React.useEffect(() => { document.title = `${VIEWS[view]} · Svaraa`; }, [view]);

  const lastCall = calls[0]?.started_at;
  const page = view === 'calls' ? <CallsPage id={id} go={go} />
    : view === 'agent' ? <AgentPage go={go} />
    : view === 'reports' ? (insights ? <ReportsPage /> : <TodayPage go={go} />)
    : view === 'appointments' ? <AppointmentsPage />
    : view === 'lab' ? (lab ? <LabPage id={id} go={go} /> : <TodayPage go={go} />)
    : view === 'patients' ? <PatientsPage />
    : view === 'workflows' ? <WorkflowsPage />
    : view === 'integrations' ? <IntegrationsPage />
    : view === 'outreach' ? <OutreachPage />
    : view === 'insurance' ? <InsurancePage />
    : view === 'settings' ? <SettingsPage sub={id} />
    : <TodayPage go={go} />;
  // The home page sits on the grey ground with white cards; work pages keep one white surface.
  const onGround = ['today', 'agent', 'outreach', 'insurance', 'settings', 'reports', 'lab', 'patients', 'workflows', 'integrations'].includes(view);

  return (
    <div className="flex h-full">
      {/* Sidebar (desktop): navy */}
      <aside className="hidden w-[248px] flex-none flex-col bg-sidebar px-3 py-4 text-sidebar-foreground md:flex">
        <div className="mb-4 flex items-center justify-between px-2"><Logo onDark /><span className="rounded-md bg-white/10 px-1.5 text-[11px] font-semibold text-white/80">Dental</span></div>
        <nav className="flex flex-col gap-0.5" aria-label="Dashboard sections">
          {nav.map(({ view: v, icon: Icon, demo }) => (
            <NavItem key={v} active={view === v} onClick={() => go(v)} icon={<Icon className="size-4" />} label={VIEWS[v]} count={counts[v]} demo={demo} />
          ))}
          <div className="mt-4 px-2.5 pb-1 text-[11px] font-semibold uppercase tracking-wider text-white/45">Manage</div>
          <NavItem active={view === 'agent'} onClick={() => go('agent')} icon={<Bot className="size-4" />} label="AI voice agent" />
          <NavItem active={view === 'workflows'} onClick={() => go('workflows')} icon={<Workflow className="size-4" />} label="Workflows" demo />
          <NavItem active={view === 'integrations'} onClick={() => go('integrations')} icon={<Plug className="size-4" />} label="Integrations" />
          <NavItem active={view === 'settings'} onClick={() => go('settings')} icon={<SettingsIcon className="size-4" />} label="Settings" />
        </nav>
        <div className="mt-auto space-y-2 border-t border-sidebar-border pt-3">
          <div className="px-2">
            <div className="truncate text-[13px] font-semibold text-white">{office.name}</div>
            <div className="text-[11.5px] text-white/55">{office.booking_mode === 'live' ? 'Books into your schedule' : 'Takes visit requests'}</div>
          </div>
          <div className="flex items-center gap-2 px-2 text-[12.5px]">{!pause ? <><i className="size-2 flex-none rounded-full bg-white/40" /><span className="text-white/70">Checking who answers</span></>
            : pause.paused || pause.unsure
            ? <><i className="size-2 flex-none rounded-full bg-[#fbbf24]" /><span className="text-white/85">{pause.unsure ? 'Checking who answers' : `${aiName} is paused`}</span></>
            : <><i className="pulse-dot size-2 flex-none rounded-full bg-[#4ade80]" /><span className="text-white/85">{aiName} is answering calls</span></>}</div>
          <div className="px-2 text-[11.5px] text-white/50">{lastCall ? `Last call ${new Date(lastCall).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}` : 'No calls in the last 30 days'}</div>
          <UserMenu />
        </div>
      </aside>

      {/* Work area */}
      <main className="flex min-w-0 flex-1 flex-col overflow-hidden bg-ground">
        <TopBar view={view} openPalette={() => setPalette(true)} go={go} />
        <PauseBanner />
        <div className={cn('min-h-0 flex-1 overflow-y-auto pb-16 md:pb-0', !onGround && 'bg-surface')}>{page}</div>
      </main>

      {/* Bottom nav (phone) */}
      <nav className="fixed inset-x-0 bottom-0 z-40 flex h-14 border-t bg-sidebar md:hidden">
        {nav.filter((n) => ['today', 'calls', 'appointments', 'reports'].includes(n.view)).concat({ view: 'settings' as View, icon: SettingsIcon }).map(({ view: v, icon: Icon }) => (
          <button key={v} onClick={() => go(v)} className={cn('relative flex flex-1 flex-col items-center justify-center gap-0.5 text-[11px] font-medium', view === v ? 'text-white' : 'text-white/55')}>
            <Icon className="size-[18px]" />{VIEWS[v]}
            {!!counts[v] && <span className="absolute right-[22%] top-1.5 rounded-full bg-amber px-1 text-[10px] font-bold leading-4 text-white">{counts[v]}</span>}
          </button>
        ))}
      </nav>

      <Palette open={palette} setOpen={setPalette} go={go} isOwner={isOwner} insights={insights} lab={lab} />
    </div>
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

/** One bar for every page: search, office (location), date range, quick actions. */
function TopBar({ view, openPalette, go }: { view: View; openPalette: () => void; go: (v: View, id?: string | null) => void }) {
  const { office, offices, setOffice, range, setRange, calls, dark, setDark } = useApp();
  const next = calls.find(isOpen);
  return (
    <header className="flex-none border-b bg-surface">
      <div className="flex h-[56px] items-center gap-2 px-4 md:px-6">
        <div className="md:hidden"><Logo small /></div>
        <button onClick={openPalette} className="hidden h-9 w-full max-w-[420px] items-center gap-2 rounded-lg border bg-tile px-3 text-left text-[13px] text-faint hover:bg-accent sm:flex">
          <Search className="size-4" /><span className="flex-1">Search calls, patients, pages</span><Kbd>⌘K</Kbd>
        </button>
        <div className="ml-auto flex items-center gap-1.5">
          {DEV && <span className="mr-1 rounded-md bg-amber-soft px-1.5 py-0.5 text-[11px] font-semibold text-amber">Local preview</span>}
          <Bell_ go={go} />
          <Button variant="ghost" size="icon" aria-label={dark ? 'Light mode' : 'Dark mode'} onClick={() => setDark(!dark)}>{dark ? <Sun className="size-4" /> : <Moon className="size-4" />}</Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button size="sm" className="gap-1.5"><Plus className="size-4" /> <span className="hidden sm:inline">Quick action</span></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-[230px]">
              <DropdownMenuItem disabled={!next} onSelect={() => next && go('calls', next.id)}><PhoneCall /> Call back the next patient</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => go('insurance')}><ShieldCheck /> Check a patient's insurance</DropdownMenuItem>
              {officePerms(office).has('manage_lab') && <DropdownMenuItem onSelect={() => go('lab')}><FlaskConical /> Open lab cases</DropdownMenuItem>}
              <DropdownMenuItem onSelect={() => go('outreach')}><Megaphone /> Upload a recall list</DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={openPalette}><CommandIcon /> Search everything</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <div className="md:hidden"><UserMenu compact /></div>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2 px-4 pb-3 md:px-6">
        <h1 className="mr-2 text-[15px] font-bold tracking-tight">{VIEWS[view]}</h1>
        {offices.length > 1 ? (
          <Select value={office.id} onValueChange={setOffice}>
            <SelectTrigger size="sm" className="h-8 min-w-[170px] bg-surface" aria-label="Location"><MapPin className="size-3.5 text-faint" /><SelectValue /></SelectTrigger>
            <SelectContent>{offices.map((o) => <SelectItem key={o.id} value={o.id}>{o.name}</SelectItem>)}</SelectContent>
          </Select>
        ) : <span className="inline-flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-[13px] text-muted-foreground"><MapPin className="size-3.5 text-faint" />{office.name}</span>}
        <Select value={range} onValueChange={(v) => setRange(v as RangeKey)}>
          <SelectTrigger size="sm" className="h-8 min-w-[140px] bg-surface" aria-label="Date range"><CalendarDays className="size-3.5 text-faint" /><SelectValue /></SelectTrigger>
          <SelectContent>{(Object.keys(RANGE_LABEL) as RangeKey[]).map((k) => <SelectItem key={k} value={k}>{RANGE_LABEL[k]}</SelectItem>)}</SelectContent>
        </Select>
      </div>
    </header>
  );
}

/** Notifications from real calls: urgent ones still open, then new call-backs from the last day. */
function Bell_({ go }: { go: (v: View, id?: string | null) => void }) {
  const { calls, office } = useApp();
  const items = React.useMemo(() => {
    const day = Date.now() - 864e5;
    // Settings > Notifications: only the events this person's role has "In app" ticked for.
    return calls.filter((c) => isOpen(c) && wantsInApp(office, c) && (isUrgent(c) || new Date(c.started_at).getTime() >= day))
      .sort((a, b) => Number(isUrgent(b)) - Number(isUrgent(a)) || b.started_at.localeCompare(a.started_at)).slice(0, 8);
  }, [calls, office]);
  const older = calls.filter(isOpen).length - items.length;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className="relative" aria-label={`Notifications, ${items.length} waiting`}>
          <Bell className="size-4" />
          {items.length > 0 && <span className="absolute right-1 top-1 grid min-w-4 place-items-center rounded-full bg-red px-1 text-[10px] font-bold leading-4 text-white">{items.length}</span>}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-[340px]">
        <DropdownMenuLabel>Waiting on your team</DropdownMenuLabel>
        {!items.length && <div className="px-2 py-3 text-[13px] text-muted-foreground">Nothing new today. Urgent calls and new call-backs show here.</div>}
        {items.map((c) => (
          <DropdownMenuItem key={c.id} onSelect={() => go('calls', c.id)} className="items-start">
            <i className={cn('mt-1.5 size-2 flex-none rounded-full', isUrgent(c) ? 'bg-red' : 'bg-amber')} />
            <span className="min-w-0 flex-1"><span className="block truncate font-medium">{isUrgent(c) ? 'Urgent: ' : ''}{callerName(c)}</span><span className="block truncate text-xs text-muted-foreground">{reasonText(c)}</span></span>
            <span className="flex-none text-xs text-faint">{new Date(c.started_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</span>
          </DropdownMenuItem>
        ))}
        {older > 0 && <><DropdownMenuSeparator /><DropdownMenuItem onSelect={() => go('calls')}>{older} older follow-up{older === 1 ? '' : 's'} in the hub</DropdownMenuItem></>}
        {items.length > 0 && <>{!older && <DropdownMenuSeparator />}<DropdownMenuItem onSelect={() => go('calls')}>Open Calls</DropdownMenuItem></>}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function NavItem({ active, onClick, icon, label, count, demo }: { active: boolean; onClick: () => void; icon: React.ReactNode; label: string; count?: number; demo?: boolean }) {
  return (
    <button onClick={onClick} aria-current={active ? 'page' : undefined} className={cn('flex h-9 items-center gap-2.5 rounded-lg px-2.5 text-left text-[13.5px] font-medium transition-colors',
      active ? 'bg-sidebar-primary text-white shadow-sm' : 'text-sidebar-foreground hover:bg-sidebar-accent hover:text-white')}>
      {icon}<span className="flex-1">{label}</span>
      {demo && <span className="rounded border border-dashed border-white/30 px-1 text-[10px] font-semibold uppercase tracking-wide text-white/55">Demo</span>}
      {!!count && <span className={cn('rounded-md px-1.5 text-[11px] font-bold tabular', active ? 'bg-white/20 text-white' : 'bg-[#fbbf24]/20 text-[#fcd34d]')}>{count}</span>}
    </button>
  );
}

function UserMenu({ compact }: { compact?: boolean }) {
  const { me, dark, setDark } = useApp();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className={cn('flex w-full items-center gap-2 rounded-lg text-left', compact ? 'p-1' : 'px-2 py-1.5 hover:bg-sidebar-accent')}>
        <Initials name={me.email} size="sm" className={compact ? undefined : 'bg-white/10 text-white shadow-none'} />
        {!compact && <span className="min-w-0 flex-1 truncate text-[12.5px] text-white/70">{me.email}</span>}
      </DropdownMenuTrigger>
      <DropdownMenuContent align={compact ? 'end' : 'start'} className="w-[220px]">
        <DropdownMenuLabel className="truncate font-normal text-muted-foreground">{me.email}</DropdownMenuLabel>
        <DropdownMenuItem onSelect={() => setDark(!dark)}>{dark ? <Sun /> : <Moon />} {dark ? 'Light mode' : 'Dark mode'}</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => location.assign('/app/classic')}><Undo2 /> Classic view</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={signOut}><LogOut /> Sign out</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function Palette({ open, setOpen, go, isOwner, insights, lab }: { open: boolean; setOpen: (o: boolean) => void; go: (v: View, id?: string | null) => void; isOwner: boolean; insights: boolean; lab: boolean }) {
  const { calls, setDark, dark } = useApp();
  const run = (fn: () => void) => { setOpen(false); fn(); };
  const todo = calls.filter(isOpen).slice(0, 6);
  return (
    <CommandDialog open={open} onOpenChange={setOpen} title="Search" description="Jump to a page or a call">
      <CommandInput placeholder="Search calls, pages…" />
      <CommandList>
        <CommandEmpty>Nothing found.</CommandEmpty>
        <CommandGroup heading="Go to">
          {(['today', 'calls', 'agent', 'appointments', 'lab', 'patients', 'reports', 'outreach', 'insurance', 'workflows', 'integrations', 'settings'] as View[]).filter((v) => (insights || v !== 'reports') && (lab || v !== 'lab')).map((v) => <CommandItem key={v} onSelect={() => run(() => go(v))}>{VIEWS[v]}</CommandItem>)}
        </CommandGroup>
        {todo.length > 0 && (
          <CommandGroup heading="Waiting on you">
            {todo.map((c) => <CommandItem key={c.id} value={`${callerName(c)} ${reasonText(c)} ${c.id}`} onSelect={() => run(() => go('calls', c.id))}>
              {isUrgent(c) && <i className="size-1.5 rounded-full bg-red" />}{callerName(c)}<span className="ml-auto truncate text-xs text-muted-foreground">{reasonText(c)}</span>
            </CommandItem>)}
          </CommandGroup>
        )}
        <CommandGroup heading="Calls">
          {calls.slice(0, 60).map((c) => <CommandItem key={c.id} value={`call ${callerName(c)} ${reasonText(c)} ${c.from_number || ''} ${c.id}`} onSelect={() => run(() => go('calls', c.id))}>
            {callerName(c)}<span className="ml-auto truncate text-xs text-muted-foreground">{reasonText(c)}</span>
          </CommandItem>)}
        </CommandGroup>
        <CommandGroup heading="Actions">
          <CommandItem onSelect={() => run(() => setDark(!dark))}>{dark ? 'Light mode' : 'Dark mode'}</CommandItem>
          <CommandItem onSelect={() => run(() => location.assign('/app/classic'))}>Open classic view{isOwner ? ' (usage, uploads)' : ''}</CommandItem>
          <CommandItem onSelect={() => run(signOut)}>Sign out</CommandItem>
        </CommandGroup>
      </CommandList>
    </CommandDialog>
  );
}

