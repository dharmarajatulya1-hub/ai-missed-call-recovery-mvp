import * as React from 'react';
import { AlertTriangle, BarChart3, Save, Settings as SettingsIcon, Undo2 } from 'lucide-react';
import { api, ApiError, type Settings } from '@/lib/api';
import { useApp } from '@/lib/store';
import { useToast } from '@/components/toast';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Switch } from '@/components/ui/switch';
import { Skeleton } from '@/components/ui/skeleton';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion';
import { Empty, Pill } from '@/components/bits';
import { KIND_LABEL } from '@/lib/format';
import { cn } from '@/lib/utils';
import { UsagePanel } from './Usage';
import { Card, PageHead, SegTabs } from '@/components/dash';
import { NotificationsPanel, RolesPanel, SecurityPanel, UsersPanel } from './Team';

/*
 * Office settings, worded as questions. Saves through PUT /api/offices/:id/settings (the same endpoint and
 * owner/admin check as the classic view). The server merges key by key, so only the sections shown here are sent.
 * Texting and outreach channel switches stay read-only here: only Svaraa admins may change them (enforced server-side).
 */
const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
const DAY: Record<string, string> = { mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday', sun: 'Sunday' };
const KINDS = ['new_patient_exam', 'hygiene_recall', 'emergency_exam', 'consult', 'follow_up'];
const TEXTS: [key: keyof Settings['dental'], label: string, max: number, rows: number][] = [
  ['address', 'Address', 200, 2], ['insurance_notes', 'Insurance notes', 600, 3], ['new_patient_offer', 'New patient offer', 400, 2],
  ['payment_options', 'Payment options', 400, 2], ['cancellation_policy', 'Cancellation policy', 400, 2], ['parking_notes', 'Parking and directions', 300, 2],
  ['emergency_policy', 'Emergency policy', 600, 3], ['faq', 'Other questions patients ask', 3000, 5]
];
const LISTS: [key: 'providers' | 'services' | 'accepted_insurance' | 'approved_first_aid', label: string][] = [
  ['providers', 'Dentists and hygienists'], ['services', 'Services'], ['accepted_insurance', 'Insurance you accept'], ['approved_first_aid', 'First-aid advice the AI may give']
];

type Draft = Settings;
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));

export function SettingsPage({ sub }: { sub?: string | null }) {
  const { office, me } = useApp();
  type Tab = 'office' | 'users' | 'roles' | 'notifications' | 'security' | 'usage';
  const TABS: Tab[] = ['office', 'users', 'roles', 'notifications', 'security', 'usage'];
  const pick = (x?: string | null): Tab => (x === 'team' ? 'users' : x === 'usage' && !me.is_admin ? 'office' : TABS.includes(x as Tab) ? (x as Tab) : 'office');
  const [tab, setTabState] = React.useState<Tab>(pick(sub));
  React.useEffect(() => { setTabState(pick(sub)); }, [sub]);
  const setTab = (t: Tab) => { setTabState(t); history.replaceState(null, '', '#settings/' + t); };
  const canEdit = me.editable_offices.some((o) => o.id === office.id);
  const items: [Tab, React.ReactNode][] = [['office', 'Practice'], ['users', 'Users'], ['roles', 'Roles'], ['notifications', 'Notifications'], ['security', 'Security']];
  if (me.is_admin) items.push(['usage', <span key="u" className="flex items-center gap-1"><BarChart3 className="size-3.5" />Usage</span>]);
  return (
    <div className="mx-auto max-w-[1400px] space-y-4 px-4 py-5 md:px-6">
      <PageHead icon={<SettingsIcon />} title="Settings" sub={`Practice details, people, alerts and security · ${office.name}`} />
      <SegTabs value={tab} onChange={setTab} items={items} />
      {tab === 'users' ? <UsersPanel /> : tab === 'roles' ? <RolesPanel /> : tab === 'notifications' ? <NotificationsPanel /> : tab === 'security' ? <SecurityPanel />
        : tab === 'usage' && me.is_admin ? <UsagePanel /> : canEdit ? <OfficeSettings key={office.id} /> : <Card><Empty title="Your role can't change practice settings">Ask your Practice Owner if something needs to change.</Empty></Card>}
    </div>
  );
}

function OfficeSettings() {
  const { office, me } = useApp();
  const toast = useToast();
  const [saved, setSaved] = React.useState<Settings | null>(null);
  const [d, setD] = React.useState<Draft | null>(null);
  const [errors, setErrors] = React.useState<string[]>([]);
  const [busy, setBusy] = React.useState(false);
  const [openSecs, setOpenSecs] = React.useState<string[]>(['name']);
  React.useEffect(() => { api.settings(office.id).then((s) => { setSaved(s); setD(clone(s)); }).catch(() => toast('Could not load settings', { error: true })); }, [office.id]);

  if (!d || !saved) return <div className="mt-6 space-y-3"><Skeleton className="h-40 w-full" /><Skeleton className="h-40 w-full" /></div>;
  const dirty = JSON.stringify(d) !== JSON.stringify(saved);
  const set = (fn: (x: Draft) => void) => setD((cur) => { const n = clone(cur!); fn(n); return n; });
  const dn = d.dental;

  const save = async () => {
    setBusy(true); setErrors([]);
    const { texting, outreach: _o, ...rest } = d.dental; // outreach switches are not sent from here; texting only by Svaraa admins
    const { pause: pauseSet, ...shared } = rest; // pausing is set up by Svaraa admins only
    const dental = me.is_admin ? { ...shared, texting, pause: pauseSet } : shared;
    try {
      const next = await api.saveSettings(office.id, { timezone: d.timezone, business_hours: d.business_hours, dental });
      setSaved(next); setD(clone(next)); toast('Saved. The next call uses it.');
    } catch (e) {
      const b = (e as ApiError).body as { errors?: string[] } | null;
      const errs = b?.errors || ['Could not save. Try again.'];
      setErrors(errs); setOpenSecs((cur) => [...new Set([...cur, ...sectionsFor(errs)])]); toast('Not saved: check the messages at the bottom', { error: true });
    } finally { setBusy(false); }
  };

  const lang = dn.default_language === 'es' ? 'Spanish' : 'English';
  const onCallOn = !!dn.on_call?.enabled && !!dn.on_call?.transfer_number;
  const kinds = (dn.booking_rules?.bookable_kinds || []).length;
  const told = TEXTS.filter(([k]) => String(dn[k] || '').trim()).length + LISTS.filter(([k]) => (dn[k] || []).some((v) => v.trim())).length;
  const valued = KINDS.filter((k) => dn.visit_values?.[k] != null).length;
  const texting = dn.texting?.missed_call_textback || dn.texting?.reminders || dn.texting?.auto_reply || dn.texting?.booking_confirmation;

  return (
    <>
      <Accordion type="multiple" value={openSecs} onValueChange={setOpenSecs} className="space-y-3">
      <Group id="name" title="What is your office called, and what should the AI call itself?" summary={`${dn.ai_name || 'Ava'} · ${lang} · recording ${dn.recording_enabled !== false ? 'on' : 'off'}`}>
        <Field label="AI receptionist's name"><Input value={dn.ai_name || ''} maxLength={40} onChange={(e) => set((x) => { x.dental.ai_name = e.target.value; })} /></Field>
        <Field label="Main language"><select className="h-9 rounded-md border border-input bg-background px-2 text-sm" value={dn.default_language || 'en'} onChange={(e) => set((x) => { x.dental.default_language = e.target.value; })}><option value="en">English</option><option value="es">Spanish</option></select></Field>
        <Toggle label="Record calls" hint="Shown only after sign-in." checked={dn.recording_enabled !== false} onChange={(v) => set((x) => { x.dental.recording_enabled = v; })} />
      </Group>

      <Group id="hours" title="When are you open?" summary={hoursSummary(d.business_hours)}>
        <Field label="Time zone"><Input value={d.timezone || ''} onChange={(e) => set((x) => { x.timezone = e.target.value; })} placeholder="America/New_York" /></Field>
        <div className="mt-2 space-y-1.5">
          {DAYS.map((k) => {
            const h = d.business_hours?.[k] || { closed: true };
            const open = !h.closed && !!h.start;
            return (
              <div key={k} className="flex flex-wrap items-center gap-2 text-[13.5px]">
                <span className="w-24 text-muted-foreground">{DAY[k]}</span>
                <Switch checked={open} onCheckedChange={(v) => set((x) => { x.business_hours = x.business_hours || {}; x.business_hours[k] = v ? { start: '08:00', end: '17:00' } : { closed: true }; })} aria-label={`Open on ${DAY[k]}`} />
                {open ? <>
                  <Input type="time" className="h-8 w-[136px]" value={h.start} onChange={(e) => set((x) => { x.business_hours[k] = { ...x.business_hours[k], start: e.target.value, closed: undefined }; })} />
                  <span className="text-faint">to</span>
                  <Input type="time" className="h-8 w-[136px]" value={h.end} onChange={(e) => set((x) => { x.business_hours[k] = { ...x.business_hours[k], end: e.target.value, closed: undefined }; })} />
                </> : <span className="text-faint">Closed</span>}
              </div>
            );
          })}
        </div>
      </Group>

      <Group id="who" title="Who picks up when a caller needs a person?" warn={!onCallOn}
        summary={`${onCallOn ? 'On-call alert on' : 'On-call alert off'} · front desk transfer ${dn.staff_transfer?.enabled ? 'on' : 'off'}`}>
        <Toggle label="Alert the on-call dentist for urgent calls" checked={!!dn.on_call?.enabled} onChange={(v) => set((x) => { x.dental.on_call = { ...x.dental.on_call, enabled: v }; })} />
        <Field label="On-call number"><Input type="tel" value={dn.on_call?.transfer_number || ''} onChange={(e) => set((x) => { x.dental.on_call = { ...x.dental.on_call, transfer_number: e.target.value }; })} placeholder="(555) 555-0199" /></Field>
        <Field label="Urgent calls after hours"><select className="h-9 rounded-md border border-input bg-background px-2 text-sm" value={dn.on_call?.mode || 'callback'} onChange={(e) => set((x) => { x.dental.on_call = { ...x.dental.on_call, mode: e.target.value }; })}><option value="callback">Text the on-call dentist, who calls back within {dn.on_call?.callback_minutes || 30} minutes</option><option value="transfer">Connect the caller to the on-call phone</option></select></Field>
        <p className="text-[12.5px] text-muted-foreground">The text has the patient's phone number and no other details. Use a mobile that can get texts: replying 1 says you have it. If nobody does in 5 minutes, we text again and ring the phone. During open hours, urgent callers go to the front desk number below when that switch is on.</p>
        <Toggle label="Warm transfer to the front desk during open hours" checked={!!dn.staff_transfer?.enabled} onChange={(v) => set((x) => { x.dental.staff_transfer = { ...x.dental.staff_transfer, enabled: v }; })} />
        <Field label="Front desk number"><Input type="tel" value={dn.staff_transfer?.number || ''} onChange={(e) => set((x) => { x.dental.staff_transfer = { ...x.dental.staff_transfer, number: e.target.value }; })} placeholder="(555) 555-0101" /></Field>
        {me.is_admin && <>
          <div className="border-t pt-3 text-xs text-muted-foreground">Pausing the AI · Svaraa admins only</div>
          <Toggle label="Let this office pause the AI" hint="Adds a Pause button on the AI voice agent page. Calls then ring the front desk number above." checked={!!dn.pause?.enabled} onChange={(v) => set((x) => { x.dental.pause = { ...x.dental.pause, enabled: v }; })} />
          <Field label="The AI line callers reach"><Input type="tel" value={dn.pause?.ai_number || ''} onChange={(e) => set((x) => { x.dental.pause = { ...x.dental.pause, ai_number: e.target.value }; })} placeholder="(555) 555-0100" /></Field>
        </>}
      </Group>

      <Group id="book" title="What can the AI book?" summary={`${kinds} visit type${kinds === 1 ? '' : 's'} · ${d.booking_mode === 'live' ? 'books into your schedule' : 'takes requests'}`}>
        <p className="mb-2 text-[13px] text-muted-foreground">{d.booking_mode === 'live' ? 'Books straight into your schedule.' : 'Takes a request; your team confirms the time.'}</p>
        <div className="grid gap-1.5 sm:grid-cols-2">
          {KINDS.map((k) => {
            const on = (dn.booking_rules?.bookable_kinds || []).includes(k);
            return <label key={k} className="flex items-center gap-2 rounded-lg bg-tile px-3 py-2 text-[13.5px]"><input type="checkbox" className="size-4 accent-[var(--brand)]" checked={on}
              onChange={(e) => set((x) => { const cur = new Set(x.dental.booking_rules?.bookable_kinds || []); if (e.target.checked) cur.add(k); else cur.delete(k); x.dental.booking_rules = { ...x.dental.booking_rules, bookable_kinds: KINDS.filter((q) => cur.has(q)) }; })} />{KIND_LABEL[k]}</label>;
          })}
        </div>
        <Toggle label="Patients can cancel a visit on the phone" checked={!!dn.booking_rules?.self_cancel} onChange={(v) => set((x) => { x.dental.booking_rules = { ...x.dental.booking_rules, self_cancel: v }; })} />
        <Toggle label="Patients can move a visit on the phone" checked={!!dn.booking_rules?.self_reschedule} onChange={(v) => set((x) => { x.dental.booking_rules = { ...x.dental.booking_rules, self_reschedule: v }; })} />
        <Field label="Notice needed to cancel or move (hours)"><Input type="number" min={0} max={168} className="w-28" value={dn.booking_rules?.change_min_hours ?? 24} onChange={(e) => set((x) => { x.dental.booking_rules = { ...x.dental.booking_rules, change_min_hours: e.target.value === '' ? undefined : Number(e.target.value) }; })} /></Field>
      </Group>

      <Group id="tell" title="What should the AI tell patients?" summary={`${told} of ${TEXTS.length + LISTS.length} answers filled in`}>
        {TEXTS.map(([k, label, max, rows]) => (
          <Field key={k} label={label} hint={`${String(dn[k] || '').length}/${max}`}>
            <Textarea rows={rows} maxLength={max} value={String(dn[k] || '')} onChange={(e) => set((x) => { (x.dental as Record<string, unknown>)[k] = e.target.value; })} />
          </Field>
        ))}
        {LISTS.map(([k, label]) => (
          <Field key={k} label={label} hint="One per line">
            <Textarea rows={3} value={(dn[k] || []).join('\n')} onChange={(e) => set((x) => { x.dental[k] = e.target.value.split('\n'); })} />
          </Field>
        ))}
        {saved.estimated_tokens != null && saved.token_budget != null && (
          <p className={cn('text-xs', saved.estimated_tokens > saved.token_budget ? 'text-amber' : 'text-muted-foreground')}>About {saved.estimated_tokens} of {saved.token_budget} words-worth the AI reads on every call{saved.estimated_tokens > saved.token_budget ? '. Shorter text keeps calls cheaper.' : '.'}</p>
        )}
      </Group>

      <Group id="worth" title="What is a visit worth to you?" summary={`${valued} of ${KINDS.length} values set · used for estimates on Today`}>
        <div className="grid gap-2 sm:grid-cols-2">
          {KINDS.map((k) => (
            <label key={k} className="flex items-center justify-between gap-3 rounded-lg bg-tile px-3 py-1.5 text-[13.5px]">{KIND_LABEL[k]}
              <span className="flex items-center gap-1">$<Input type="number" min={0} max={20000} className="h-8 w-24 bg-background" value={dn.visit_values?.[k] ?? ''} onChange={(e) => set((x) => { x.dental.visit_values = { ...x.dental.visit_values, [k]: e.target.value === '' ? (undefined as unknown as number) : Number(e.target.value) }; })} /></span>
            </label>
          ))}
        </div>
      </Group>

      <Group id="posted" title="How do we keep you posted?" summary={`Weekly email ${dn.weekly_summary ? 'on' : 'off'} · texting ${texting ? 'on' : 'off'} · outreach ${dn.outreach?.channels?.voice ? 'on' : 'off'}`}>
        <Toggle label="Weekly summary email" hint="Counts only, no patient details." checked={dn.weekly_summary === true} onChange={(v) => set((x) => { x.dental.weekly_summary = v; })} />
        {me.is_admin ? <>
          <div className="border-t pt-3 text-xs text-muted-foreground">Texting · Svaraa admins only</div>
          <Toggle label="Text back callers who hang up" hint="Once a day per number, at most." checked={dn.texting?.missed_call_textback === true} onChange={(v) => set((x) => { x.dental.texting = { ...x.dental.texting, missed_call_textback: v }; })} />
          <Toggle label="Day-before reminders" hint="Only to patients who agreed on a call." checked={dn.texting?.reminders === true} onChange={(v) => set((x) => { x.dental.texting = { ...x.dental.texting, reminders: v }; })} />
          <Toggle label="Auto replies to texts" hint="Hours, address, parking, booking requests. Everything else goes to the team." checked={dn.texting?.auto_reply === true} onChange={(v) => set((x) => { x.dental.texting = { ...x.dental.texting, auto_reply: v }; })} />
          <Toggle label="Booking confirmation text" hint="One text after Ava books a visit, with the time and the office number." checked={dn.texting?.booking_confirmation === true} onChange={(v) => set((x) => { x.dental.texting = { ...x.dental.texting, booking_confirmation: v }; })} />
        </> : (
          <div className="flex items-center justify-between border-t py-2 text-[13.5px]"><span className="text-muted-foreground">Text messages</span>{dn.texting?.missed_call_textback || dn.texting?.reminders || dn.texting?.auto_reply ? <Pill tone="green" dot>{dn.texting?.auto_reply ? 'On · auto replies' : 'On'}</Pill> : <Pill tone="grey" dot>Off</Pill>}</div>
        )}
        <div className="flex items-center justify-between border-t py-2 text-[13.5px]"><span className="text-muted-foreground">Outreach calls</span>{dn.outreach?.channels?.voice ? <Pill tone="green" dot>On</Pill> : <Pill tone="grey" dot>Off</Pill>}</div>
        <p className="text-xs text-muted-foreground">{me.is_admin ? <>Outreach switches: <a className="underline" href="/app/classic">classic view</a>.</> : 'Texting and outreach switches are set by Svaraa.'}</p>
      </Group>
      </Accordion>

      {errors.length > 0 && <div className="mt-5 rounded-xl bg-red-soft p-3 text-[13.5px] text-red"><span className="font-medium">Not saved.</span><ul className="mt-1 list-disc pl-5">{errors.map((e) => <li key={e}>{e}</li>)}</ul></div>}
      <div className={cn('sticky bottom-16 z-20 mt-6 flex items-center gap-2 rounded-xl bg-surface p-3 shadow-float transition-opacity md:bottom-4', dirty ? 'opacity-100' : 'pointer-events-none opacity-0')}>
        <span className="text-[13.5px] font-medium">You have unsaved changes</span>
        <Button size="sm" variant="ghost" className="ml-auto" onClick={() => { setD(clone(saved)); setErrors([]); }}><Undo2 /> Discard</Button>
        <Button size="sm" onClick={save} disabled={busy}><Save /> {busy ? 'Saving…' : 'Save changes'}</Button>
      </div>
    </>
  );
}

function Group({ id, title, summary, warn, children }: { id: string; title: string; summary: string; warn?: boolean; children: React.ReactNode }) {
  return (
    <AccordionItem value={id} className="rounded-xl border-0 bg-surface px-5 shadow-card last:border-0">
      <AccordionTrigger className="py-4 hover:no-underline">
        <span className="min-w-0"><span className="block font-medium">{title}</span>
          <span className={cn('mt-0.5 flex items-center gap-1 text-[12.5px] font-normal', warn ? 'text-amber' : 'text-muted-foreground')}>{warn && <AlertTriangle className="size-3.5" />}{summary}</span></span>
      </AccordionTrigger>
      <AccordionContent className="space-y-3">{children}</AccordionContent>
    </AccordionItem>
  );
}

const TIME = (t: string) => { const [h, m] = t.split(':').map(Number); const ap = h >= 12 ? 'PM' : 'AM'; const hh = h % 12 || 12; return m ? `${hh}:${String(m).padStart(2, '0')} ${ap}` : `${hh} ${ap}`; };
const SHORT: Record<string, string> = { mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun' };
/** "Mon–Fri 8 AM–5 PM, Sat 9 AM–1 PM, closed Sun" */
export function hoursSummary(bh: Settings['business_hours'] | undefined): string {
  const val = (k: string) => { const h = bh?.[k]; return !h || h.closed || !h.start ? 'closed' : `${TIME(h.start)}–${TIME(h.end || h.start)}`; };
  const runs: { from: string; to: string; v: string }[] = [];
  for (const k of DAYS) { const v = val(k); const last = runs[runs.length - 1]; if (last && last.v === v) last.to = k; else runs.push({ from: k, to: k, v }); }
  const days = (r: { from: string; to: string }) => (r.from === r.to ? SHORT[r.from] : `${SHORT[r.from]}–${SHORT[r.to]}`);
  const open = runs.filter((r) => r.v !== 'closed').map((r) => `${days(r)} ${r.v}`);
  const closed = runs.filter((r) => r.v === 'closed').map(days);
  if (!open.length) return 'No open hours set';
  return open.join(', ') + (closed.length ? `, closed ${closed.join(', ')}` : '');
}
/** Which sections a save error belongs to, so they open. */
function sectionsFor(errs: string[]): string[] {
  const out = new Set<string>();
  for (const e of errs.map((x) => x.toLowerCase())) {
    if (/hour|time zone|timezone/.test(e)) out.add('hours');
    else if (/on-call|transfer|front desk|paus|ai line/.test(e)) out.add('who');
    else if (/book|cancel|notice|kind/.test(e)) out.add('book');
    else if (/visit value|worth|\$/.test(e)) out.add('worth');
    else if (/text|weekly|outreach/.test(e)) out.add('posted');
    else if (/name|language|record/.test(e)) out.add('name');
    else out.add('tell');
  }
  return [...out];
}
function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return <label className="block"><span className="mb-1 flex justify-between text-[12.5px] text-muted-foreground">{label}{hint && <span className="text-faint">{hint}</span>}</span>{children}</label>;
}
function Toggle({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="flex items-start justify-between gap-4 pt-1">
      <div><div className="text-[13.5px]">{label}</div>{hint && <div className="text-xs text-muted-foreground">{hint}</div>}</div>
      <Switch checked={checked} onCheckedChange={onChange} aria-label={label} />
    </div>
  );
}
