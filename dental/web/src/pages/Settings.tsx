import * as React from 'react';
import { BarChart3, ExternalLink, Save, Undo2 } from 'lucide-react';
import { api, ApiError, type Settings } from '@/lib/api';
import { useApp } from '@/lib/store';
import { useToast } from '@/components/toast';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Switch } from '@/components/ui/switch';
import { Skeleton } from '@/components/ui/skeleton';
import { Empty, Pill } from '@/components/bits';
import { KIND_LABEL } from '@/lib/format';
import { cn } from '@/lib/utils';
import { UsagePanel } from './Usage';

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
  const [tab, setTab] = React.useState<'office' | 'usage'>(sub === 'usage' ? 'usage' : 'office');
  const canEdit = me.editable_offices.some((o) => o.id === office.id);
  return (
    <div className="mx-auto max-w-[860px] px-4 py-6 md:px-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div><h1 className="text-[22px] font-bold tracking-tight">Settings</h1><p className="mt-0.5 text-muted-foreground">{office.name}</p></div>
        {me.is_admin && (
          <div className="flex gap-1 rounded-lg bg-tile p-1">
            {(['office', 'usage'] as const).map((t) => <button key={t} onClick={() => setTab(t)} className={cn('h-7 rounded-md px-3 text-[13px] font-medium', tab === t ? 'bg-background shadow-surface' : 'text-muted-foreground')}>{t === 'office' ? 'Office' : <span className="flex items-center gap-1"><BarChart3 className="size-3.5" />Usage</span>}</button>)}
          </div>
        )}
      </div>
      {tab === 'usage' && me.is_admin ? <UsagePanel /> : canEdit ? <OfficeSettings key={office.id} /> : <Empty title="Only the office owner can change settings">Ask your office owner if something needs to change.</Empty>}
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
  React.useEffect(() => { api.settings(office.id).then((s) => { setSaved(s); setD(clone(s)); }).catch(() => toast('Could not load settings', { error: true })); }, [office.id]);

  if (!d || !saved) return <div className="mt-6 space-y-3"><Skeleton className="h-40 w-full" /><Skeleton className="h-40 w-full" /></div>;
  const dirty = JSON.stringify(d) !== JSON.stringify(saved);
  const set = (fn: (x: Draft) => void) => setD((cur) => { const n = clone(cur!); fn(n); return n; });
  const dn = d.dental;

  const save = async () => {
    setBusy(true); setErrors([]);
    const { texting, outreach: _o, ...rest } = d.dental; // outreach switches are not sent from here; texting only by Svaraa admins
    const dental = me.is_admin ? { ...rest, texting } : rest;
    try {
      const next = await api.saveSettings(office.id, { timezone: d.timezone, business_hours: d.business_hours, dental });
      setSaved(next); setD(clone(next)); toast('Saved. The next call uses it.');
    } catch (e) {
      const b = (e as ApiError).body as { errors?: string[] } | null;
      setErrors(b?.errors || ['Could not save. Try again.']); toast('Not saved: check the messages at the bottom', { error: true });
    } finally { setBusy(false); }
  };

  return (
    <>
      <Group title="What is your office called, and what should the AI call itself?">
        <Field label="AI receptionist's name"><Input value={dn.ai_name || ''} maxLength={40} onChange={(e) => set((x) => { x.dental.ai_name = e.target.value; })} /></Field>
        <Field label="Main language"><select className="h-9 rounded-md border bg-background px-2 text-sm" value={dn.default_language || 'en'} onChange={(e) => set((x) => { x.dental.default_language = e.target.value; })}><option value="en">English</option><option value="es">Spanish</option></select></Field>
        <Toggle label="Record calls" hint="Recordings are kept with the call and only shown after sign-in." checked={dn.recording_enabled !== false} onChange={(v) => set((x) => { x.dental.recording_enabled = v; })} />
      </Group>

      <Group title="When are you open?">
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

      <Group title="Who picks up when a caller needs a person?">
        <Toggle label="Alert the on-call dentist for urgent calls" checked={!!dn.on_call?.enabled} onChange={(v) => set((x) => { x.dental.on_call = { ...x.dental.on_call, enabled: v }; })} />
        <Field label="On-call number"><Input type="tel" value={dn.on_call?.transfer_number || ''} onChange={(e) => set((x) => { x.dental.on_call = { ...x.dental.on_call, transfer_number: e.target.value }; })} placeholder="(555) 555-0199" /></Field>
        <Toggle label="Warm transfer to the front desk during open hours" hint="The AI hands the call to your team when a caller asks for a person." checked={!!dn.staff_transfer?.enabled} onChange={(v) => set((x) => { x.dental.staff_transfer = { ...x.dental.staff_transfer, enabled: v }; })} />
        <Field label="Front desk number"><Input type="tel" value={dn.staff_transfer?.number || ''} onChange={(e) => set((x) => { x.dental.staff_transfer = { ...x.dental.staff_transfer, number: e.target.value }; })} placeholder="(555) 555-0101" /></Field>
      </Group>

      <Group title="What can the AI book?">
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

      <Group title="What should the AI tell patients?">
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

      <Group title="What is a visit worth to you?">
        <div className="grid gap-2 sm:grid-cols-2">
          {KINDS.map((k) => (
            <label key={k} className="flex items-center justify-between gap-3 rounded-lg bg-tile px-3 py-1.5 text-[13.5px]">{KIND_LABEL[k]}
              <span className="flex items-center gap-1">$<Input type="number" min={0} max={20000} className="h-8 w-24 bg-background" value={dn.visit_values?.[k] ?? ''} onChange={(e) => set((x) => { x.dental.visit_values = { ...x.dental.visit_values, [k]: e.target.value === '' ? (undefined as unknown as number) : Number(e.target.value) }; })} /></span>
            </label>
          ))}
        </div>
        <p className="mt-2 text-xs text-muted-foreground">Used only for the estimates on Today.</p>
      </Group>

      <Group title="How do we keep you posted?">
        <Toggle label="Weekly summary email" hint="Counts only (calls, after hours, booked, estimated value). No patient names or numbers. Goes to your office alert email." checked={dn.weekly_summary === true} onChange={(v) => set((x) => { x.dental.weekly_summary = v; })} />
        {me.is_admin ? <>
          <div className="border-t pt-3 text-xs font-semibold text-faint">Texting (Svaraa admins only; nothing is sent until texting is switched on for the whole service)</div>
          <Toggle label="Text back callers who hang up" hint="One text after a missed call, at most once a day per number." checked={dn.texting?.missed_call_textback === true} onChange={(v) => set((x) => { x.dental.texting = { ...x.dental.texting, missed_call_textback: v }; })} />
          <Toggle label="Day-before reminders" hint="Only to patients who said yes on a call." checked={dn.texting?.reminders === true} onChange={(v) => set((x) => { x.dental.texting = { ...x.dental.texting, reminders: v }; })} />
          <Toggle label="Auto replies to texts" hint="Answers hours, address, parking and requests to book from these settings, labelled as automated. Everything else (symptoms, costs, insurance, anything unclear) goes to the team. Pauses in a conversation once staff reply." checked={dn.texting?.auto_reply === true} onChange={(v) => set((x) => { x.dental.texting = { ...x.dental.texting, auto_reply: v }; })} />
        </> : (
          <div className="flex items-center justify-between border-t py-2 text-[13.5px]"><span className="text-muted-foreground">Text messages</span>{dn.texting?.missed_call_textback || dn.texting?.reminders || dn.texting?.auto_reply ? <Pill tone="green" dot>{dn.texting?.auto_reply ? 'On · auto replies' : 'On'}</Pill> : <Pill tone="grey" dot>Off</Pill>}</div>
        )}
        <div className="flex items-center justify-between border-t py-2 text-[13.5px]"><span className="text-muted-foreground">Outreach calls</span>{dn.outreach?.channels?.voice ? <Pill tone="green" dot>On</Pill> : <Pill tone="grey" dot>Off</Pill>}</div>
        <p className="text-xs text-muted-foreground">{me.is_admin ? <>Outreach switches: <a className="underline" href="/app/classic">classic view</a>.</> : 'Texting and outreach switches are set by Svaraa.'}</p>
      </Group>

      {errors.length > 0 && <div className="mt-5 rounded-xl bg-red-soft p-3 text-[13.5px] text-red"><b>Not saved.</b><ul className="mt-1 list-disc pl-5">{errors.map((e) => <li key={e}>{e}</li>)}</ul></div>}
      <div className={cn('sticky bottom-16 z-20 mt-6 flex items-center gap-2 rounded-xl bg-surface p-3 shadow-float transition-opacity md:bottom-4', dirty ? 'opacity-100' : 'pointer-events-none opacity-0')}>
        <span className="text-[13.5px] font-medium">You have unsaved changes</span>
        <Button size="sm" variant="ghost" className="ml-auto" onClick={() => { setD(clone(saved)); setErrors([]); }}><Undo2 /> Discard</Button>
        <Button size="sm" onClick={save} disabled={busy}><Save /> {busy ? 'Saving…' : 'Save changes'}</Button>
      </div>
      <p className="mt-6 text-xs text-faint">Everything here is also in the <a className="underline" href="/app/classic">classic view <ExternalLink className="inline size-3" /></a>.</p>
    </>
  );
}

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return <section className="mt-6 space-y-3 rounded-xl p-4 shadow-surface"><h2 className="text-[15px] font-semibold">{title}</h2>{children}</section>;
}
function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return <label className="block"><span className="mb-1 flex justify-between text-[12.5px] font-medium text-muted-foreground">{label}{hint && <span className="font-normal text-faint">{hint}</span>}</span>{children}</label>;
}
function Toggle({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="flex items-start justify-between gap-4 border-t pt-3 first:border-0">
      <div><div className="text-[13.5px] font-medium">{label}</div>{hint && <div className="text-xs text-muted-foreground">{hint}</div>}</div>
      <Switch checked={checked} onCheckedChange={onChange} aria-label={label} />
    </div>
  );
}
