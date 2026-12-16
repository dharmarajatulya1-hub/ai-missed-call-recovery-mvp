import * as React from 'react';
import { AlertTriangle, CheckCircle2, FileUp, Pause, Play, PhoneCall, PhoneOff, Upload, UserX, Users, Voicemail, X } from 'lucide-react';
import { api, ApiError, type Campaign, type CampaignDetail, type ImportFile, type ImportResult, type OutreachInfo } from '@/lib/api';
import { useApp } from '@/lib/store';
import { useToast } from '@/components/toast';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Empty, Pill } from '@/components/bits';
import { Card, SegTabs, StatCard } from '@/components/dash';
import { fmtPhone, fmtWhen } from '@/lib/format';
import { cn } from '@/lib/utils';

/*
 * The campaign upload and review flow, same steps and same server checks as the classic Outreach tab
 * (src/dashboard/outreach-page.js): POST /api/campaigns with the files, the channel and the consent box, then
 * GET /api/campaigns/:id to review, then POST /api/campaigns/:id/status to start, pause, resume or cancel.
 * The consent text comes from the server word for word, and the server stores who ticked it and when.
 */
const TYPE: Record<string, string> = { hygiene_recall: 'Recall', unscheduled_treatment: 'Unscheduled treatment', lapsed_patient: 'Lapsed patient' };
const TARGET: Record<string, string> = { queued: 'Queued', dialing: 'Calling now', requested: 'Booking request', callback: 'Call back', answered: 'Talked, no booking',
  voicemail: 'Voicemail', no_answer: 'No answer', opted_out: 'Opted out', wrong_person: 'Wrong number', failed: 'Call failed', blocked: 'Not called' };
const TARGET_TONE: Record<string, 'green' | 'amber' | 'red' | 'blue' | 'grey'> = { requested: 'green', callback: 'amber', dialing: 'blue', opted_out: 'red', failed: 'red', wrong_person: 'red' };
const BLOCK: Record<string, string> = { no_consent: 'no consent on file', opted_out: 'opted out before', invalid_phone: 'not a valid number', already_scheduled: 'already scheduled',
  inactive_patient: 'inactive', no_written_consent: 'needs written consent' };
export const CAMP_LABEL: Record<string, string> = { draft: 'Ready to start', running: 'Calling', paused: 'Paused', completed: 'Finished', cancelled: 'Cancelled', scheduled: 'Scheduled' };
export const CAMP_TONE: Record<string, 'green' | 'amber' | 'grey' | 'blue'> = { running: 'green', paused: 'amber', draft: 'blue', scheduled: 'blue' };
type Filter = '' | 'requested' | 'callback' | 'queued' | 'voicemail' | 'no_answer' | 'opted_out' | 'blocked';
const FILTERS: [Filter, string][] = [['', 'All'], ['requested', 'Booking requests'], ['callback', 'Call back'], ['queued', 'Queued'], ['voicemail', 'Voicemail'], ['no_answer', 'No answer'], ['opted_out', 'Opted out'], ['blocked', 'Not called']];

const fileLine = (f: ImportFile) => f.error ? `${f.file}: could not read (${f.error.replace(/_/g, ' ')})`
  : `${f.file}: ${f.vendor} ${f.report}, ${f.rows} rows, ${f.added} patients added` +
    (f.skipped?.already_scheduled ? `, ${f.skipped.already_scheduled} already scheduled` : '') +
    (f.skipped?.no_phone ? `, ${f.skipped.no_phone} without a phone` : '') + (f.skipped?.duplicate ? `, ${f.skipped.duplicate} duplicates` : '');

/** Step 1: the upload drawer. */
export function NewCampaign({ open, onOpenChange, info, onCreated }: { open: boolean; onOpenChange: (o: boolean) => void; info: OutreachInfo; onCreated: (c: Campaign) => void }) {
  const { office, offices } = useApp();
  const toast = useToast();
  const manage = info.can_manage;
  const [officeId, setOfficeId] = React.useState(manage.includes(office.id) ? office.id : manage[0] || '');
  const voiceOk = !!info.channels[officeId]?.voice;
  const [name, setName] = React.useState('');
  const [channel, setChannel] = React.useState<'sms' | 'voice'>('sms');
  const [files, setFiles] = React.useState<File[]>([]);
  const [attest, setAttest] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [result, setResult] = React.useState<{ ok: boolean; text: string } | null>(null);
  React.useEffect(() => { if (!voiceOk && channel === 'voice') setChannel('sms'); }, [voiceOk]);
  React.useEffect(() => { if (open) { setResult(null); } }, [open]);

  const submit = async () => {
    if (!files.length) { setResult({ ok: false, text: 'Choose at least one CSV file.' }); return; }
    setBusy(true); setResult({ ok: true, text: 'Importing…' });
    try {
      const body = { office_id: officeId, name, attest, channel, files: await Promise.all(files.map(async (f) => ({ name: f.name, text: await f.text() }))) };
      const out: ImportResult = await api.createCampaign(body);
      setFiles([]); setName(''); setAttest(false);
      toast(`Imported ${out.added} patients`);
      setResult({ ok: true, text: [`Imported ${out.added} patients.` + (channel === 'voice' ? ' Review the list, then press Start calling.' : ' Texts go out once text approval comes through.'),
        ...out.files.map(fileLine), out.warning || ''].filter(Boolean).join('\n') });
      onCreated(out.campaign);
    } catch (e) {
      const b = (e as ApiError).body as { error?: string; message?: string; files?: ImportFile[] } | null;
      const head = b?.error === 'no_patients' ? 'No callable patients found.' : b?.error === 'too_large' || b?.error === 'voice_disabled' ? b.message
        : b?.error === 'too_many_rows' ? `Too many patients for one list (the limit is ${info.max_rows || 'reached'}). Split the export.` : `Import failed (${b?.error || (e as Error).message}).`;
      setResult({ ok: false, text: [head, ...(b?.files || []).map(fileLine)].join('\n') });
    } finally { setBusy(false); }
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full gap-0 overflow-y-auto sm:max-w-[560px]">
        <SheetHeader className="border-b p-5">
          <SheetTitle className="text-[18px]">New campaign from a practice report</SheetTitle>
          <SheetDescription>Export the recall list or unscheduled-treatment list from Open Dental, Dentrix or Eaglesoft as CSV and add it here.</SheetDescription>
        </SheetHeader>
        <div className="space-y-4 p-5">
          <p className="rounded-xl bg-tile px-3.5 py-3 text-[13px] text-muted-foreground">We keep each patient's first and last name, phone, birthday (if the file has one) and provider. Fees, procedure codes and teeth are dropped and never used on calls. Anyone with an upcoming appointment is skipped.</p>
          {manage.length > 1 && (
            <Field label="Office">
              <Select value={officeId} onValueChange={setOfficeId}>
                <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>{manage.map((id) => <SelectItem key={id} value={id}>{offices.find((o) => o.id === id)?.name || 'Office'}</SelectItem>)}</SelectContent>
              </Select>
            </Field>
          )}
          <Field label="Campaign name (optional)"><Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="For example: Overdue cleanings, December" /></Field>
          {voiceOk && (
            <Field label="How to reach patients">
              <Select value={channel} onValueChange={(v) => setChannel(v as 'sms' | 'voice')}>
                <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="sms">Text messages</SelectItem><SelectItem value="voice">AI phone calls</SelectItem></SelectContent>
              </Select>
            </Field>
          )}
          <Field label="Practice report (CSV, up to 6 files)">
            <label className="flex cursor-pointer flex-col items-center gap-1.5 rounded-xl border-2 border-dashed px-4 py-6 text-center hover:bg-accent/50">
              <FileUp className="size-6 text-faint" />
              <span className="text-[13.5px] font-medium">{files.length ? files.map((f) => f.name).join(', ') : 'Choose CSV files'}</span>
              <span className="text-xs text-muted-foreground">.csv, .tsv or .txt</span>
              <input type="file" accept=".csv,.txt,.tsv,text/csv" multiple className="sr-only" onChange={(e) => setFiles([...(e.target.files || [])].slice(0, 6))} />
            </label>
          </Field>
          <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border p-3.5 text-[13px] leading-relaxed">
            <input type="checkbox" checked={attest} onChange={(e) => setAttest(e.target.checked)} className="mt-0.5 size-4 flex-none accent-[var(--brand)]" />
            <span>{info.attestation_text || 'Consent confirmation'}</span>
          </label>
          {!attest && <p className="flex gap-1.5 text-xs text-amber"><AlertTriangle className="mt-0.5 size-3.5 flex-none" />Without this box ticked, only patients with a recorded consent will be called.</p>}
          {result && <div className={cn('whitespace-pre-wrap rounded-xl px-3.5 py-3 text-[13px]', result.ok ? 'bg-green-soft text-green' : 'bg-red-soft text-red')}>{result.text}</div>}
          <div className="flex gap-2 pt-1">
            <Button onClick={submit} disabled={busy || !officeId}><Upload /> {busy ? 'Importing…' : 'Import patients'}</Button>
            <Button variant="ghost" onClick={() => onOpenChange(false)}>Close</Button>
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <div><div className="mb-1.5 text-[12.5px] font-medium text-muted-foreground">{label}</div>{children}</div>;
}

/** Step 2: review a list, then start, pause, resume or cancel it. */
export function CampaignReview({ id, onChanged }: { id: string; onChanged: () => void }) {
  const toast = useToast();
  const [d, setD] = React.useState<CampaignDetail | null>(null);
  const [err, setErr] = React.useState(false);
  const [filter, setFilter] = React.useState<Filter>('');
  const [busy, setBusy] = React.useState(false);
  const load = React.useCallback(() => api.campaign(id).then(setD).catch(() => setErr(true)), [id]);
  React.useEffect(() => { setD(null); setErr(false); setFilter(''); load(); }, [load]);

  if (err) return <Card><Empty title="Could not load this list" /></Card>;
  if (!d) return <Card><Skeleton className="h-48 w-full" /></Card>;
  const { campaign: c, summary: s } = d;
  const act = async (status: 'running' | 'paused' | 'cancelled') => {
    if (status === 'cancelled' && !confirm(`Cancel “${c.name}”? Nobody else on this list will be called.`)) return;
    setBusy(true);
    try { await api.campaignStatus(c.id, status); toast(status === 'running' ? (c.status === 'paused' ? 'Resumed' : 'Calling started') : status === 'paused' ? 'Paused' : 'Cancelled'); await load(); onChanged(); }
    catch (e) { const b = (e as ApiError).body as { message?: string; error?: string } | null; toast(b?.message || `Could not change it (${b?.error || 'error'})`, { error: true }); }
    finally { setBusy(false); }
  };
  const sms = (c.channel || 'voice') === 'sms';
  const count = (k: Filter) => !k ? s.total : k === 'voicemail' ? s.voicemail : k === 'no_answer' ? s.no_answer : (s.by_status?.[k] || 0);
  const inFilter = (t: CampaignDetail['targets'][number]) => !filter || t.status === filter || (t.status === 'queued' && t.last_result === filter && (filter === 'voicemail' || filter === 'no_answer'));
  const rows = d.targets.filter(inFilter).slice(0, 1000);
  const blocked = Object.entries(s.blocked_reasons || {});

  return (
    <Card>
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="flex flex-wrap items-center gap-2 text-[17px] font-bold tracking-tight">{c.name}<Pill tone={CAMP_TONE[c.status] || 'grey'} dot>{CAMP_LABEL[c.status] || c.status}</Pill><Pill outline>{sms ? 'Texts' : 'AI calls'}</Pill></h2>
          <p className="mt-1 text-[13px] text-muted-foreground">
            {[(c.sources || []).map((x) => x.file).join(', '), c.consent_attested ? `consent confirmed by ${c.attested_by}` : 'no consent confirmation: only patients with recorded consent are called',
              c.max_attempts ? `up to ${c.max_attempts} tries each` : '', `imported ${fmtWhen(c.created_at)}`].filter(Boolean).join(' · ')}
          </p>
        </div>
        {d.can_manage && (
          <div className="flex flex-wrap gap-2">
            {sms && (c.status === 'draft' || c.status === 'paused') ? <span className="self-center text-xs text-muted-foreground">Texts start after text approval</span> : <>
              {c.status === 'draft' && <Button size="sm" disabled={busy} onClick={() => act('running')}><Play /> Start calling</Button>}
              {c.status === 'paused' && <Button size="sm" disabled={busy} onClick={() => act('running')}><Play /> Resume</Button>}
              {c.status === 'running' && <Button size="sm" variant="outline" disabled={busy} onClick={() => act('paused')}><Pause /> Pause</Button>}
            </>}
            {(c.status === 'draft' || (!sms && ['running', 'paused'].includes(c.status))) && <Button size="sm" variant="ghost" disabled={busy} onClick={() => act('cancelled')}><X /> Cancel</Button>}
          </div>
        )}
      </div>

      <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard tone="blue" icon={<Users />} label="Patients" value={s.total} sub={`${s.queued} queued${s.retrying ? ` (${s.retrying} to retry)` : ''}`} />
        <StatCard tone="teal" icon={<PhoneCall />} label="Called" value={s.called} sub={`${s.reached} reached a person`} />
        <StatCard tone="green" icon={<CheckCircle2 />} label="Booking requests" value={s.requested} sub={`${s.callback} call backs · in Calls`} />
        <StatCard tone="amber" icon={<Voicemail />} label="Voicemail" value={s.voicemail} sub={`${s.no_answer} no answer`} />
      </div>
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[12.5px] text-muted-foreground">
        <span className="flex items-center gap-1"><PhoneOff className="size-3.5" />{s.opted_out} opted out</span>
        <span className="flex items-center gap-1"><UserX className="size-3.5" />{s.blocked} not called{blocked.length ? `: ${blocked.map(([k, v]) => `${v} ${BLOCK[k] || k.replace(/_/g, ' ')}`).join(', ')}` : ''}</span>
      </div>

      <div className="mt-4"><SegTabs value={filter} onChange={setFilter} items={FILTERS.map(([k, l]) => [k, l, count(k)])} /></div>
      <div className="-mx-4 -mb-4 mt-3 overflow-x-auto border-t md:-mx-5 md:-mb-5">
        <table className="w-full min-w-[720px] text-[13.5px]">
          <thead className="bg-tile/60 text-left text-[11.5px] font-semibold uppercase tracking-wide text-faint">
            <tr><th className="px-4 py-2.5">Patient</th><th className="px-3 py-2.5">Phone</th><th className="px-3 py-2.5">Type</th><th className="px-3 py-2.5">Status</th><th className="px-3 py-2.5 text-right">Calls</th><th className="px-3 py-2.5">Last / next</th></tr>
          </thead>
          <tbody>
            {rows.map((t) => (
              <tr key={t.id} className="border-b last:border-0">
                <td className="px-4 py-2.5"><div className="font-medium">{`${t.first_name} ${t.last_name || ''}`.trim()}</div>{t.pms_ref && <div className="text-xs text-muted-foreground">Chart {t.pms_ref}</div>}</td>
                <td className="px-3 py-2.5 tabular">{fmtPhone(t.phone)}</td>
                <td className="px-3 py-2.5 text-muted-foreground">{TYPE[t.campaign] || t.campaign}</td>
                <td className="px-3 py-2.5">
                  <Pill tone={TARGET_TONE[t.status] || 'grey'} dot>{t.status === 'queued' && t.attempts ? 'Will retry' : (TARGET[t.status] || t.status)}</Pill>
                  {t.block_reason ? <div className="mt-0.5 text-xs text-muted-foreground">{BLOCK[t.block_reason] || t.block_reason}</div>
                    : t.status === 'queued' && t.last_result ? <div className="mt-0.5 text-xs text-muted-foreground">{TARGET[t.last_result] || t.last_result.replace(/_/g, ' ')} last time</div> : null}
                </td>
                <td className="px-3 py-2.5 text-right tabular">{t.attempts}</td>
                <td className="px-3 py-2.5 text-xs text-muted-foreground">{[t.last_attempt_at ? `last ${fmtWhen(t.last_attempt_at)}` : '', t.status === 'queued' && t.attempts && t.next_attempt_at ? `next ${fmtWhen(t.next_attempt_at)}` : ''].filter(Boolean).join(' · ') || '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!rows.length && <Empty title="Nobody in this list" />}
      </div>
    </Card>
  );
}
