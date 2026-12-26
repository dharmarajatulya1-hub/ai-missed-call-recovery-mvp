import * as React from 'react';
import { AlertTriangle, ArrowLeft, Check, ChevronDown, Download, ListFilter, Phone, PhoneMissed, Search } from 'lucide-react';
import { api, type BookingRequest, type CallDetail, type CallRow, type FollowUp, type TextMessage } from '@/lib/api';
import { useApp, type View } from '@/lib/store';
import { useToast } from '@/components/toast';
import { CallbackDialog, useCallActions } from '@/components/callback';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Skeleton } from '@/components/ui/skeleton';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Empty, KV, Status } from '@/components/bits';
import { SegTabs, TOPIC_LABEL } from '@/components/dash';
import { bookingState, callerName, fmtLen, local, fmtPhone, fmtTime, fmtWhen, historyText, isOpen, isUrgent, KIND_LABEL, kindOf, money, parseTranscript, reasonText, STATUS, urgentNote, who, dayLabel, downloadCallsCsv } from '@/lib/format';
import { cn } from '@/lib/utils';
import { officePerms } from '@/lib/team-api';
import { nextStep, workOrder } from '@/lib/tasks';
import { handledBy, OUTCOME, outcomeOf, topicOf } from '@/lib/calls';

type Go = (v: View, id?: string | null) => void;
type Tab = 'todo' | 'mine' | 'done' | 'all';
type Channel = 'any' | 'calls' | 'texts';
const CHANNEL: Record<Channel, string> = { any: 'Calls and texts', calls: 'Calls only', texts: 'Texts only' };
const isCall = (c: CallRow) => c.direction !== 'sms';
const TEXT_REASONS = ['text_reply', 'text_out', 'text_auto'];
const hasTexts = (c: CallRow) => c.direction === 'sms' || !!(c.last_text_at || c.last_text_out_at || c.last_auto_reply_at);
/** The patient texted last and nobody has answered. */
export const textWaiting = (c: CallRow) => !!c.last_text_at && (!c.last_text_out_at || c.last_text_at > c.last_text_out_at);

export function CallsPage({ id, go }: { id: string | null; go: Go }) {
  const { calls, callsLoaded, callsFailed, me, offices, office } = useApp();
  const toast = useToast();
  const [tab, setTab] = React.useState<Tab>('todo');
  const [q, setQ] = React.useState('');
  const [channel, setChannel] = React.useState<Channel>('any');
  const [exporting, setExporting] = React.useState(false);
  const open = calls.filter(isOpen);
  const list = React.useMemo(() => filterCalls(calls, tab, q, me.email, channel), [calls, tab, q, me.email, channel]);
  // Fetched again through /api/calls?purpose=export so the access log shows it, then filtered like the list on screen.
  const exportCsv = async () => {
    setExporting(true);
    try {
      let rows: CallRow[] = [];
      while (rows.length < 2000) {
        const got = await api.calls({ office_id: office.id, limit: 200, purpose: 'export', before: rows.at(-1)?.started_at });
        rows = rows.concat(got);
        if (got.length < 200) break;
      }
      const out = filterCalls(rows.slice(0, 2000), tab, q, me.email, channel);
      downloadCallsCsv(out, (oid) => offices.find((o) => o.id === oid)?.name || '');
      toast(`${out.length} ${out.length === 1 ? 'call' : 'calls'} exported`);
    } catch { toast('Export failed', { error: true }); } finally { setExporting(false); }
  };

  // J and K (or the arrows) move through the list.
  React.useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest('input,textarea,audio,[role=dialog],[role=menu],[role=tablist]') || e.metaKey || e.ctrlKey) return;
      const i = list.findIndex((c) => c.id === id);
      const to = e.key === 'j' || e.key === 'ArrowDown' ? list[Math.min(list.length - 1, i + 1)] : e.key === 'k' || e.key === 'ArrowUp' ? list[Math.max(0, i - 1)] : null;
      if (to) { e.preventDefault(); go('calls', to.id); requestAnimationFrame(() => document.getElementById('row-' + to.id)?.scrollIntoView({ block: 'nearest' })); }
      if (e.key === 'Escape' && id) go('calls');
    };
    addEventListener('keydown', on); return () => removeEventListener('keydown', on);
  }, [list, id]);

  return (
    <div className="flex h-full min-h-0 bg-surface">
      <div className={cn('flex w-full flex-col border-r md:w-[300px] md:flex-none lg:w-[360px]', id && 'hidden md:flex')}>
        <div className="flex-none px-5 pt-6">
          <div className="mb-3.5 flex items-center"><h1 className="flex-1 text-[24px] font-bold leading-tight tracking-[-.02em]">Inbox</h1>
            <DropdownMenu>
              <DropdownMenuTrigger asChild><Button variant="ghost" size="icon" aria-label="Filter and export" className={cn('-mr-2', channel !== 'any' && 'text-brand-ink')}><ListFilter /></Button></DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {(Object.keys(CHANNEL) as Channel[]).map((ch) => <DropdownMenuItem key={ch} onSelect={() => setChannel(ch)}><span className="flex-1">{CHANNEL[ch]}</span>{channel === ch && <Check className="text-brand-ink" />}</DropdownMenuItem>)}
                <DropdownMenuSeparator />
                <DropdownMenuItem disabled={!list.length || exporting} onSelect={exportCsv}><Download /> Export this list</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          <div className="relative"><Search className="absolute left-3 top-2.5 size-4 text-muted-foreground" /><Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name, number or reason" aria-label="Search the inbox" className="pl-9" /></div>
          {!q ? <SegTabs className="mt-1.5" label="Inbox" value={tab} onChange={setTab} items={[['todo', 'Open', open.length], ['mine', 'Mine', open.filter((c) => c.assigned_to === me.email).length], ['done', 'Done'], ['all', 'All']]} /> : <div className="mt-4 border-b" />}
        </div>
        <ul className="min-h-0 flex-1 overflow-y-auto">
          {!callsLoaded && [0, 1, 2, 3, 4].map((i) => <li key={i} className="space-y-2 border-b px-5 py-3"><Skeleton className="h-4 w-1/2" /><Skeleton className="h-4 w-3/4" /></li>)}
          {callsLoaded && callsFailed && <li><Empty title="Could not load calls">Check your connection. This page tries again every minute.</Empty></li>}
          {callsLoaded && !callsFailed && !list.length && <li><Empty title={q ? 'No matches' : channel !== 'any' ? `Nothing here with “${CHANNEL[channel]}” on` : tab === 'todo' ? 'All caught up' : tab === 'mine' ? 'Nothing assigned to you' : 'Nothing here'}>{!q && channel !== 'any' && <button className="font-medium text-brand-ink hover:underline" onClick={() => setChannel('any')}>Show everything</button>}</Empty></li>}
          {list.map((c) => <li key={c.id} id={'row-' + c.id}><Row c={c} active={c.id === id} me={me.email} onClick={() => go('calls', c.id)} /></li>)}
        </ul>
      </div>
      <div className={cn('min-w-0 flex-1', !id && 'hidden md:block')}>
        {id ? <Thread key={id} id={id} go={go} /> : <div className="grid h-full place-items-center"><Empty title="Pick a conversation" /></div>}
      </div>
    </div>
  );
}

function Row({ c, active, onClick, me }: { c: CallRow; active: boolean; onClick: () => void; me: string }) {
  const open = isOpen(c); const o = OUTCOME[outcomeOf(c)];
  const side = open ? [c.assigned_to && (c.assigned_to === me ? 'Assigned to you' : c.assigned_to.split('@')[0]), !!c.callback_count && `${c.callback_count} ${c.callback_count === 1 ? 'try' : 'tries'}`].filter(Boolean).join(', ')
    : c.follow_up_status && c.follow_up_status !== 'none' ? STATUS[c.follow_up_status].label : o.label;
  return (
    <button onClick={onClick} aria-current={active ? 'true' : undefined} className={cn('block w-full border-b px-5 py-3 text-left', active ? 'bg-brand-soft' : 'hover:bg-tile')}>
      <span className="flex items-baseline gap-3"><span className="min-w-0 flex-1 truncate font-medium">{callerName(c)}</span><span className="flex-none text-[13px] text-muted-foreground tabular">{fmtWhen(open && textWaiting(c) ? c.last_text_at : c.started_at)}</span></span>
      <span className="block truncate text-muted-foreground">{isUrgent(c) && open && <span className="font-medium text-red">Urgent. </span>}{open && textWaiting(c) ? 'Texted, waiting for a reply' : reasonText(c)}</span>
      {side && <span className="block truncate text-[13px] text-muted-foreground">{side}</span>}
    </button>
  );
}

/** Everything that happened with this call, oldest first: the call, what was asked for, texts, notes and what the team did. */
type Entry = { at: string; key: string; body: React.ReactNode };

function Thread({ id, go }: { id: string; go: Go }) {
  const { calls, patchCall, me, office, offices, setOffice, aiName, settings } = useApp();
  const perms = officePerms(office); const canAct = me.is_admin || perms.has('manage_appointments');
  const [d, setD] = React.useState<CallDetail | null>(null);
  const [err, setErr] = React.useState(false);
  const [calling, setCalling] = React.useState(false);
  const load = React.useCallback(() => api.call(id).then((x) => { setD(x); setErr(false); const own = x.call.office_id; if (own && own !== office.id && offices.some((o) => o.id === own)) setOffice(own); }).catch(() => setErr(true)), [id]);
  React.useEffect(() => { load(); }, [load]);
  const { setStatus, assign } = useCallActions(load);
  const row = calls.find((x) => x.id === id);
  // A text that arrives while the conversation is open.
  const seen = React.useRef(row?.last_text_at); React.useEffect(() => { if (d && row?.last_text_at !== seen.current) { seen.current = row?.last_text_at; load(); } }, [row?.last_text_at, d]);
  const end = React.useRef<HTMLDivElement>(null);
  const count = d ? d.messages.length + d.notes.length + d.history.length : 0;
  React.useEffect(() => { if (end.current && count > 3) end.current.scrollTop = end.current.scrollHeight; }, [count]);

  const back = <Button variant="ghost" size="icon" className="-ml-2 md:hidden" aria-label="Back to the list" onClick={() => go('calls')}><ArrowLeft /></Button>;
  if (err && !d) return <div className="p-5">{back}<Empty title="Could not load this call">It may belong to another office, or your connection dropped.</Empty></div>;
  if (!d) return <div className="space-y-4 p-6"><Skeleton className="h-8 w-60" /><Skeleton className="h-40 w-full" /></div>;
  const c: CallDetail['call'] = { ...d.call, ...(row || {}) } as CallDetail['call'];
  const status = (c.follow_up_status || 'none') as FollowUp; const open = status === 'open';
  const earlier = c.from_number ? calls.filter((x) => x.from_number === c.from_number && x.id !== id).slice(0, 5) : [];
  const value = settings?.dental?.visit_values?.[kindOf(c)];
  const isNew = d.requests[0]?.is_new_patient;

  const entries: Entry[] = [
    ...(c.direction === 'sms' ? [] : [{ at: c.started_at, key: 'call', body: <CallCard d={d} c={c} canPlay={me.is_admin || perms.has('play_recordings')} /> }]),
    ...d.requests.map((r) => ({ at: r.created_at || c.ended_at || c.started_at, key: 'r' + r.id, body: <RequestCard r={r} /> })),
    ...d.messages.map((m) => ({ at: m.created_at || c.ended_at || c.started_at, key: 'm' + m.id, body: TEXT_REASONS.includes(m.reason || '') ? <Bubble m={m} me={me.email} ai={aiName} />
      : <div className="rounded-[14px] border px-4 py-3"><p className="font-medium">Message for the team</p><p className="mt-1 whitespace-pre-wrap">{m.note || m.reason}</p>{m.callback_number && <p className="mt-1 text-muted-foreground tabular">Call back at {fmtPhone(m.callback_number)}</p>}</div> })),
    ...d.notes.map((n) => ({ at: n.at, key: 'n' + n.id, body: <div className="rounded-[14px] bg-amber-soft px-4 py-3"><p className="whitespace-pre-wrap">{n.text}</p><p className="mt-1 text-[13px] text-muted-foreground">Note from {who(n.by, me.email)}, {fmtTime(n.at)}</p></div> })),
    ...d.history.filter((h) => h.action !== 'note' && h.action !== 'callback:texted').map((h, i) => ({ at: h.at, key: 'h' + i, body: <p className="text-center text-[13px] text-muted-foreground">{historyText(h.action)}, {who(h.by, me.email)}, {fmtTime(h.at)}</p> }))
  ].sort((a, b) => a.at.localeCompare(b.at));

  let lastDay = '';
  return (
    <div className="flex h-full flex-col">
      <div className="flex-none border-b px-4 py-4 md:px-7">
        <div className="flex flex-wrap items-center gap-2">
          <div className="mr-auto flex min-w-0 items-center gap-1">{back}<div className="min-w-0">
            <h2 className="truncate text-[20px] font-bold tracking-[-.015em]">{callerName(c)}</h2>
            <p className="text-muted-foreground tabular">{[fmtPhone(c.from_number), isNew && 'new patient', isNew === false && 'existing patient', c.direction === 'outbound' && 'we called them'].filter(Boolean).join(', ')}</p></div></div>
          {canAct ? <>
            {open && <AssignMenu assigned={c.assigned_to} me={me.email} officeId={c.office_id || office.id} onPick={(to) => assign(id, to)} />}
            {open ? <><Button variant="outline" onClick={() => setStatus(id, 'closed')}><Check /> Done</Button><Button onClick={() => setCalling(true)}>{c.from_number ? <><Phone /> Call back</> : 'Log what happened'}</Button></>
              : <><Status tone={STATUS[status].tone}>{status === 'closed' ? 'Done' : STATUS[status].label}</Status>{c.from_number && <Button variant="outline" onClick={() => setCalling(true)}><Phone /> Call</Button>}<Button variant="outline" onClick={() => setStatus(id, 'open')}>Reopen</Button></>}
          </> : <><Status tone={STATUS[status].tone}>{STATUS[status].label}</Status>{c.from_number && <Button variant="outline" asChild><a href={`tel:${c.from_number}`}><Phone /> Call</a></Button>}</>}
        </div>
        {open && <p className="mt-2">{nextStep(c)}{!!value && <span className="text-muted-foreground">, about {money(value)}</span>}</p>}
        {open && isUrgent(c) && <p className="mt-2 flex gap-2 text-red"><AlertTriangle className="mt-0.5 size-4 flex-none" />{urgentNote(c, !!c.office_emailed).replace(/\bAva\b/g, aiName)}</p>}
        {open && c.booking_stuck && <p className="mt-2 flex gap-2 text-amber"><AlertTriangle className="mt-0.5 size-4 flex-none" />Your practice system has not confirmed this visit. Look for it in your schedule, add it if it is missing, then mark this done.</p>}
      </div>
      <div ref={end} className="min-h-0 flex-1 overflow-y-auto px-4 py-5 md:px-7">
        <div className="mx-auto max-w-[720px] space-y-3">
          {earlier.length > 0 && <details className="group"><summary className="cursor-pointer text-muted-foreground hover:text-foreground">{earlier.length === 5 ? 'Earlier and later calls' : `${earlier.length} other ${earlier.length === 1 ? 'call' : 'calls'}`} with this number</summary>
            <ul className="mt-2 divide-y rounded-[14px] border px-4">{earlier.map((e) => <li key={e.id}><button onClick={() => go('calls', e.id)} className="flex w-full gap-3 py-2.5 text-left hover:text-brand-ink"><span className="min-w-0 flex-1 truncate">{reasonText(e)}</span><span className="flex-none text-[13px] text-muted-foreground tabular">{fmtWhen(e.started_at)}</span></button></li>)}</ul></details>}
          {entries.map((e) => { const day = dayLabel(e.at); const head = day !== lastDay; lastDay = day; return <React.Fragment key={e.key}>{head && <p className="pt-1 text-center text-[13px] font-medium text-muted-foreground">{day}</p>}{e.body}</React.Fragment>; })}
          {canAct && <TakeOver id={id} d={d} reload={load} />}
        </div>
      </div>
      <Composer id={id} d={d} canText={canAct} reload={load} onSent={(m) => patchCall(id, { last_text_out_at: m.created_at, ...(m.send_status === 'sent' ? { callback_count: (c.callback_count || 0) + 1, last_callback_at: m.created_at, last_callback_result: 'texted' } : {}) })} />
      {calling && <CallbackDialog call={c} close={() => setCalling(false)} reload={load} />}
    </div>
  );
}

function CallCard({ d, c, canPlay }: { d: CallDetail; c: CallDetail['call']; canPlay: boolean }) {
  const { aiName } = useApp();
  const o = outcomeOf(c); const turns = parseTranscript(c.transcript);
  return (
    <div className="rounded-[14px] border px-4 py-3">
      <div className="flex items-center gap-2 text-muted-foreground">{o === 'hung_up' ? <PhoneMissed className="size-4" /> : <Phone className="size-4" />}<span className={cn('flex-1', o === 'urgent' && 'font-medium text-red')}>{OUTCOME[o].label}{c.language && c.language !== 'en' ? `, in ${c.language === 'es' ? 'Spanish' : c.language}` : ''}</span><span className="text-[13px] tabular">{fmtTime(c.started_at)}{c.duration_seconds != null && `, ${fmtLen(c.duration_seconds)}`}</span></div>
      {(c.summary || !['voicemail', 'no_answer', 'hung_up'].includes(o)) && <p className="mt-2 break-words">{c.summary || 'No summary yet. It appears a minute or two after the call ends.'}</p>}
      {c.has_recording && canPlay && <Recording id={c.id} />}
      <div className="mt-3 space-y-2">
        <details><summary className="cursor-pointer font-medium text-brand-ink">Transcript</summary>
          {turns.length ? <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5">{turns.map((t, i) => <React.Fragment key={i}><dt className="text-muted-foreground">{t.who === 'ai' ? aiName : 'Caller'}</dt><dd>{t.text}</dd></React.Fragment>)}</dl>
            : <p className="mt-2 text-muted-foreground">{c.recording_deleted_at ? `The recording and transcript were deleted on ${dayLabel(c.recording_deleted_at)}, as your office's settings ask.` : 'No transcript for this call.'}</p>}</details>
        <details><summary className="cursor-pointer font-medium text-brand-ink">Call details</summary><div className="mt-2"><KV rows={([
          ['Called about', TOPIC_LABEL[topicOf(c)]], ['Answered by', handledBy(c, aiName)], c.campaign_name && ['Campaign', c.campaign_name],
          d.requests[0]?.insurance_carrier && ['Insurance', d.requests[0].insurance_carrier], c.sentiment && ['Mood', c.sentiment.charAt(0).toUpperCase() + c.sentiment.slice(1)]
        ].filter(Boolean)) as [string, React.ReactNode][]} /></div></details>
      </div>
    </div>
  );
}

function RequestCard({ r }: { r: BookingRequest }) {
  const b = bookingState(r);
  const when = r.start_time ? local(r.start_time).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : (r.preferred_times || []).length ? `Prefers ${(r.preferred_times || []).join(', ')}` : 'No time given';
  return (
    <div className="rounded-[14px] border px-4 py-3">
      <div className="flex items-start gap-3"><div className="min-w-0 flex-1"><p className="font-medium">{(r.appointment_kind && KIND_LABEL[r.appointment_kind]) || 'Visit'}{r.patient_name && ` for ${r.patient_name}`}</p><p className="text-muted-foreground">{when}</p></div><Status tone={b.tone}>{b.label}</Status></div>
      {(r.reason || r.insurance_carrier) && <p className="mt-1.5">{[r.reason && r.reason.charAt(0).toUpperCase() + r.reason.slice(1), r.insurance_carrier && `Insurance: ${r.insurance_carrier}`].filter(Boolean).join('. ')}</p>}
      {r.callback_number && <p className="mt-1.5 font-medium tabular">Call back at {fmtPhone(r.callback_number)}</p>}
      {b.tone !== 'green' && <p className="mt-1.5 text-muted-foreground">{b.detail}</p>}
    </div>
  );
}

function Bubble({ m, me, ai }: { m: TextMessage; me: string; ai: string }) {
  const mine = m.reason !== 'text_reply'; const auto = m.reason === 'text_auto'; const failed = mine && m.send_status === 'failed';
  return (
    <div className={cn('flex', mine && 'justify-end')}><div className="max-w-[85%]">
      <p className={cn('whitespace-pre-wrap rounded-2xl px-3.5 py-2', !mine ? 'rounded-bl-md bg-secondary' : auto ? 'rounded-br-md border' : 'rounded-br-md bg-brand-soft', failed && 'opacity-70')}>{m.note}</p>
      <p className={cn('mt-1 text-[13px] text-muted-foreground', mine && 'text-right')}>{mine && `${auto ? ai : who(m.sent_by || '', me)}, `}{fmtTime(m.created_at)}</p>
      {failed && <p className="text-right text-[13px] font-medium text-red">Not delivered{m.send_error ? ` (${m.send_error.replace(/_/g, ' ')})` : ''}. Call the patient, or try again.</p>}
    </div></div>
  );
}

const BLOCKED: Record<string, { title: string; body: (w: { start: string; end: string }) => string }> = {
  sending_off: { title: 'Texting is off', body: () => 'Replies from here start once Svaraa switches texting on. Call the patient for now.' },
  opted_out: { title: 'This patient opted out of texts', body: () => 'They texted STOP (or asked not to be texted). Call them instead.' },
  quiet_hours: { title: 'Outside texting hours', body: (w) => `Texts go out between ${w.start} and ${w.end} office time. Call, or send it after ${w.start}.` },
  no_number: { title: 'No mobile number', body: () => 'There is no US mobile number on this call to text.' }
};

/** One box for texts to the patient and notes for the team. It always says which one you are writing. */
function Composer({ id, d, canText, reload, onSent }: { id: string; d: CallDetail; canText: boolean; reload: () => void; onSent: (m: TextMessage) => void }) {
  const toast = useToast();
  const tx = canText ? d.texting : undefined;
  const [mode, setMode] = React.useState<'text' | 'note'>(tx?.can_send ? 'text' : 'note');
  const [draft, setDraft] = React.useState({ text: '', note: '' });
  const [busy, setBusy] = React.useState(false);
  const text = draft[mode]; const note = mode === 'note'; const max = note ? 1000 : tx?.max || 320;
  const blocked = tx && !tx.can_send ? BLOCKED[tx.reason || 'sending_off'] : null;
  const send = async () => {
    const body = text.trim(); if (!body || body.length > max || busy) return;
    setBusy(true);
    try {
      if (note) { await api.note(id, body); toast('Note added'); }
      else { const r = await api.text(id, body); onSent(r.message); const ok = r.message.send_status === 'sent'; toast(ok ? 'Text sent' : 'The text did not go through', ok ? undefined : { error: true }); }
      setDraft((x) => ({ ...x, [mode]: '' })); reload();
    } catch (e) {
      const code = ((e as { body?: { error?: string } }).body?.error) || '';
      toast(note ? 'Could not save the note' : BLOCKED[code]?.title || 'Could not send. Try again.', { error: true }); if (!note) reload();
    } finally { setBusy(false); }
  };
  return (
    <div className="flex-none border-t px-4 pb-4 pt-1 md:px-7"><div className="mx-auto max-w-[720px]">
      {tx && <SegTabs className="border-0" label="What to write" value={mode} onChange={setMode} items={[['text', 'Text the patient'], ['note', 'Note for the team']]} />}
      {!note && blocked ? <p className="py-2"><span className="font-medium">{blocked.title}.</span> <span className="text-muted-foreground">{blocked.body(tx!.window)}</span></p> : <div className={cn(!tx && 'pt-3')}>
        <Textarea value={text} onChange={(e) => setDraft((x) => ({ ...x, [mode]: e.target.value }))} rows={2} maxLength={max} aria-label={note ? 'Note for the team' : 'Text message to the patient'}
          placeholder={note ? 'Only your team sees this' : 'No card numbers or test results'} onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); send(); } }} />
        <div className="mt-2 flex items-center gap-2">{text.length > max - 60 && <span className="text-[13px] text-amber tabular">{max - text.length} left</span>}<Button className="ml-auto" onClick={send} disabled={busy || !text.trim()}>{note ? 'Add note' : busy ? 'Sending' : 'Send text'}</Button></div>
      </div>}
    </div></div>
  );
}

function Recording({ id }: { id: string }) {
  const [url, setUrl] = React.useState<string | null>(null);
  const [failed, setFailed] = React.useState(false);
  const [rate, setRate] = React.useState(1);
  const ref = React.useRef<HTMLAudioElement>(null);
  const load = () => api.recording(id).then((r) => setUrl(r.url)).catch(() => setFailed(true));
  React.useEffect(() => { if (ref.current) ref.current.playbackRate = rate; }, [rate, url]);
  return (
    <div className="mt-3 flex flex-wrap items-center gap-3">
      {url ? <audio ref={ref} src={url} controls autoPlay className="h-9 min-w-0 flex-1" />
        : failed ? <span className="text-muted-foreground">The recording is not available.</span>
        : <Button variant="outline" onClick={load}>Play recording</Button>}
      {url && <div className="flex">{[1, 1.5, 2].map((r) => <button key={r} aria-pressed={rate === r} onClick={() => setRate(r)} className={cn('h-8 px-2 font-medium', rate === r ? 'text-foreground' : 'text-muted-foreground')}>{r}x</button>)}</div>}
    </div>
  );
}

function filterCalls(calls: CallRow[], tab: Tab, q: string, email: string, channel: Channel) {
  const s = q.trim().toLowerCase();
  let l = channel === 'calls' ? calls.filter(isCall) : channel === 'texts' ? calls.filter(hasTexts) : calls;
  if (s) l = [...l];
  else if (tab === 'todo') l = workOrder(l);
  else if (tab === 'mine') l = workOrder(l.filter((c) => c.assigned_to === email));
  else if (tab === 'done') l = l.filter((c) => !isOpen(c));
  if (channel === 'texts' && tab !== 'todo' && tab !== 'mine') l = [...l].sort((a, b) => lastTextAt(b).localeCompare(lastTextAt(a)));
  if (s) l = l.filter((c) => [c.caller_name, c.reason, c.summary, c.from_number, fmtPhone(c.from_number)].some((x) => (x || '').toLowerCase().includes(s)));
  return l;
}

const lastTextAt = (c: CallRow) => [c.last_text_at, c.last_text_out_at, c.started_at].filter(Boolean).sort().at(-1) || '';

/** Who answers this patient's texts right now. Only shown where automatic replies are on. */
function TakeOver({ id, d, reload }: { id: string; d: CallDetail; reload: () => void }) {
  const { aiName, patchCall } = useApp();
  const toast = useToast();
  const [busy, setBusy] = React.useState(false);
  const paused = !!d.texting?.ai_paused;
  if (!d.texting?.auto_reply && !paused) return null;
  const flip = async () => {
    setBusy(true);
    try { await api.aiPause(id, !paused); patchCall(id, { ai_paused: !paused }); toast(paused ? `Handed back to ${aiName}` : 'You have this conversation'); reload(); }
    catch { toast('Could not save. Try again.', { error: true }); } finally { setBusy(false); }
  };
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-[14px] border px-4 py-3">
      <span className="min-w-0 flex-1">{paused ? `The team has this conversation. ${aiName} will not text this patient.` : `${aiName} answers simple texts here. Your first reply takes over.`}</span>
      <Button variant="outline" disabled={busy} onClick={flip}>{paused ? `Hand back to ${aiName}` : 'Take over'}</Button>
    </div>
  );
}

let peopleCache: Record<string, Promise<{ email: string; name: string; role: string }[]>> = {};
function AssignMenu({ assigned, me, officeId, onPick }: { assigned?: string | null; me: string; officeId: string; onPick: (to: 'me' | null | string) => void }) {
  const [people, setPeople] = React.useState<{ email: string; name: string; role: string }[]>([]);
  React.useEffect(() => {
    peopleCache[officeId] ||= api.people(officeId).catch(() => { delete peopleCache[officeId]; return []; });
    peopleCache[officeId].then(setPeople);
  }, [officeId]);
  const label = !assigned ? 'Assign' : assigned === me ? 'Assigned to you' : people.find((p) => p.email === assigned)?.name || assigned.split('@')[0];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild><Button variant="outline">{label} <ChevronDown className="opacity-60" /></Button></DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Assign to</DropdownMenuLabel>
        {assigned !== me && <DropdownMenuItem onSelect={() => onPick('me')}>Me</DropdownMenuItem>}
        {people.filter((p) => p.email !== me && p.email !== assigned).map((p) => <DropdownMenuItem key={p.email} onSelect={() => onPick(p.email)}>{p.name}</DropdownMenuItem>)}
        {assigned && <DropdownMenuItem onSelect={() => onPick(null)}>Nobody</DropdownMenuItem>}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
