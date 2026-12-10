import * as React from 'react';
import { ChevronsUpDown, Command as CommandIcon, Home, LogOut, Megaphone, Moon, Phone, Settings as SettingsIcon, ShieldCheck, Sun, Undo2 } from 'lucide-react';
import { api, type Me } from '@/lib/api';
import { DEV, onSignInProblem, signOut, startIdleLogoff } from '@/lib/auth';
import { AppProvider, useApp, useRoute, VIEWS, type View } from '@/lib/store';
import { ToastProvider } from '@/components/toast';
import { TooltipProvider } from '@/components/ui/tooltip';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { Initials, Kbd } from '@/components/bits';
import { callerName, isOpen, isUrgent, reasonText } from '@/lib/format';
import { cn } from '@/lib/utils';
import { TodayPage } from '@/pages/Today';
import { CallsPage } from '@/pages/Calls';
import { OutreachPage } from '@/pages/Outreach';
import { InsurancePage } from '@/pages/Insurance';
import { SettingsPage } from '@/pages/Settings';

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

function Logo({ small }: { small?: boolean }) {
  return (
    <div className="flex items-center gap-2">
      <span className={cn('grid place-items-center rounded-lg bg-brand text-white', small ? 'size-6' : 'size-7')}>
        <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"><path d="M4 12c2-5 4-5 6 0s4 5 6 0 3-4 4-2" /></svg>
      </span>
      <span className="text-[15px] font-bold tracking-tight">Svaraa</span>
    </div>
  );
}

const NAV: { view: View; icon: React.ElementType }[] = [
  { view: 'today', icon: Home }, { view: 'calls', icon: Phone }, { view: 'outreach', icon: Megaphone }, { view: 'insurance', icon: ShieldCheck }
];

function Shell() {
  const { me, office, offices, calls, aiName, dark, setDark } = useApp();
  const [view, id, go] = useRoute();
  const [palette, setPalette] = React.useState(false);
  const openCount = calls.filter(isOpen).length;
  const counts: Partial<Record<View, number>> = { calls: openCount };
  const isOwner = office.role === 'owner' || me.is_admin;

  React.useEffect(() => {
    const on = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setPalette((p) => !p); } };
    addEventListener('keydown', on); return () => removeEventListener('keydown', on);
  }, []);
  React.useEffect(() => { document.title = `${VIEWS[view]} · Svaraa`; }, [view]);

  const lastCall = calls[0]?.started_at;
  const page = view === 'calls' ? <CallsPage id={id} go={go} />
    : view === 'outreach' ? <OutreachPage />
    : view === 'insurance' ? <InsurancePage />
    : view === 'settings' ? <SettingsPage sub={id} />
    : <TodayPage go={go} />;

  return (
    <div className="flex h-full">
      {/* Sidebar (desktop) */}
      <aside className="hidden w-[244px] flex-none flex-col gap-1 px-3 py-4 md:flex">
        <div className="mb-3 flex items-center justify-between px-2"><Logo /><span className="rounded-md bg-sel px-1.5 text-[11px] font-semibold text-muted-foreground">Dental</span></div>
        <OfficeSwitcher />
        <nav className="mt-3 flex flex-col gap-0.5">
          {NAV.map(({ view: v, icon: Icon }) => (
            <NavItem key={v} active={view === v} onClick={() => go(v)} icon={<Icon className="size-4" />} label={VIEWS[v]} count={counts[v]} />
          ))}
          <div className="mt-4 px-2.5 pb-1 text-[11px] font-semibold text-faint">Manage</div>
          <NavItem active={view === 'settings'} onClick={() => go('settings')} icon={<SettingsIcon className="size-4" />} label="Settings" />
          <NavItem active={false} onClick={() => location.assign('/app/classic')} icon={<Undo2 className="size-4" />} label="Classic view" />
        </nav>
        <div className="mt-auto rounded-xl bg-surface/60 p-3 shadow-surface">
          <div className="flex items-center gap-2 text-[13px] font-semibold"><i className="pulse-dot size-2 rounded-full bg-green" />{aiName} answers your phones</div>
          <div className="mt-1 text-xs text-muted-foreground">{lastCall ? `Last call ${new Date(lastCall).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}` : 'No calls in the last 30 days'}</div>
        </div>
        <UserMenu />
      </aside>

      {/* Work surface */}
      <main className="flex min-w-0 flex-1 flex-col overflow-hidden bg-surface md:my-2 md:mr-2 md:rounded-[14px] md:shadow-surface">
        <header className="flex h-[52px] flex-none items-center gap-2 border-b px-4">
          <div className="md:hidden"><Logo small /></div>
          <div className="hidden items-center gap-1.5 text-[13px] md:flex">
            <span className="text-muted-foreground">{office.name}</span><span className="text-faint">/</span><span className="font-semibold">{VIEWS[view]}</span>
          </div>
          <div className="ml-auto flex items-center gap-1">
            {DEV && <span className="mr-1 rounded-md bg-amber-soft px-1.5 py-0.5 text-[11px] font-semibold text-amber">Local preview</span>}
            <Button variant="ghost" size="sm" className="hidden gap-1.5 text-muted-foreground sm:flex" onClick={() => setPalette(true)}>
              <CommandIcon className="size-3.5" /> Search <Kbd>⌘K</Kbd>
            </Button>
            <Button variant="ghost" size="icon" aria-label={dark ? 'Light mode' : 'Dark mode'} onClick={() => setDark(!dark)}>{dark ? <Sun className="size-4" /> : <Moon className="size-4" />}</Button>
            <div className="md:hidden"><UserMenu compact /></div>
          </div>
        </header>
        {offices.length > 1 && <div className="border-b px-3 py-2 md:hidden"><OfficeSwitcher /></div>}
        <div className="min-h-0 flex-1 overflow-y-auto pb-16 md:pb-0">{page}</div>
      </main>

      {/* Bottom nav (phone) */}
      <nav className="fixed inset-x-0 bottom-0 z-40 flex h-14 border-t bg-surface md:hidden">
        {[...NAV, { view: 'settings' as View, icon: SettingsIcon }].map(({ view: v, icon: Icon }) => (
          <button key={v} onClick={() => go(v)} className={cn('relative flex flex-1 flex-col items-center justify-center gap-0.5 text-[11px] font-medium', view === v ? 'text-foreground' : 'text-faint')}>
            <Icon className="size-[18px]" />{VIEWS[v]}
            {!!counts[v] && <span className="absolute right-[22%] top-1.5 rounded-full bg-amber px-1 text-[10px] font-bold leading-4 text-white">{counts[v]}</span>}
          </button>
        ))}
      </nav>

      <Palette open={palette} setOpen={setPalette} go={go} isOwner={isOwner} />
    </div>
  );
}

function NavItem({ active, onClick, icon, label, count }: { active: boolean; onClick: () => void; icon: React.ReactNode; label: string; count?: number }) {
  return (
    <button onClick={onClick} className={cn('flex h-8 items-center gap-2.5 rounded-lg px-2.5 text-left text-[13.5px] font-medium transition-colors',
      active ? 'bg-surface text-foreground shadow-surface' : 'text-muted-foreground hover:bg-sidebar-accent hover:text-foreground')}>
      {icon}<span className="flex-1">{label}</span>
      {!!count && <span className="rounded-md bg-amber-soft px-1.5 text-[11px] font-bold text-amber tabular">{count}</span>}
    </button>
  );
}

function OfficeSwitcher() {
  const { office, offices, setOffice } = useApp();
  const card = (
    <div className="flex w-full items-center gap-2.5 rounded-xl bg-surface/70 px-2.5 py-2 text-left shadow-surface">
      <span className="grid size-8 flex-none place-items-center rounded-lg bg-brand-soft text-xs font-bold text-brand-ink">{office.name.slice(0, 1)}</span>
      <span className="min-w-0 flex-1"><span className="block truncate text-[13px] font-semibold">{office.name}</span>
        <span className="block text-[11.5px] text-muted-foreground">{office.booking_mode === 'live' ? 'Books into your schedule' : 'Takes visit requests'}</span></span>
      {offices.length > 1 && <ChevronsUpDown className="size-4 text-faint" />}
    </div>
  );
  if (offices.length < 2) return card;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className="w-full rounded-xl">{card}</DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-[220px]">
        <DropdownMenuLabel>Your offices</DropdownMenuLabel>
        {offices.map((o) => <DropdownMenuItem key={o.id} onSelect={() => setOffice(o.id)}>{o.name}</DropdownMenuItem>)}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function UserMenu({ compact }: { compact?: boolean }) {
  const { me } = useApp();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className={cn('flex items-center gap-2 rounded-lg text-left', compact ? 'p-1' : 'mt-2 px-2 py-1.5 hover:bg-sidebar-accent')}>
        <Initials name={me.email} size="sm" />
        {!compact && <span className="min-w-0 flex-1 truncate text-[12.5px] text-muted-foreground">{me.email}</span>}
      </DropdownMenuTrigger>
      <DropdownMenuContent align={compact ? 'end' : 'start'} className="w-[220px]">
        <DropdownMenuLabel className="truncate font-normal text-muted-foreground">{me.email}</DropdownMenuLabel>
        <DropdownMenuItem onSelect={() => location.assign('/app/classic')}><Undo2 /> Classic view</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={signOut}><LogOut /> Sign out</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function Palette({ open, setOpen, go, isOwner }: { open: boolean; setOpen: (o: boolean) => void; go: (v: View, id?: string | null) => void; isOwner: boolean }) {
  const { calls, setDark, dark } = useApp();
  const run = (fn: () => void) => { setOpen(false); fn(); };
  const todo = calls.filter(isOpen).slice(0, 6);
  return (
    <CommandDialog open={open} onOpenChange={setOpen} title="Search" description="Jump to a page or a call">
      <CommandInput placeholder="Search calls, pages…" />
      <CommandList>
        <CommandEmpty>Nothing found.</CommandEmpty>
        <CommandGroup heading="Go to">
          {(['today', 'calls', 'outreach', 'insurance', 'settings'] as View[]).map((v) => <CommandItem key={v} onSelect={() => run(() => go(v))}>{VIEWS[v]}</CommandItem>)}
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

