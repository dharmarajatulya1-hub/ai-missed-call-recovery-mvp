import type { Settings } from '@/lib/api';
import { useApp, type View } from '@/lib/store';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Switch } from '@/components/ui/switch';
import { Checkbox } from '@/components/ui/checkbox';
import { Skeleton } from '@/components/ui/skeleton';
import { Empty } from '@/components/bits';
import { Card, Group, Page, PageHead, SegTabs } from '@/components/dash';
import { PauseButton, PauseNote } from '@/components/pause';
import { Block, Line, selectCls, SwitchLine, useOfficeDraft, type SetDraft } from '@/components/office-draft';
import { KIND_LABEL } from '@/lib/format';

/** The phone assistant in one place: what it knows, what it may book, who it reaches, and when the office is open. */
type Tab = 'answers' | 'booking' | 'person' | 'hours';
const TABS: [Tab, string][] = [['answers', 'Answers'], ['booking', 'Booking'], ['person', 'Reaching a person'], ['hours', 'Hours and voice']];
const DAYS: [string, string][] = [['mon', 'Monday'], ['tue', 'Tuesday'], ['wed', 'Wednesday'], ['thu', 'Thursday'], ['fri', 'Friday'], ['sat', 'Saturday'], ['sun', 'Sunday']];
export const KINDS = ['new_patient_exam', 'hygiene_recall', 'emergency_exam', 'consult', 'follow_up'];
type D = Settings['dental'];
type TextKey = 'address' | 'insurance_notes' | 'new_patient_offer' | 'payment_options' | 'cancellation_policy' | 'parking_notes' | 'emergency_policy' | 'faq';
type ListKey = 'providers' | 'services' | 'accepted_insurance' | 'approved_first_aid';
const SAFETY = ['Never diagnoses, prescribes or recommends treatment.', 'Gives only the first-aid lines your office approved.', 'Tells callers with trouble breathing or swallowing to call 911.', 'Never reads out card numbers or test results.'];

export function AgentPage({ sub, go }: { sub: string | null; go: (v: View, id?: string | null) => void }) {
  const { aiName, office, me } = useApp();
  const canEdit = me.editable_offices.some((o) => o.id === office.id);
  const tab = (TABS.some(([k]) => k === sub) ? sub : 'answers') as Tab;
  const { d, saved, set, bar, failed } = useOfficeDraft(canEdit);
  return (
    <Page>
      <PageHead title={aiName}><PauseButton /></PageHead>
      <PauseNote />
      {canEdit ? <>
        <SegTabs label={`${aiName} setup`} value={tab} onChange={(t) => go('agent', t)} items={TABS} />
        <div className="pt-6">
          {failed ? <Card><Empty title="Could not load these settings">Check your connection and open this page again.</Empty></Card>
            : !d || !saved ? <div className="space-y-4"><Skeleton className="h-40 w-full" /><Skeleton className="h-40 w-full" /></div>
            : tab === 'answers' ? <Answers dn={d.dental} set={set} saved={saved} /> : tab === 'booking' ? <Booking d={d} set={set} /> : tab === 'person' ? <Person d={d} set={set} admin={me.is_admin} /> : <Hours d={d} set={set} />}
        </div>
        {bar}
      </> : <Card><Empty title={`Your role can't change ${aiName}`}>Ask an owner or office manager if something needs to change.</Empty></Card>}
    </Page>
  );
}

function Answers({ dn, set, saved }: { dn: D; set: SetDraft; saved: Settings }) {
  const text = (k: TextKey, label: string, max: number, rows = 2) => { const v = String(dn[k] || ''); return (
    <Block key={k} label={label} hint={v.length > max * 0.8 ? `${max - v.length} left` : undefined}><Textarea rows={rows} maxLength={max} value={v} onChange={(e) => set((x) => { x.dental[k] = e.target.value; })} /></Block>); };
  const list = (k: ListKey, label: string) => <Block key={k} label={label} hint="One per line"><Textarea rows={3} value={(dn[k] || []).join('\n')} onChange={(e) => set((x) => { x.dental[k] = e.target.value.split('\n'); })} /></Block>;
  const over = saved.estimated_tokens != null && saved.token_budget != null && saved.estimated_tokens > saved.token_budget;
  return <>
    {over && <p className="mb-5 text-amber">These answers are longer than recommended. Shorter ones keep calls quick and cost less.</p>}
    <Group title="Your office">{text('address', 'Address', 200)}{text('parking_notes', 'Parking and directions', 300)}{list('providers', 'Dentists and hygienists')}{list('services', 'Services')}</Group>
    <Group title="Money">{list('accepted_insurance', 'Insurance you accept')}{text('insurance_notes', 'Insurance notes', 600, 3)}{text('payment_options', 'Payment options', 400)}{text('new_patient_offer', 'New patient offer', 400)}{text('cancellation_policy', 'Cancellation policy', 400)}</Group>
    <Group title="Emergencies">{text('emergency_policy', 'Emergency policy', 600, 3)}{list('approved_first_aid', 'First-aid advice that may be given')}</Group>
    <Group title="Anything else">{text('faq', 'Other questions patients ask', 3000, 6)}</Group>
  </>;
}

function Booking({ d, set }: { d: Settings; set: SetDraft }) {
  const { aiName } = useApp(); const r = d.dental.booking_rules || {};
  const rule = (p: Partial<NonNullable<D['booking_rules']>>) => set((x) => { x.dental.booking_rules = { ...x.dental.booking_rules, ...p }; });
  const kinds = new Set(r.bookable_kinds || []);
  return <>
    <Group title={d.booking_mode === 'live' ? `Visits ${aiName} books` : `Visits ${aiName} takes requests for`} note={d.booking_mode === 'live' ? 'They go straight into your schedule.' : 'Your team confirms the time.'}>
      {KINDS.map((k) => <label key={k} className="flex min-h-[52px] cursor-pointer items-center gap-3 py-3 font-medium"><Checkbox checked={kinds.has(k)} onCheckedChange={(v) => { const n = new Set(kinds); if (v) n.add(k); else n.delete(k); rule({ bookable_kinds: KINDS.filter((q) => n.has(q)) }); }} />{KIND_LABEL[k]}</label>)}
    </Group>
    <Group title="Changes by phone">
      <SwitchLine label="Patients can cancel a visit" checked={!!r.self_cancel} onChange={(v) => rule({ self_cancel: v })} />
      <SwitchLine label="Patients can move a visit" checked={!!r.self_reschedule} onChange={(v) => rule({ self_reschedule: v })} />
      <Line label="Notice needed" htmlFor="notice"><span className="flex items-center gap-2"><Input id="notice" type="number" min={0} max={168} className="w-20 text-right" value={r.change_min_hours ?? ''} onChange={(e) => rule({ change_min_hours: e.target.value === '' ? undefined : Number(e.target.value) })} />hours</span></Line>
    </Group>
  </>;
}

function Person({ d, set, admin }: { d: Settings; set: SetDraft; admin: boolean }) {
  const { aiName } = useApp(); const { on_call: oc = {}, staff_transfer: st = {}, pause: pz = {} } = d.dental;
  const onCall = (p: Partial<typeof oc>) => set((x) => { x.dental.on_call = { ...x.dental.on_call, ...p }; });
  const staff = (p: Partial<typeof st>) => set((x) => { x.dental.staff_transfer = { ...x.dental.staff_transfer, ...p }; });
  const pause = (p: Partial<typeof pz>) => set((x) => { x.dental.pause = { ...x.dental.pause, ...p }; });
  const tel = 'w-[190px]';
  return <>
    <Group title="While you're open">
      <SwitchLine label="Connect callers who need a person" checked={!!st.enabled} onChange={(v) => staff({ enabled: v })} />
      <Line label="Front desk number" htmlFor="desk"><Input id="desk" type="tel" className={tel} value={st.number || ''} onChange={(e) => staff({ number: e.target.value })} placeholder="(555) 555-0101" /></Line>
    </Group>
    <Group title="Urgent calls after hours">
      <SwitchLine label="Alert the on-call dentist" checked={!!oc.enabled} onChange={(v) => onCall({ enabled: v })} />
      <Line label="On-call mobile" hint="Must be able to get texts." htmlFor="oncall"><Input id="oncall" type="tel" className={tel} value={oc.transfer_number || ''} onChange={(e) => onCall({ transfer_number: e.target.value })} placeholder="(555) 555-0199" /></Line>
      <Line label="How to reach them" htmlFor="mode" hint={(oc.mode || 'callback') === 'callback' ? 'The text has only the patient\'s phone number. Replying 1 takes the call. After 5 minutes without a reply, we text again and ring the phone.' : undefined}>
        <select id="mode" className={selectCls} value={oc.mode || 'callback'} onChange={(e) => onCall({ mode: e.target.value })}><option value="callback">Text them to call back within {oc.callback_minutes || 30} minutes</option><option value="transfer">Connect the caller to them</option></select></Line>
    </Group>
    {admin && <Group title={`Pausing ${aiName}`} note="Svaraa admins only">
      <SwitchLine label={`Let this office pause ${aiName}`} hint="Calls then ring the front desk number." checked={!!pz.enabled} onChange={(v) => pause({ enabled: v })} />
      <Line label="The line callers reach" htmlFor="line"><Input id="line" type="tel" className={tel} value={pz.ai_number || ''} onChange={(e) => pause({ ai_number: e.target.value })} placeholder="(555) 555-0100" /></Line>
    </Group>}
    <Group title="Always on">{SAFETY.map((s) => <p key={s} className="py-3">{s}</p>)}</Group>
  </>;
}

const ZONES = [['America/New_York', 'Eastern'], ['America/Chicago', 'Central'], ['America/Denver', 'Mountain'], ['America/Phoenix', 'Arizona'], ['America/Los_Angeles', 'Pacific'], ['America/Anchorage', 'Alaska'], ['Pacific/Honolulu', 'Hawaii']];

function Hours({ d, set }: { d: Settings; set: SetDraft }) {
  const { aiName } = useApp(); const dn = d.dental;
  return <>
    <Group title="Office hours" note={`${aiName} answers day and night, and tells callers when you are closed.`}>
      {DAYS.map(([k, label]) => {
        const h = d.business_hours?.[k] || { closed: true }; const open = !h.closed;
        const time = (f: 'start' | 'end') => <Input type="time" aria-label={`${label} ${f === 'start' ? 'opens' : 'closes'}`} className="w-[124px] max-sm:w-[136px] max-sm:px-2" value={h[f] || ''} onChange={(e) => set((x) => { x.business_hours[k] = { ...x.business_hours[k], [f]: e.target.value, closed: undefined }; })} />;
        return (
          <div key={k} className="flex min-h-[60px] flex-wrap items-center gap-x-4 gap-y-2 py-2.5">
            <span className="w-24 font-medium">{label}</span>
            <Switch checked={open} aria-label={`Open on ${label}`} onCheckedChange={(v) => set((x) => { x.business_hours = x.business_hours || {}; x.business_hours[k] = v ? { start: '08:00', end: '17:00' } : { closed: true }; })} />
            {open ? <span className="flex items-center gap-2 sm:ml-auto">{time('start')}<span className="text-muted-foreground">to</span>{time('end')}</span> : <span className="text-muted-foreground sm:ml-auto">Closed</span>}
          </div>);
      })}
      <Line label="Time zone" htmlFor="tz"><select id="tz" className={selectCls} value={d.timezone || ''} onChange={(e) => set((x) => { x.timezone = e.target.value; })}>{!ZONES.some(([z]) => z === d.timezone) && <option value={d.timezone || ''}>{d.timezone || 'Choose one'}</option>}{ZONES.map(([z, l]) => <option key={z} value={z}>{l}</option>)}</select></Line>
    </Group>
    <Group title="Voice">
      <Line label="Name callers hear" htmlFor="ainame"><Input id="ainame" className="w-[220px]" maxLength={40} value={dn.ai_name || ''} onChange={(e) => set((x) => { x.dental.ai_name = e.target.value; })} /></Line>
      <Line label="Answers in" htmlFor="lang"><select id="lang" className={selectCls} value={dn.default_language || 'en'} onChange={(e) => set((x) => { x.dental.default_language = e.target.value; })}><option value="en">English first</option><option value="es">Spanish first</option></select></Line>
    </Group>
  </>;
}
