import * as React from 'react';
import { ListChecks, AlarmClock, CalendarCheck, Check, ChevronDown, Flame, Hand, PhoneCall, Plus, UserX, X } from 'lucide-react';
import { api, type CallRow, type FollowUp } from '@/lib/api';
import { useApp, RANGE_LABEL, type View } from '@/lib/store';
import { useToast } from '@/components/toast';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Empty, Initials, Pill } from '@/components/bits';
import { Card, DemoTag, HeadIcon, IconChip, pct } from '@/components/dash';
import { callerName, fmtWhen, isOpen, isUrgent, KIND_LABEL, kindOf, STATUS } from '@/lib/format';
import { inRange, outcomeOf, rangeWindow } from '@/lib/calls';
import { cn } from '@/lib/utils';

/*
 * Tasks & follow-ups: every call that still needs a person, as a to-do list. Real data: a task is an open call
 * (follow-up status "open"). Due times follow a simple rule: urgent calls are due within the hour, others by
 * 5 PM the same working day (next working day if the call came after 3 PM). Hand-made tasks are not built yet.
 */
type Task = { c: CallRow; title: string; kind: string; due: Date; overdue: boolean; today: boolean; urgent: boolean; priority: 'High' | 'Medium' | 'Low' };
type Filter = 'open' | 'mine' | 'unassigned' | 'overdue' | 'today' | 'later' | 'urgent' | 'done';
const FILTERS: Record<Filter, string> = { open: 'All open', mine: 'Assigned to me', unassigned: 'Unassigned', overdue: 'Overdue', today: 'Due today', later: 'Coming up', urgent: 'Urgent', done: 'Done' };

function dueOf(c: CallRow): Date {
  const t = new Date(c.started_at);
  if (isUrgent(c)) return new Date(t.getTime() + 3600e3);
  const d = new Date(t);
  if (d.getHours() >= 15) d.setDate(d.getDate() + 1);
  while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1);
  d.setHours(17, 0, 0, 0);
  return d;
}
function titleOf(c: CallRow, name: string): [string, string] {
  const o = outcomeOf(c);
  if (isUrgent(c)) return [`Call ${name} back about ${c.reason ? c.reason.toLowerCase() : 'an urgent problem'}`, 'Urgent call back'];
  if (c.last_text_at && (!c.last_text_out_at || c.last_text_at > c.last_text_out_at)) return [`Reply to ${name}'s text`, 'Text reply'];
  if (o === 'request') return [`Confirm a time for ${name}: ${KIND_LABEL[kindOf(c)].toLowerCase()}`, 'Visit request'];
  if (o === 'message') return [`Return ${name}'s message`, 'Message'];
  if (o === 'hung_up') return [`Call ${name} back after a dropped call`, 'Dropped call'];
  if (c.direction === 'outbound') return [`Follow up with ${name} from outreach`, 'Outreach follow-up'];
  return [`Call ${name} back${c.reason ? `: ${c.reason.toLowerCase()}` : ''}`, 'Call back'];
}
const dueText = (t: Task) => {
  const d = t.due; const today = new Date().toDateString() === d.toDateString();
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (t.overdue) return `Overdue since ${today ? time : d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}`;
  if (today) return `Due today, ${time}`;
  return `Due ${d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}`;
};

export function TasksPage({ go }: { go: (v: View, id?: string | null) => void }) {
  const { calls, callsLoaded, me, range, patchCall } = useApp();
  const toast = useToast();
  const [filter, setFilter] = React.useState<Filter>('open');
  const now = Date.now();
  const tasks: Task[] = React.useMemo(() => calls.filter(isOpen).map((c) => {
    const due = dueOf(c); const [title, kind] = titleOf(c, callerName(c));
    const overdue = due.getTime() < now; const today = due.toDateString() === new Date().toDateString();
    const urgent = isUrgent(c);
    return { c, title, kind, due, overdue, today, urgent, priority: urgent ? 'High' : overdue ? 'Medium' : 'Low' } as Task;
  }).sort((a, b) => Number(b.urgent) - Number(a.urgent) || a.due.getTime() - b.due.getTime()), [calls]);

  const w = rangeWindow(range);
  const done = calls.filter((c) => inRange(c, w) && ['booked', 'called_back', 'closed'].includes(c.follow_up_status || '') && (c.follow_up_at || c.callback_count || c.assigned_to));
  const total = tasks.length + done.length;
  const mine = tasks.filter((t) => t.c.assigned_to === me.email);
  const pick: Record<Exclude<Filter, 'done'>, (t: Task) => boolean> = {
    open: () => true, mine: (t) => t.c.assigned_to === me.email, unassigned: (t) => !t.c.assigned_to, overdue: (t) => t.overdue,
    today: (t) => t.today && !t.overdue, later: (t) => !t.today && !t.overdue, urgent: (t) => t.urgent
  };
  const count = (f: Filter) => (f === 'done' ? done.length : tasks.filter(pick[f]).length);
  const list = filter === 'done' ? [] : tasks.filter(pick[filter]);
  const groups: [string, string, Task[]][] = [
    ['Do first', 'Urgent, or already past due', list.filter((t) => t.urgent || t.overdue)],
    ['Due today', 'Finish before the office closes', list.filter((t) => !t.urgent && !t.overdue && t.today)],
    ['Coming up', 'Not due yet', list.filter((t) => !t.urgent && !t.overdue && !t.today)]
  ];

  const finish = async (c: CallRow, s: FollowUp) => {
    patchCall(c.id, { follow_up_status: s });
    try { await api.followUp(c.id, s); toast(`Done: marked ${STATUS[s].label.toLowerCase()}`, { undo: () => { patchCall(c.id, { follow_up_status: 'open' }); api.followUp(c.id, 'open').catch(() => {}); } }); }
    catch { patchCall(c.id, { follow_up_status: 'open' }); toast('Could not save. Try again.', { error: true }); }
  };
  const take = async (c: CallRow) => {
    try { const r = await api.assign(c.id, 'me'); patchCall(c.id, { assigned_to: r.assigned_to }); toast('This one is yours'); }
    catch { toast('Could not save. Try again.', { error: true }); }
  };

  return (
    <div className="mx-auto max-w-[1400px] px-4 py-5 md:px-6">
      <div className="flex flex-wrap items-start gap-3">
        <HeadIcon><ListChecks /></HeadIcon>
        <div className="min-w-0 flex-1">
          <h1 className="text-[22px] font-bold tracking-tight">Tasks & follow-ups</h1>
          <p className="mt-0.5 text-muted-foreground">What still needs a person. Every task is a call or text that is waiting on the team.</p>
        </div>
        <Button variant="outline" size="sm" disabled title="Hand-made tasks are coming later"><Plus /> New task <DemoTag>Coming later</DemoTag></Button>
      </div>

      <div className="mt-4 grid gap-3 md:grid-cols-[260px_minmax(0,1fr)]">
        <Card className="flex items-center gap-4">
          <Ring value={pct(done.length, total)} />
          <div>
            <div className="text-[13px] text-muted-foreground">{done.length} of {total} done</div>
            <div className="mt-0.5 text-[13px]">{tasks.length} still open, <b>{mine.length}</b> assigned to you.</div>
            <div className="mt-1 text-xs text-faint">Done counts {RANGE_LABEL[range].toLowerCase()}.</div>
          </div>
        </Card>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Mini tone="rose" icon={<Flame />} label="Urgent" n={count('urgent')} sub="Call back first" on={() => setFilter('urgent')} />
          <Mini tone="amber" icon={<AlarmClock />} label="Overdue" n={count('overdue')} sub="Past due" on={() => setFilter('overdue')} />
          <Mini tone="blue" icon={<CalendarCheck />} label="Due today" n={count('today')} sub="Before closing" on={() => setFilter('today')} />
          <Mini tone="grey" icon={<UserX />} label="Unassigned" n={count('unassigned')} sub="No owner yet" on={() => setFilter('unassigned')} />
        </div>
      </div>

      <div className="mt-4 flex gap-1 overflow-x-auto rounded-xl bg-surface p-1 shadow-card">
        {(Object.keys(FILTERS) as Filter[]).map((f) => (
          <button key={f} onClick={() => setFilter(f)} className={cn('flex h-8 flex-none items-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-[13px] font-medium',
            filter === f ? 'bg-brand text-white' : 'text-muted-foreground hover:bg-accent hover:text-foreground')}>
            {FILTERS[f]}<span className={cn('rounded-full px-1.5 text-[11px] tabular', filter === f ? 'bg-white/20' : 'bg-sel')}>{count(f)}</span>
          </button>
        ))}
      </div>

      {!callsLoaded && <div className="mt-4 space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-20 w-full rounded-xl" />)}</div>}
      {callsLoaded && filter !== 'done' && !list.length && <Card className="mt-4"><Empty icon={<Check className="size-5" />} title="Nothing here">{filter === 'open' ? 'Every call has been followed up. Nice.' : 'No tasks match this filter.'}</Empty></Card>}

      {filter !== 'done' && groups.filter(([, , l]) => l.length).map(([name, sub, l]) => (
        <section key={name} className="mt-5">
          <div className="mb-2 flex items-baseline gap-2"><h2 className="text-[15px] font-bold">{name}</h2><span className="text-xs text-faint">{l.length} · {sub}</span></div>
          <div className="space-y-2">
            {l.map((t) => (
              <div key={t.c.id} className="flex flex-wrap items-center gap-3 rounded-xl bg-surface p-3.5 shadow-card">
                <Initials name={callerName(t.c)} urgent={t.urgent} />
                <button onClick={() => go('calls', t.c.id)} className="min-w-0 flex-1 text-left">
                  <div className="font-semibold hover:underline">{t.title}</div>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs">
                    {t.urgent && <Pill tone="red">Urgent</Pill>}
                    <Pill tone={t.overdue ? 'red' : t.today ? 'amber' : 'grey'} outline={!t.overdue && !t.today}>{dueText(t)}</Pill>
                    <Pill tone={t.priority === 'High' ? 'red' : t.priority === 'Medium' ? 'amber' : 'grey'} outline>{t.priority} priority</Pill>
                    <Pill outline>{t.kind}</Pill>
                    <span className="text-muted-foreground">From {fmtWhen(t.c.started_at)}{t.c.callback_count ? ` · ${t.c.callback_count} ${t.c.callback_count === 1 ? 'try' : 'tries'}` : ''}</span>
                  </div>
                </button>
                <div className="flex items-center gap-1.5">
                  {t.c.assigned_to ? <span className="text-[13px] text-muted-foreground">{t.c.assigned_to === me.email ? 'Yours' : t.c.assigned_to.split('@')[0]}</span>
                    : <Button size="sm" variant="ghost" onClick={() => take(t.c)}><Hand /> Take it</Button>}
                  <Button size="sm" variant="outline" onClick={() => go('calls', t.c.id)}><PhoneCall /> Open</Button>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild><Button size="sm"><Check /> Done <ChevronDown className="opacity-70" /></Button></DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem onSelect={() => finish(t.c, 'booked')}><CalendarCheck className="text-green" /> Booked a visit</DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => finish(t.c, 'called_back')}><PhoneCall className="text-blue" /> Called them back</DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => finish(t.c, 'closed')}><X /> No action needed</DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              </div>
            ))}
          </div>
        </section>
      ))}

      {filter === 'done' && (
        <div className="mt-4 space-y-2">
          {!done.length && <Card><Empty title="Nothing finished yet">Tasks you finish {RANGE_LABEL[range].toLowerCase()} show here.</Empty></Card>}
          {done.map((c) => (
            <button key={c.id} onClick={() => go('calls', c.id)} className="flex w-full items-center gap-3 rounded-xl bg-surface p-3 text-left shadow-card hover:bg-accent/50">
              <Initials name={callerName(c)} />
              <div className="min-w-0 flex-1"><div className="font-medium">{titleOf(c, callerName(c))[0]}</div><div className="text-xs text-muted-foreground">From {fmtWhen(c.started_at)}</div></div>
              <Pill tone={STATUS[(c.follow_up_status || 'none') as FollowUp].tone} dot>{STATUS[(c.follow_up_status || 'none') as FollowUp].label}</Pill>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function Mini({ tone, icon, label, n, sub, on }: { tone: 'rose' | 'amber' | 'blue' | 'grey'; icon: React.ReactNode; label: string; n: number; sub: string; on: () => void }) {
  return (
    <button onClick={on} className="flex items-start gap-3 rounded-xl bg-surface p-3.5 text-left shadow-card hover:ring-1 hover:ring-brand/30">
      <IconChip tone={tone}>{icon}</IconChip>
      <div><div className="text-[12.5px] text-muted-foreground">{label}</div><div className="text-[22px] font-bold leading-tight tabular">{n}</div><div className="text-xs text-faint">{sub}</div></div>
    </button>
  );
}

function Ring({ value }: { value: number }) {
  const r = 26; const c = 2 * Math.PI * r;
  return (
    <svg viewBox="0 0 64 64" className="size-16 flex-none -rotate-90" aria-label={`${value}% done`}>
      <circle cx="32" cy="32" r={r} fill="none" stroke="var(--sel)" strokeWidth="7" />
      <circle cx="32" cy="32" r={r} fill="none" stroke="var(--brand)" strokeWidth="7" strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c * (1 - value / 100)} />
      <text x="32" y="36" textAnchor="middle" className="rotate-90 fill-foreground text-[14px] font-bold" style={{ transformOrigin: '32px 32px' }}>{value}%</text>
    </svg>
  );
}
