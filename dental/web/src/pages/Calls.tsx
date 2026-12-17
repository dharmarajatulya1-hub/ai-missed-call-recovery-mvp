import * as React from 'react';
import { ArrowLeft, Bell, Bot, Inbox, Siren, Hourglass, UserRound, Download, MessageSquare, CalendarCheck, Check, ChevronDown, Clock, Hand, Mic, Moon, Phone, PhoneCall, Search, Send, StickyNote, UserCheck } from 'lucide-react';
import { api, type CallDetail, type CallRow, type FollowUp, type TextMessage } from '@/lib/api';
import { useApp, type View } from '@/lib/store';
import { useToast } from '@/components/toast';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Skeleton } from '@/components/ui/skeleton';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Box, Empty, Initials, Kbd, KV, Pill, Section } from '@/components/bits';
import { ago, bookingState, callerName, fmtDur, fmtPhone, fmtTime, fmtWhen, historyText, isOpen, isUrgent, KIND_LABEL, kindOf, money, parseTranscript, reasonText, STATUS, urgentNote, who, dayLabel, downloadCallsCsv } from '@/lib/format';
import { cn } from '@/lib/utils';
import { officePerms } from '@/lib/team-api';
import { CallLog } from './CallLog';
import { handledBy, OUTCOME, outcomeOf, topicOf } from '@/lib/calls';
import { TOPIC_LABEL } from '@/components/dash';

type Tab = 'todo' | 'mine' | 'calls' | 'texts' | 'handled' | 'all';
const TABS: Record<Tab, string> = { todo: 'Waiting', mine: 'Mine', calls: 'Calls', texts: 'Texts', handled: 'Resolved', all: 'All' };
const isCall = (c: CallRow) => c.direction !== 'sms';
const TEXT_REASONS = ['text_reply', 'text_out', 'text_auto'];
/** Conversations with any text in or out. */
const hasTexts = (c: CallRow) => c.direction === 'sms' || !!(c.last_text_at || c.last_text_out_at || c.last_auto_reply_at);
/** Channel badges: how the patient was contacted. Auto replies set last_text_out_at to the same time; a staff text moves it on. */
export function channels(c: CallRow) {
  return {
    textedBack: !!c.last_text_at,
    textSent: !!c.last_text_out_at && c.last_text_out_at !== c.last_auto_reply_at,
    autoReply: !!c.last_auto_reply_at,
    calledBack: (!!c.last_callback_result && c.last_callback_result !== 'texted') || c.follow_up_status === 'called_back'
  };
}

type Mode = 'log' | 'inbox';
export function CallsPage({ id, go }: { id: string | null; go: (v: View, id?: string | null) => void }) {
  const [mode, setModeState] = React.useState<Mode>(() => (localStorage.getItem('svaraa_calls_mode') === 'log' ? 'log' : 'inbox'));
  const setMode = (m: Mode) => { localStorage.setItem('svaraa_calls_mode', m); setModeState(m); };
  const toggle = (
    <div className="flex flex-none gap-0.5 rounded-lg bg-tile p-0.5" role="tablist" aria-label="How to show calls">
      {(['log', 'inbox'] as Mode[]).map((m) => (
        <button key={m} role="tab" aria-selected={mode === m} onClick={() => setMode(m)}
          className={cn('h-7 rounded-md px-3 text-[13px] font-medium', mode === m ? 'bg-background shadow-surface' : 'text-muted-foreground hover:text-foreground')}>
          {m === 'log' ? 'Call log' : 'Hub'}
        </button>
      ))}
    </div>
  );
  return mode === 'log' ? <CallLog id={id} go={go} modeSwitch={toggle} /> : <HubInbox id={id} go={go} modeSwitch={toggle} />;
}

function HubInbox({ id, go, modeSwitch }: { id: string | null; go: (v: View, id?: string | null) => void; modeSwitch: React.ReactNode }) {
  const { calls, callsLoaded, me, offices, office } = useApp();
  const toast = useToast();
  const [tab, setTab] = React.useState<Tab>('todo');
  const [q, setQ] = React.useState('');

  const counts = {
    todo: calls.filter(isOpen).length,
    mine: calls.filter((c) => c.assigned_to === me.email && isOpen(c)).length,
    calls: calls.filter(isCall).length,
    texts: calls.filter(hasTexts).length,
    handled: calls.filter((c) => !isOpen(c)).length,
    all: calls.length
  };
  const list = React.useMemo(() => filterCalls(calls, tab, q, me.email), [calls, tab, q, me.email]);
  const [exporting, setExporting] = React.useState(false);
  // Same as the classic view: fetch through /api/calls?purpose=export (logged as export_calls in the access log), up to 2,000 rows,
  // then apply the open tab and search, so the file matches what is on screen.
  const exportCsv = async () => {
    setExporting(true);
    try {
      let rows: CallRow[] = [];
      while (rows.length < 2000) {
        const got = await api.calls({ office_id: office.id, limit: 200, purpose: 'export', before: rows.at(-1)?.started_at });
        rows = rows.concat(got);
        if (got.length < 200) break;
      }
      const out = filterCalls(rows.slice(0, 2000), tab, q, me.email);
      downloadCallsCsv(out, (oid) => offices.find((o) => o.id === oid)?.name || '');
      toast(`${out.length} ${out.length === 1 ? 'call' : 'calls'} exported`);
    } catch { toast('Export failed', { error: true }); } finally { setExporting(false); }
  };

  // Keyboard: j/k or ↑/↓ to move through the list.
  React.useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest('input,textarea,[role=dialog],[role=menu]') || e.metaKey || e.ctrlKey) return;
      const i = list.findIndex((c) => c.id === id);
      if (e.key === 'j' || e.key === 'ArrowDown') { e.preventDefault(); const n = list[Math.min(list.length - 1, i + 1)]; if (n) go('calls', n.id); }
      if (e.key === 'k' || e.key === 'ArrowUp') { e.preventDefault(); const n = list[Math.max(0, i - 1)]; if (n) go('calls', n.id); }
      if (e.key === 'Escape' && id) go('calls');
    };
    addEventListener('keydown', on); return () => removeEventListener('keydown', on);
  }, [list, id]);

  return (
    <div className="flex h-full min-h-0">
      <div className={cn('flex w-full flex-col border-r md:w-[376px] md:flex-none', id && 'hidden md:flex')}>
        <div className="flex-none space-y-2.5 border-b p-3">
          <div className="flex items-center justify-between gap-2"><span className="text-[15px] font-bold tracking-tight">Communication Hub</span>{modeSwitch}</div>
          <HubStats calls={calls} onPick={setTab} />
          <div className="flex gap-1 overflow-x-auto">
            {(Object.keys(TABS) as Tab[]).map((t) => (
              <button key={t} onClick={() => setTab(t)} className={cn('flex h-7 flex-none items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 text-[13px] font-medium', tab === t ? 'bg-sel text-foreground' : 'text-muted-foreground hover:text-foreground')}>
                {TABS[t]}<span className="text-xs text-faint tabular">{counts[t]}</span>
              </button>
            ))}
          </div>
          <div className="flex gap-2">
            <div className="relative flex-1"><Search className="absolute left-2.5 top-2.5 size-4 text-faint" /><Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, number, reason" className="pl-8" /></div>
            <Button variant="outline" size="icon" aria-label="Export these calls as CSV" title="Export these calls as CSV" disabled={!list.length || exporting}
              onClick={exportCsv}><Download /></Button>
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {!callsLoaded && [0, 1, 2, 3, 4].map((i) => <div key={i} className="flex gap-3 border-b p-3"><Skeleton className="size-9 rounded-full" /><div className="flex-1 space-y-2"><Skeleton className="h-4 w-1/2" /><Skeleton className="h-3 w-3/4" /></div></div>)}
          {callsLoaded && !list.length && <Empty icon={<Check className="size-5" />} title={tab === 'todo' ? 'Nothing waiting on you' : tab === 'mine' ? 'No calls assigned to you' : tab === 'texts' ? 'No text conversations yet' : tab === 'calls' ? 'No calls here' : 'No conversations here'}>{q ? 'Try a different search.' : undefined}</Empty>}
          {list.map((c, i) => {
            const prev = list[i - 1];
            const showDay = (tab === 'all' || tab === 'handled' || tab === 'calls') && (!prev || dayLabel(prev.started_at) !== dayLabel(c.started_at));
            return (
              <React.Fragment key={c.id}>
                {showDay && <div className="sticky top-0 z-10 bg-surface/95 px-3 pb-1 pt-3 text-xs font-semibold text-faint backdrop-blur">{dayLabel(c.started_at)}</div>}
                <Row c={c} active={c.id === id} me={me.email} onClick={() => go('calls', c.id)} />
              </React.Fragment>
            );
          })}
        </div>
        <div className="hidden flex-none items-center gap-3 border-t px-3 py-2 text-xs text-faint md:flex"><Kbd>J</Kbd><Kbd>K</Kbd> move <Kbd>Esc</Kbd> close</div>
      </div>
      <div className={cn('min-w-0 flex-1', !id && 'hidden md:block')}>
        {id ? <Detail key={id} id={id} go={go} /> : <div className="grid h-full place-items-center text-muted-foreground"><div className="text-center"><Inbox className="mx-auto mb-2 size-6 text-faint" />Pick a conversation to see the calls and texts with that patient.</div></div>}
      </div>
    </div>
  );
}

function Row({ c, active, onClick, me }: { c: CallRow; active: boolean; onClick: () => void; me: string }) {
  const st = STATUS[(c.follow_up_status || 'none') as FollowUp];
  const afterHours = new Date(c.started_at).getHours() >= 18 || new Date(c.started_at).getHours() < 8 || [0, 6].includes(new Date(c.started_at).getDay());
  const ch = channels(c);
  return (
    <button onClick={onClick} className={cn('flex w-full gap-3 border-b px-3 py-3 text-left transition-colors', active ? 'bg-sel' : 'hover:bg-accent')}>
      <Initials name={callerName(c)} urgent={isUrgent(c)} />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className="truncate font-semibold">{callerName(c)}</span>
          {isUrgent(c) && <Pill tone="red">Urgent</Pill>}
          <span className="ml-auto flex-none text-xs text-faint tabular">{fmtWhen(c.started_at)}</span>
        </div>
        <div className="truncate text-[13px] text-muted-foreground">{reasonText(c)}</div>
        <div className="mt-1.5 flex flex-wrap items-center gap-1">
          <Pill tone={st.tone} dot>{st.label}</Pill>
          {c.assigned_to && <Pill outline>{c.assigned_to === me ? 'Yours' : c.assigned_to.split('@')[0]}</Pill>}
          {!!c.callback_count && <Pill outline>{c.callback_count} {c.callback_count === 1 ? 'try' : 'tries'}</Pill>}
          {c.direction === 'outbound' && <Pill outline>Outreach</Pill>}
          {c.direction === 'sms' ? <Pill outline><MessageSquare className="size-3" />Text</Pill> : null}
          {isOpen(c) ? null : <Pill outline><Bot className="size-3" />{c.ai_paused ? 'Staff handled' : 'AI handled'}</Pill>}
          {ch.textedBack && (isOpen(c) ? <Pill tone="amber"><MessageSquare className="size-3" />Texted back</Pill> : <Pill outline><MessageSquare className="size-3" />Texted back</Pill>)}
          {ch.textSent && <Pill outline><Send className="size-3" />Text sent</Pill>}
          {ch.autoReply && <Pill outline><Bot className="size-3" />Auto reply</Pill>}
          {ch.calledBack && <Pill outline><PhoneCall className="size-3" />Called back</Pill>}
          {afterHours && c.direction === 'inbound' && <Pill outline><Moon className="size-3" />After hours</Pill>}
          {c.duration_seconds != null && <span className="ml-auto text-xs text-faint tabular">{fmtDur(c.duration_seconds)}</span>}
        </div>
      </div>
    </button>
  );
}

export function Detail({ id, go, compact }: { id: string; go: (v: View, id?: string | null) => void; compact?: boolean }) {
  const { calls, patchCall, me, settings, office } = useApp();
  const perms = officePerms(office); const canAct = me.is_admin || perms.has('manage_appointments');
  const toast = useToast();
  const [d, setD] = React.useState<CallDetail | null>(null);
  const [err, setErr] = React.useState(false);
  const load = React.useCallback(() => api.call(id).then(setD).catch(() => setErr(true)), [id]);
  React.useEffect(() => { load(); }, [load]);

  if (err) return <Empty title="Could not load this call">It may belong to another office, or your connection dropped.</Empty>;
  if (!d) return <div className="space-y-4 p-6"><Skeleton className="h-8 w-60" /><Skeleton className="h-10 w-full" /><Skeleton className="h-40 w-full" /></div>;
  const c = d.call;
  const row = calls.find((x) => x.id === id);
  const status = (row?.follow_up_status ?? c.follow_up_status ?? 'none') as FollowUp;
  const assigned = row?.assigned_to ?? c.assigned_to;
  const tries = row?.callback_count ?? c.callback_count;
  const lastTry = row?.last_callback_at ?? c.last_callback_at;
  const lastResult = row?.last_callback_result ?? c.last_callback_result;
  const earlier = c.from_number ? calls.filter((x) => x.from_number === c.from_number && x.id !== id).slice(0, 5) : [];
  const value = settings?.dental?.visit_values?.[kindOf(c)];

  const setStatus = async (s: FollowUp) => {
    const before = status;
    patchCall(id, { follow_up_status: s });
    try {
      await api.followUp(id, s);
      toast(`Marked ${STATUS[s].label.toLowerCase()}`, { undo: () => { patchCall(id, { follow_up_status: before }); api.followUp(id, before).then(load).catch(() => toast('Could not undo', { error: true })); } });
      load();
    } catch { patchCall(id, { follow_up_status: before }); toast('Could not save. Try again.', { error: true }); }
  };
  const assign = async (to: 'me' | null | string) => {
    try { const r = await api.assign(id, to); patchCall(id, { assigned_to: r.assigned_to }); toast(!to ? 'Unassigned' : to === 'me' ? 'This is yours now' : `Assigned to ${to.split('@')[0]}`); load(); }
    catch { toast('Could not save. Try again.', { error: true }); }
  };
  const logTry = async (result: 'reached' | 'no_answer' | 'voicemail') => {
    try {
      const r = await api.callback(id, result);
      patchCall(id, { callback_count: r.callback_count, last_callback_at: r.last_callback_at, last_callback_result: r.last_callback_result });
      toast(result === 'reached' ? 'Logged: reached them' : result === 'voicemail' ? 'Logged: left a voicemail' : 'Logged: no answer');
      load();
    } catch { toast('Could not save. Try again.', { error: true }); }
  };

  const turns = parseTranscript(c.transcript);
  return (
    <div className="h-full overflow-y-auto">
      <div className={cn('mx-auto grid max-w-[1100px] gap-6 px-4 py-5 md:px-7', compact ? 'pr-12' : 'xl:grid-cols-[minmax(0,1fr)_280px]')}>
        <div className="min-w-0">
          <button className={cn('mb-3 flex items-center gap-1 text-[13px] text-muted-foreground md:hidden', compact && 'hidden')} onClick={() => go('calls')}><ArrowLeft className="size-4" />All calls</button>
          <div className="flex items-start gap-3">
            <Initials name={callerName(c)} urgent={isUrgent(c)} size="lg" />
            <div className="min-w-0 flex-1">
              <h2 className="flex flex-wrap items-center gap-2 text-[19px] font-bold tracking-tight">{callerName(c)}{isUrgent(c) && <Pill tone="red">Urgent{c.emergency_tier ? ` · tier ${c.emergency_tier}` : ''}</Pill>}</h2>
              <div className="text-[13px] text-muted-foreground">{fmtPhone(c.from_number)}{c.from_number && ' · '}{fmtWhen(c.started_at)}{c.duration_seconds != null && ` · ${fmtDur(c.duration_seconds)}`}{c.direction === 'outbound' && ' · outreach call'}{c.direction === 'sms' && ' · text message'}</div>
            </div>
          </div>

          {/* Action bar */}
          <div className="mt-4 flex flex-wrap items-center gap-2">
            {c.from_number && <Button asChild size="sm"><a href={`tel:${c.from_number}`}><Phone /> Call {fmtPhone(c.from_number)}</a></Button>}
            {!canAct ? <Pill tone={STATUS[status].tone} dot className="h-8 px-2.5 text-[13px]">{STATUS[status].label}</Pill> : <>{status === 'open' ? <>
              <Button size="sm" variant="outline" onClick={() => setStatus('booked')}><CalendarCheck className="text-green" /> Booked</Button>
              <Button size="sm" variant="outline" onClick={() => setStatus('called_back')}><PhoneCall className="text-blue" /> Called back</Button>
              <Button size="sm" variant="outline" onClick={() => setStatus('closed')}><Check /> Mark resolved</Button>
            </> : <>
              <Pill tone={STATUS[status].tone} dot className="h-8 px-2.5 text-[13px]">{STATUS[status].label}</Pill>
              <Button size="sm" variant="ghost" onClick={() => setStatus('open')}>Reopen</Button>
            </>}
            <DropdownMenu>
              <DropdownMenuTrigger asChild><Button size="sm" variant="outline"><Clock /> Log a try <ChevronDown className="opacity-60" /></Button></DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">I called them back and…</DropdownMenuLabel>
                <DropdownMenuItem onSelect={() => logTry('reached')}>Reached them</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => logTry('no_answer')}>No answer</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => logTry('voicemail')}>Left a voicemail</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <AssignMenu assigned={assigned} me={me.email} officeId={c.office_id || office.id} onPick={assign} />
            </>}
          </div>
          {(!!tries || value) && (
            <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
              {!!tries && <span>{tries} call-back {tries === 1 ? 'try' : 'tries'} · last {ago(lastTry!)} ({({ reached: 'call · reached', no_answer: 'call · no answer', voicemail: 'call · voicemail', texted: 'text' } as Record<string, string>)[lastResult || ''] || lastResult})</span>}
              {!!value && isOpen({ follow_up_status: status }) && <span>Potential visit ≈ {money(value)} ({KIND_LABEL[kindOf(c)]})</span>}
            </div>
          )}

          {canAct && <AiBanner id={id} d={d} reload={load} />}

          {isUrgent(c) && status === 'open' && (
            <div className="mt-4 flex gap-2.5 rounded-xl bg-red-soft p-3 text-[13.5px] text-red"><Bell className="mt-0.5 size-4 flex-none" /><div><span className="font-medium">Urgent.</span> {urgentNote(c, !!c.office_emailed)}</div></div>
          )}

          <Section title="What happened">
            <Box><p className="text-[14.5px] leading-relaxed">{c.summary || 'No summary yet. It appears a minute or two after the call ends.'}</p>
              <div className="mt-3 flex flex-wrap gap-1.5">
                <Pill outline>{reasonText(c)}</Pill>
                {c.language && c.language !== 'en' && <Pill outline>{c.language === 'es' ? 'Spanish' : c.language}</Pill>}
                {c.campaign_name && <Pill outline>{c.campaign_name}</Pill>}
              </div>
            </Box>
          </Section>

          <Section title="Call details">
            <Box><KV rows={([
              ['Called about', TOPIC_LABEL[topicOf(c)]],
              ['Outcome', OUTCOME[outcomeOf(c)].label],
              ['Handled by', handledBy(c, settings?.dental?.ai_name || 'AI')],
              ['Direction', c.direction === 'sms' ? 'Text' : c.direction === 'outbound' ? 'Outbound' : 'Inbound'],
              ['Mood', c.sentiment ? c.sentiment.charAt(0).toUpperCase() + c.sentiment.slice(1) : '—'],
              ['Language', c.language === 'es' ? 'Spanish' : c.language && c.language !== 'en' ? c.language : 'English'],
              ['Length', fmtDur(c.duration_seconds) || '—'],
              ['Assigned to', assigned ? who(assigned, me.email) : 'Nobody yet']
            ] as [string, React.ReactNode][])} /></Box>
          </Section>

          {d.requests.map((r) => {
            const b = bookingState(r);
            return (
              <Section key={r.id} title="Visit" icon={<CalendarCheck className="size-3.5" />}>
                <Box>
                  <div className="mb-3 flex flex-wrap items-center gap-2"><Pill tone={b.tone} dot>{b.label}</Pill><span className="text-xs text-muted-foreground">{b.detail}</span></div>
                  <KV rows={([
                    ['Patient', r.patient_name || '—'],
                    ['Visit', [r.reason && r.reason.charAt(0).toUpperCase() + r.reason.slice(1), r.appointment_kind && KIND_LABEL[r.appointment_kind]].filter(Boolean).join(' · ') || '—'],
                    r.start_time ? ['Time', new Date(r.start_time).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })] : ['Prefers', (r.preferred_times || []).join(', ') || '—'],
                    ['Patient type', r.is_new_patient ? 'New patient' : r.is_new_patient === false ? 'Existing patient' : '—'],
                    ['Insurance', r.insurance_carrier || '—'],
                    ['Call back at', fmtPhone(r.callback_number) || '—']
                  ] as [string, React.ReactNode][])} />
                </Box>
              </Section>
            );
          })}

          {(c.from_number || d.messages.some((m) => TEXT_REASONS.includes(m.reason || ''))) && (
            <Conversation id={id} d={d} reload={load} onSent={(m) => patchCall(id, { last_text_out_at: m.created_at, ...(m.send_status === 'sent' ? { callback_count: (tries || 0) + 1, last_callback_at: m.created_at, last_callback_result: 'texted' } : {}) })} />
          )}

          {d.messages.filter((m) => !TEXT_REASONS.includes(m.reason || '')).map((m) => (
            <Section key={m.id} title="Message for the team" icon={<StickyNote className="size-3.5" />}>
              <Box><p>{m.note || m.reason || '—'}</p>{m.callback_number && <p className="mt-1 text-[13px] text-muted-foreground">Call back at {fmtPhone(m.callback_number)}</p>}</Box>
            </Section>
          ))}

          {c.has_recording && (me.is_admin || perms.has('play_recordings')) && <Recording id={id} />}

          {c.direction !== 'sms' && <Section title="Transcript">
            {turns.length ? (
              <div className="space-y-3">
                {turns.map((t, i) => (
                  <div key={i} className={cn('flex gap-3', t.who === 'caller' && 'flex-row-reverse')}>
                    <div className={cn('max-w-[78%] rounded-2xl px-3.5 py-2 text-[14px] leading-relaxed', t.who === 'ai' ? 'rounded-tl-md bg-tile' : 'rounded-tr-md bg-brand-soft')}>
                      <div className="mb-0.5 text-[11px] font-semibold text-faint">{t.who === 'ai' ? (settings?.dental?.ai_name || 'AI') : 'Caller'}</div>{t.text}
                    </div>
                  </div>
                ))}
              </div>
            ) : <p className="text-[13px] text-muted-foreground">No transcript for this call.</p>}
          </Section>}
        </div>

        {/* Right rail */}
        <div className={cn('space-y-1', !compact && 'xl:border-l xl:pl-6')}>
          <PatientPanel d={d} earlier={earlier} />
          <Notes id={id} notes={d.notes} reload={load} />
          <Section title="Activity">
            {d.history.length ? (
              <ol className="space-y-2 text-[13px]">
                {[...d.history].reverse().map((h, i) => <li key={i} className="flex gap-2"><i className="mt-1.5 size-1.5 flex-none rounded-full bg-faint" /><span><b className="font-semibold">{who(h.by, me.email)}</b> · {historyText(h.action).toLowerCase()} <span className="text-faint">{ago(h.at)}</span></span></li>)}
              </ol>
            ) : <p className="text-[13px] text-muted-foreground">Nobody has acted on this call yet.</p>}
          </Section>
          {earlier.length > 0 && (
            <Section title="Earlier calls from this number">
              <div className="space-y-1">{earlier.map((e) => (
                <button key={e.id} onClick={() => go('calls', e.id)} className="block w-full rounded-lg px-2 py-1.5 text-left text-[13px] hover:bg-accent">
                  <div className="font-medium">{reasonText(e)}</div><div className="text-xs text-muted-foreground">{fmtWhen(e.started_at)}</div>
                </button>))}
              </div>
            </Section>
          )}
        </div>
      </div>
    </div>
  );
}

const BLOCKED: Record<string, { title: string; body: (w: { start: string; end: string }) => string }> = {
  sending_off: { title: 'Texting is off', body: () => 'Replies from here start once Svaraa switches texting on. Call the patient for now.' },
  opted_out: { title: 'This patient opted out of texts', body: () => 'They texted STOP (or asked not to be texted). Call them instead.' },
  quiet_hours: { title: 'Outside texting hours', body: (w) => `Texts go out between ${w.start} and ${w.end} office time. Call, or send it after ${w.start}.` },
  no_number: { title: 'No mobile number', body: () => 'There is no US mobile number on this call to text.' }
};

/** Patient texts, office texts and automated texts, oldest first, with the reply box (or why it is off). */
function Conversation({ id, d, reload, onSent }: { id: string; d: CallDetail; reload: () => void; onSent: (m: TextMessage) => void }) {
  const { me } = useApp();
  const toast = useToast();
  const [text, setText] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const tx = d.texting;
  const max = tx?.max || 320;
  const msgs = d.messages.filter((m) => TEXT_REASONS.includes(m.reason || ''));
  const send = async () => {
    const body = text.trim();
    if (!body || body.length > max || busy) return;
    setBusy(true);
    try {
      const r = await api.text(id, body);
      setText(''); onSent(r.message); reload();
      toast(r.message.send_status === 'sent' ? 'Text sent' : 'The text did not go through', r.message.send_status === 'sent' ? undefined : { error: true });
    } catch (e) {
      const code = ((e as { body?: { error?: string } }).body?.error) || '';
      toast(BLOCKED[code]?.title || 'Could not send. Try again.', { error: true }); reload();
    } finally { setBusy(false); }
  };
  const blocked = tx && !tx.can_send ? BLOCKED[tx.reason || 'sending_off'] : null;
  return (
    <Section title="Texts" icon={<MessageSquare className="size-3.5" />}>
      {msgs.length > 0 ? (
        <div className="space-y-2.5">
          {msgs.map((m) => {
            const mine = m.reason !== 'text_reply';
            const auto = m.reason === 'text_auto';
            const failed = mine && m.send_status === 'failed';
            return (
              <div key={m.id} className={cn('flex', mine && 'justify-end')}>
                <div className="max-w-[85%]">
                  <div className={cn('mb-0.5 flex items-center gap-1 text-[11px] font-semibold text-faint', mine && 'justify-end')}>
                    {auto && <Bot className="size-3" />}
                    {m.reason === 'text_reply' ? 'Patient' : auto ? 'Automated reply' : who(m.sent_by || '', me.email)}
                    {m.created_at && <span className="font-normal">· {fmtWhen(m.created_at)}</span>}
                  </div>
                  <div className={cn('whitespace-pre-wrap rounded-2xl px-3.5 py-2 text-[14px] leading-relaxed',
                    !mine ? 'rounded-tl-md bg-tile' : auto ? 'rounded-tr-md bg-sel' : 'rounded-tr-md bg-brand-soft', failed && 'opacity-70')}>{m.note}</div>
                  {failed && <div className="mt-0.5 text-right text-[11.5px] font-medium text-red">Not delivered{m.send_error ? ` (${m.send_error.replace(/_/g, ' ')})` : ''}. Call the patient, or try again.</div>}
                </div>
              </div>
            );
          })}
        </div>
      ) : <p className="text-[13px] text-muted-foreground">No texts with this patient yet.</p>}

      {tx?.auto_reply && (
        <p className="mt-3 flex items-start gap-1.5 text-xs text-muted-foreground"><Bot className="mt-0.5 size-3.5 flex-none" />
          {tx.ai_paused ? 'Auto replies are paused in this conversation because the team replied.' : 'Auto replies are on for simple questions (hours, address, parking, requests to book). Anything else waits for the team. Your reply pauses them here.'}</p>
      )}

      {blocked ? (
        <div className="mt-3 rounded-xl bg-tile px-3.5 py-2.5 text-[13px]"><b className="font-semibold">{blocked.title}.</b> <span className="text-muted-foreground">{blocked.body(tx!.window)}</span></div>
      ) : tx && (
        <div className="mt-3">
          <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={2} maxLength={max} placeholder="Text the patient from the office number (no card numbers or test results)"
            onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); send(); } }} aria-label="Reply by text" />
          <div className="mt-1.5 flex items-center gap-2">
            <span className={cn('text-xs tabular', text.length > max - 20 ? 'text-amber' : 'text-faint')}>{text.length}/{max}</span>
            <span className="hidden text-xs text-faint sm:inline">Sent exactly as written. Counts as a call-back try.</span>
            <Button size="sm" className="ml-auto" onClick={send} disabled={busy || !text.trim()}><Send /> {busy ? 'Sending…' : 'Send text'}</Button>
          </div>
        </div>
      )}
    </Section>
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
    <Section title="Recording" icon={<Mic className="size-3.5" />}>
      <Box className="flex flex-wrap items-center gap-3">
        {url ? <audio ref={ref} src={url} controls autoPlay className="h-9 min-w-0 flex-1" />
          : failed ? <span className="text-[13px] text-muted-foreground">The recording is not available.</span>
          : <Button size="sm" variant="outline" onClick={load}><Mic /> Play recording</Button>}
        {url && <div className="flex gap-0.5">{[1, 1.5, 2].map((r) => <button key={r} onClick={() => setRate(r)} className={cn('h-7 rounded-md px-2 text-xs font-semibold', rate === r ? 'bg-sel' : 'text-muted-foreground')}>{r}×</button>)}</div>}
      </Box>
    </Section>
  );
}

function Notes({ id, notes, reload }: { id: string; notes: CallDetail['notes']; reload: () => void }) {
  const { me } = useApp();
  const toast = useToast();
  const [text, setText] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const save = async () => {
    if (!text.trim()) return; setBusy(true);
    try { await api.note(id, text.trim()); setText(''); reload(); } catch { toast('Could not save the note', { error: true }); } finally { setBusy(false); }
  };
  return (
    <Section title="Internal notes (patients never see these)">
      <div className="space-y-2">
        {notes.map((n) => <div key={n.id} className="rounded-lg bg-tile px-3 py-2 text-[13.5px]"><p className="whitespace-pre-wrap">{n.text}</p><div className="mt-1 text-[11.5px] text-faint">{who(n.by, me.email)} · {fmtTime(n.at)} {dayLabel(n.at) !== 'Today' && dayLabel(n.at)}</div></div>)}
        <Textarea value={text} onChange={(e) => setText(e.target.value)} placeholder="Add a note for the team (no card numbers)" rows={2} maxLength={1000}
          onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) save(); }} />
        {text.trim() && <Button size="sm" onClick={save} disabled={busy}>Save note</Button>}
      </div>
    </Section>
  );
}

function filterCalls(calls: CallRow[], tab: string, q: string, email: string) {
  let l = tab === 'todo' ? calls.filter(isOpen) : tab === 'mine' ? calls.filter((c) => c.assigned_to === email && isOpen(c)) : tab === 'handled' ? calls.filter((c) => !isOpen(c))
    : tab === 'texts' ? calls.filter(hasTexts) : tab === 'calls' ? calls.filter(isCall) : calls;
  if (tab === 'texts') l = [...l].sort((a, b) => lastTextAt(b).localeCompare(lastTextAt(a)));
  if (tab === 'todo' || tab === 'mine') l = [...l].sort((a, b) => Number(isUrgent(b)) - Number(isUrgent(a)) || b.started_at.localeCompare(a.started_at));
  const s = q.trim().toLowerCase();
  if (s) l = l.filter((c) => [c.caller_name, c.reason, c.summary, c.from_number, fmtPhone(c.from_number)].some((x) => (x || '').toLowerCase().includes(s)));
  return l;
}

const lastTextAt = (c: CallRow) => [c.last_text_at, c.last_text_out_at, c.started_at].filter(Boolean).sort().at(-1) || '';

/** Counts across the loaded conversations; each card jumps to its list. */
function HubStats({ calls, onPick }: { calls: CallRow[]; onPick: (t: Tab) => void }) {
  const waiting = calls.filter(isOpen);
  const stats: { label: string; n: number; icon: React.ReactNode; tab: Tab; tone?: string }[] = [
    { label: 'Waiting', n: waiting.length, icon: <Hourglass className="size-3.5" />, tab: 'todo', tone: waiting.length ? 'text-amber' : undefined },
    { label: 'Urgent', n: waiting.filter(isUrgent).length, icon: <Siren className="size-3.5" />, tab: 'todo', tone: waiting.some(isUrgent) ? 'text-red' : undefined },
    { label: 'Texted back', n: waiting.filter((c) => !!c.last_text_at).length, icon: <MessageSquare className="size-3.5" />, tab: 'texts' }
  ];
  return (
    <div className="grid grid-cols-3 gap-1.5">
      {stats.map((s) => (
        <button key={s.label} onClick={() => onPick(s.tab)} className="rounded-lg bg-tile px-2.5 py-1.5 text-left hover:bg-accent">
          <div className={cn('flex items-center gap-1 text-[11px] text-muted-foreground', s.tone)}>{s.icon}{s.label}</div>
          <div className={cn('text-[17px] font-bold tabular leading-tight', s.tone)}>{s.n}</div>
        </button>
      ))}
    </div>
  );
}

/** Who is answering this patient right now: the AI (auto text replies) or the team. */
function AiBanner({ id, d, reload }: { id: string; d: CallDetail; reload: () => void }) {
  const { settings, patchCall } = useApp();
  const toast = useToast();
  const [busy, setBusy] = React.useState(false);
  const ai = settings?.dental?.ai_name || 'Ava';
  const paused = !!d.texting?.ai_paused;
  const autoOn = !!d.texting?.auto_reply;
  const flip = async (p: boolean) => {
    setBusy(true);
    try { await api.aiPause(id, p); patchCall(id, { ai_paused: p }); toast(p ? `You have this conversation. ${ai} stays quiet.` : `Handed back to ${ai}`); reload(); }
    catch { toast('Could not save. Try again.', { error: true }); } finally { setBusy(false); }
  };
  return (
    <div className={cn('mt-4 flex flex-wrap items-center gap-2.5 rounded-xl px-3.5 py-2.5 text-[13.5px]', paused ? 'bg-tile' : 'bg-brand-soft')}>
      {paused ? <UserRound className="size-4 flex-none text-muted-foreground" /> : <Bot className="size-4 flex-none text-brand" />}
      <span className="min-w-0 flex-1">{paused
        ? <><b className="font-semibold">The team has this conversation.</b> <span className="text-muted-foreground">{ai} will not text this patient on her own.</span></>
        : <><b className="font-semibold">{ai} is handling this conversation.</b> <span className="text-muted-foreground">{autoOn ? 'She answers simple texts. Take over to reply yourself.' : 'Take over so she stays out of it while you follow up.'}</span></>}</span>
      <Button size="sm" variant={paused ? 'outline' : 'default'} disabled={busy} onClick={() => flip(!paused)}>{paused ? <><Bot /> Hand back to {ai}</> : <><Hand /> Take over from {ai}</>}</Button>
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
  const label = !assigned ? 'Assign' : assigned === me ? 'Yours' : people.find((p) => p.email === assigned)?.name || assigned.split('@')[0];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild><Button size="sm" variant="ghost">{assigned === me ? <UserCheck className="text-brand" /> : <Hand />} {label} <ChevronDown className="opacity-60" /></Button></DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Assign to</DropdownMenuLabel>
        {assigned !== me && <DropdownMenuItem onSelect={() => onPick('me')}>Me</DropdownMenuItem>}
        {people.filter((p) => p.email !== me && p.email !== assigned).map((p) => <DropdownMenuItem key={p.email} onSelect={() => onPick(p.email)}>{p.name}</DropdownMenuItem>)}
        {assigned && <DropdownMenuItem onSelect={() => onPick(null)}>Nobody</DropdownMenuItem>}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** What we know about the patient from their calls and booking requests. */
function PatientPanel({ d, earlier }: { d: CallDetail; earlier: CallRow[] }) {
  const c = d.call;
  const r = d.requests[0];
  const upcoming = d.requests.map((x) => x.start_time).filter((t): t is string => !!t && new Date(t) > new Date()).sort()[0];
  const lastBefore = earlier.find((e) => e.started_at < c.started_at);
  const fmtDay = (t: string) => new Date(t).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
  return (
    <Section title="Patient" icon={<UserRound className="size-3.5" />} className="xl:mt-0">
      <Box><KV rows={([
        ['Patient type', r?.is_new_patient ? 'New patient' : r?.is_new_patient === false ? 'Existing patient' : '—'],
        ['Next visit', upcoming ? fmtDay(upcoming) : '—'],
        ['Last contact', lastBefore ? fmtDay(lastBefore.started_at) : 'First time'],
        ['Insurance', r?.insurance_carrier || '—'],
        ['Language', c.language === 'es' ? 'Spanish' : c.language && c.language !== 'en' ? c.language : 'English'],
        ['Phone', fmtPhone(c.from_number) || '—']
      ] as [string, React.ReactNode][])} /></Box>
    </Section>
  );
}
