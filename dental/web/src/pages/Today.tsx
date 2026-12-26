import * as React from 'react';
import { AlertTriangle, CalendarDays, CalendarX, Clock, FlaskConical, MessageSquare, Phone, PhoneForwarded, PhoneMissed } from 'lucide-react';
import { api, type CallRow, type Schedule } from '@/lib/api';
import { useApp, type View } from '@/lib/store';
import { DEV } from '@/lib/auth';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Empty, Status } from '@/components/bits';
import { Bars, Card, hourLabel, LinkBtn, Page, PageHead } from '@/components/dash';
import { CallbackDialog } from '@/components/callback';
import { callerName, fmtTime, isToday, local, isUrgent, KIND_LABEL, reasonText } from '@/lib/format';
import { OUTCOME, outcomeOf } from '@/lib/calls';
import { workOrder } from '@/lib/tasks';
import { labApi } from '@/lib/lab-api';
import { officePerms } from '@/lib/team-api';
import { cn } from '@/lib/utils';
import { textWaiting } from './Calls';

type Go = (v: View, id?: string | null) => void;
const DAY = 864e5;
const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`;

export function TodayPage({ go }: { go: Go }) {
  const { office, calls, callsLoaded, callsFailed, me } = useApp();
  const perms = officePerms(office); const can = (p: Parameters<typeof perms.has>[0]) => me.is_admin || perms.has(p);
  const inbox = can('view_calls') || can('view_billing');
  const open = React.useMemo(() => workOrder(calls), [calls]);
  const shown = open.slice(0, open.length <= 8 ? 8 : 6);
  const [calling, setCalling] = React.useState<CallRow | null>(null);
  return (
    <Page>
      <PageHead title={local().toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })} />
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1.5fr)_minmax(320px,1fr)]">
        <div className="contents lg:grid lg:min-w-0 lg:gap-4">
          {inbox && <Card className="order-1 pb-2" title="Waiting on you" count={open.length} action={open.length > shown.length && <LinkBtn onClick={() => go('calls')}>See all</LinkBtn>}>
            {!callsLoaded ? <div className="space-y-3 py-3">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-10 w-full" />)}</div>
              : callsFailed ? <Empty title="Could not load calls">Check your connection. This page tries again every minute.</Empty>
              : !open.length ? <Empty title="All caught up">Calls and texts that need a person show up here.</Empty>
              : <ul className="divide-y">{shown.map((c) => <Waiting key={c.id} c={c} open={() => go('calls', c.id)} act={can('manage_appointments') ? () => (textWaiting(c) || !c.from_number ? go('calls', c.id) : setCalling(c)) : undefined} />)}</ul>}
          </Card>}
          {can('view_insights') && !callsFailed && <div className="order-4"><Week calls={calls} go={can('view_insights') ? go : undefined} /></div>}
        </div>
        <div className="contents lg:grid lg:min-w-0 lg:gap-4">
          {can('view_insights') && !callsFailed && <div className="order-3"><TodayCard calls={calls} loaded={callsLoaded} go={go} /></div>}
          <NextSteps open={open} go={go} lab={can('manage_lab')} setup={can('change_ai')} />
          {(can('view_calls') || can('manage_appointments')) && office.booking_mode === 'live' && <NextVisits key={office.id} go={go} />}
        </div>
      </div>
      {calling && <CallbackDialog call={calling} close={() => setCalling(null)} />}
    </Page>
  );
}

function waited(c: CallRow) {
  const m = Math.max(0, Math.floor((Date.now() - Date.parse((textWaiting(c) && c.last_text_at) || c.started_at)) / 60000));
  return m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)} hr` : plural(Math.floor(m / 1440), 'day');
}

function Waiting({ c, open, act }: { c: CallRow; open: () => void; act?: () => void }) {
  const urgent = isUrgent(c); const o = outcomeOf(c); const reply = textWaiting(c);
  const Icon = urgent ? AlertTriangle : reply || c.direction === 'sms' ? MessageSquare : o === 'request' ? CalendarDays : o === 'hung_up' ? PhoneMissed : o === 'transferred' ? PhoneForwarded : Phone;
  return (
    <li className="grid grid-cols-[16px_minmax(0,1fr)_auto] items-center gap-x-3 py-3 sm:grid-cols-[16px_minmax(0,1fr)_auto_auto] sm:gap-x-[18px]">
      <Icon className={cn('mt-0.5 size-4 self-start', urgent ? 'text-red' : 'text-muted-foreground')} />
      <button onClick={open} className="group min-w-0 text-left"><span className="font-medium group-hover:text-brand-ink">{callerName(c)}</span>{urgent && <span className="ml-1.5 font-medium text-red">Urgent</span>}<span className="line-clamp-2 text-muted-foreground">{reasonText(c)}</span></button>
      <span className={cn('text-[13px] tabular max-sm:hidden', urgent ? 'text-red' : 'text-muted-foreground')} title={`Since ${local(c.started_at).toLocaleString()}`}>{waited(c)}</span>
      {act && <Button variant={urgent ? 'default' : 'outline'} onClick={act}>{reply ? 'Reply' : c.from_number ? 'Call back' : 'Open'}</Button>}
    </li>
  );
}

/** The one loud thing on the page: a block for every call today, stacked by hour. Solid blocks ended with a visit booked. */
function TodayCard({ calls, loaded, go }: { calls: CallRow[]; loaded: boolean; go: Go }) {
  const today = calls.filter((c) => c.direction !== 'sms' && isToday(c.started_at));
  const booked = (c: CallRow) => outcomeOf(c) === 'booked'; const n = today.filter(booked).length;
  const at = (c: CallRow) => local(c.started_at).getHours(); const nowH = local().getHours();
  const first = Math.min(7, ...today.map(at)); const last = Math.max(18, nowH, ...today.map(at));
  const hours = Array.from({ length: last - first + 1 }, (_, i) => first + i);
  const tallest = Math.max(1, ...hours.map((h) => today.filter((c) => at(c) === h).length));
  const size = Math.min(18, Math.max(3, Math.floor(84 / tallest) - 3));
  if (loaded && !today.length) return <section className="rounded-2xl bg-slab px-[22px] py-5 text-white"><h2 className="text-[15px] font-medium">No calls yet today</h2></section>;
  const Key = ({ on }: { on?: boolean }) => <i className={cn('mr-2 inline-block size-[13px] rounded-[3px] border-[1.5px] border-white', on && 'bg-white')} />;
  return (
    <section className="rounded-2xl bg-slab px-[22px] pb-[18px] pt-5 text-white">
      <h2 className="text-[15px] font-medium">Calls today</h2>
      <div className="mt-3 text-[46px] font-bold leading-none tracking-[-.04em] tabular">{loaded ? today.length : ''}&#8203;</div>
      <div className="mt-2 flex gap-[3px]" role="group" aria-label="Calls by hour">
        {hours.map((h, i) => (
          <div key={h} className="min-w-0 flex-1 text-center text-[13px]">
            <div className={cn('flex h-[92px] flex-col-reverse items-center gap-[3px] border-b-2 pb-1', h > nowH ? 'border-white/30' : 'border-white/85')}>
              {today.filter((c) => at(c) === h).sort((a, b) => Number(booked(b)) - Number(booked(a))).map((c) => {
                const t = `${fmtTime(c.started_at)}, ${callerName(c)}, ${OUTCOME[outcomeOf(c)].label.toLowerCase()}`;
                return <button key={c.id} type="button" aria-label={t} title={t} onClick={() => go('calls', c.id)} style={{ height: size }} className={cn('w-full max-w-[26px] flex-none rounded-[4px] border-[1.5px] border-white hover:outline-2 hover:outline-white/50 focus-visible:outline-white', booked(c) && 'bg-white')} />;
              })}
            </div>
            <span className="mx-[-14px] mt-1 block h-5 whitespace-nowrap">{i % 3 === 0 ? hourLabel(h) : ''}</span>
          </div>
        ))}
      </div>
      <div className="mt-4 grid grid-cols-2 gap-3 text-[13px]">
        <div><b className="block text-[20px] font-bold tabular"><Key on />{n}</b>Booked a visit</div>
        <div><b className="block text-[20px] font-bold tabular"><Key />{today.length - n}</b>Other calls</div>
      </div>
    </section>
  );
}

function Week({ calls, go }: { calls: CallRow[]; go?: Go }) {
  const mid = local(); mid.setHours(0, 0, 0, 0);
  const days = Array.from({ length: 7 }, (_, i) => { const d = new Date(mid); d.setDate(d.getDate() - 6 + i); return d; });
  const data = days.map((d, i) => {
    const n = calls.filter((c) => c.direction !== 'sms' && local(c.started_at).toDateString() === d.toDateString()).length;
    return { v: n, on: i === 6, label: i === 6 ? 'Today' : d.toLocaleDateString([], { weekday: 'short' }), tip: d.toLocaleDateString([], { month: 'short', day: 'numeric' }) };
  });
  return <Card title="Last 7 days" action={go && <LinkBtn onClick={() => go('reports')}>Reports</LinkBtn>}>{data.some((d) => d.v) ? <Bars name="Calls per day, last 7 days" data={data} /> : <p className="text-muted-foreground">No calls in the last 7 days.</p>}</Card>;
}

/** At most three things worth doing next, each from the office's own calls, lab cases and setup. */
function NextSteps({ open, go, lab, setup }: { open: CallRow[]; go: Go; lab: boolean; setup: boolean }) {
  const { office, settings, aiName } = useApp();
  const [cases, setCases] = React.useState<{ unread: number; overdue: number } | null>(null);
  React.useEffect(() => { setCases(null); if (lab) labApi.summary(office.id).then(setCases).catch(() => {}); }, [office.id, lab]);
  const texts = open.filter(textWaiting); const stuck = open.filter((c) => c.booking_stuck);
  const old = open.filter((c) => !textWaiting(c) && Date.now() - Date.parse(c.started_at) > DAY);
  const oldest = [...old].sort((a, b) => a.started_at.localeCompare(b.started_at))[0];
  const onCall = settings?.dental?.on_call;
  const steps: { key: string; icon: React.ReactNode; title: string; sub: string; act: string; run: () => void }[] = [];
  if (stuck.length) steps.push({ key: 'stuck', icon: <CalendarX />, title: `Check ${plural(stuck.length, 'visit')} in your schedule`, sub: 'Your practice system has not confirmed what was booked on the call.', act: 'Open', run: () => go('calls', stuck[0].id) });
  if (texts.length) steps.push({ key: 'texts', icon: <MessageSquare />, title: `Reply to ${plural(texts.length, 'text')}`, sub: `${callerName(texts[0])}${texts.length > 1 ? ` and ${texts.length - 1} more` : ''}`, act: 'Reply', run: () => go('calls', texts[0].id) });
  if (oldest) steps.push({ key: 'old', icon: <Clock />, title: `${plural(old.length, 'call-back')} waiting over a day`, sub: `${callerName(oldest)} has waited the longest, ${waited(oldest)}.`, act: 'Open', run: () => go('calls', oldest.id) });
  if (cases?.overdue) steps.push({ key: 'late', icon: <FlaskConical />, title: `${plural(cases.overdue, 'lab case')} late`, sub: 'Ask the lab for a new date.', act: 'Open', run: () => go('lab') });
  if (cases?.unread) steps.push({ key: 'lab', icon: <FlaskConical />, title: `${plural(cases.unread, 'lab case')} with a new message`, sub: 'The lab wrote to you.', act: 'Read', run: () => go('lab') });
  if (setup && settings && !(onCall?.enabled && onCall.transfer_number)) steps.push({ key: 'oncall', icon: <Phone />, title: 'Add an on-call number', sub: `${aiName} has nobody to ring when an urgent caller needs a person.`, act: 'Add', run: () => go('agent', 'person') });
  if (!steps.length) return null;
  return (
    <Card className="order-2 pb-2" title="Next steps">
      <ul className="divide-y">{steps.slice(0, 3).map((s) => (
        <li key={s.key} className="grid grid-cols-[16px_minmax(0,1fr)_auto] items-center gap-3 py-3"><span className="mt-0.5 self-start text-muted-foreground [&_svg]:size-4">{s.icon}</span><div className="min-w-0"><p className="font-medium">{s.title}</p><p className="line-clamp-2 text-muted-foreground">{s.sub}</p></div><Button variant="outline" onClick={s.run}>{s.act}</Button></li>
      ))}</ul>
    </Card>
  );
}

/** Today's remaining visits, read once from the practice system. Nothing shows unless that is the office's own live schedule. */
function NextVisits({ go }: { go: Go }) {
  const { office } = useApp();
  const [s, setS] = React.useState<Schedule | null>(null);
  React.useEffect(() => { let on = true; api.schedule(office.id, local().toLocaleDateString('en-CA'), 1).then((r) => { if (on) setS(r); }).catch(() => {}); return () => { on = false; }; }, [office.id]);
  if (!s?.connected || (s.source !== 'live' && !DEV)) return null;
  const list = s.appointments.filter((a) => !a.cancelled && !['cancelled', 'completed', 'no_show'].includes(a.status || '') && Date.parse(a.end_time) > Date.now()).sort((a, b) => a.start_time.localeCompare(b.start_time)).slice(0, 5);
  const kind = (a: Schedule['appointments'][number]) => [a.kind && (KIND_LABEL[a.kind] || a.kind), a.provider_name].filter(Boolean).join(', ');
  return (
    <Card className="order-5 pb-2" title="Next visits" action={<LinkBtn onClick={() => go('appointments')}>Schedule</LinkBtn>}>
      {!list.length ? <Empty title="No more visits today" /> : <ul className="divide-y">{list.map((a) => (
        <li key={a.id} className="grid grid-cols-[72px_minmax(0,1fr)_auto] items-baseline gap-3 py-2.5"><span className="text-muted-foreground tabular">{new Date(a.start_time).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', timeZone: s.timezone })}</span>
          <span className="min-w-0"><span className="block truncate font-medium">{a.patient_name || 'Name not loaded'}</span>{kind(a) && <span className="block truncate text-muted-foreground">{kind(a)}</span>}</span>
          <Status tone={a.checked_in ? 'green' : a.confirmed ? 'grey' : 'amber'}>{a.checked_in ? 'In the office' : a.confirmed ? 'Confirmed' : 'Not confirmed'}</Status></li>))}</ul>}
    </Card>
  );
}
