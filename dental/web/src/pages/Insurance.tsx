import * as React from 'react';
import { AlertTriangle, CheckCircle2, PhoneCall, ShieldAlert, ShieldCheck } from 'lucide-react';
import { api, type Sheet, type SheetRow } from '@/lib/api';
import { useApp } from '@/lib/store';
import { useToast } from '@/components/toast';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Sheet as Drawer, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Empty, KV, Pill, Section } from '@/components/bits';
import { ago, dayLabel, fmtTime, money, type Tone } from '@/lib/format';

const TONE_TEXT: Record<Tone, string> = { green: 'text-green', amber: 'text-amber', red: 'text-red', blue: 'text-blue', grey: 'text-muted-foreground' };
import { cn } from '@/lib/utils';
import { CheckPatient } from './CheckPatient';

const ST: Record<string, { label: string; tone: Tone; icon: React.ElementType }> = {
  green: { label: 'Ready', tone: 'green', icon: ShieldCheck },
  yellow: { label: 'Check before the visit', tone: 'amber', icon: AlertTriangle },
  red: { label: 'Fix now', tone: 'red', icon: ShieldAlert }
};
const REVIEW: Record<string, string> = { verified: 'Verified by staff', needs_attention: 'Needs attention', called_payer: 'Called the payer' };

export function InsurancePage() {
  const { office, me } = useApp();
  const [checking, setChecking] = React.useState(false);
  const [data, setData] = React.useState<{ enabled: boolean; sheets: SheetRow[] } | null>(null);
  const [err, setErr] = React.useState(false);
  const [open, setOpen] = React.useState<string | null>(null);
  const [sandboxing, setSandboxing] = React.useState(false);
  const toast = useToast();
  const load = React.useCallback(() => api.verifications(office.id).then(setData).catch(() => setErr(true)), [office.id]);
  React.useEffect(() => { setData(null); setErr(false); load(); }, [load]);

  if (err) return <div className="p-8"><Empty title="Could not load insurance checks" /></div>;
  if (!data) return <div className="mx-auto max-w-[1000px] space-y-3 px-4 py-6 md:px-8"><Skeleton className="h-8 w-48" /><Skeleton className="h-16 w-full" /><Skeleton className="h-60 w-full" /></div>;
  // The test office has no practice system, so nightly checks are off, but its Stedi test tools still work (as in classic).
  const testTools = !!(office.verify_try && me.try_options) || !!office.verify_sandbox;
  const runSandbox = async () => {
    setSandboxing(true);
    try {
      const { summary: s } = await api.sandboxCheck(office.id);
      toast(s.failed ? `${s.checked} of 5 test checks came back; ${s.failed} failed` : `Ran ${s.checked} test checks`);
      load();
    } catch (e) { toast(`Could not run the sandbox check (${(e as Error).message})`, { error: true }); }
    setSandboxing(false);
  };
  if (!data.enabled && !testTools) return (
    <div className="mx-auto max-w-[1000px] px-4 py-6 md:px-8"><h1 className="text-[20px] font-bold tracking-tight">Insurance</h1>
      <Empty title="Insurance checks are not turned on for this office">Svaraa checks coverage for tomorrow's patients each evening. Ask your Svaraa contact to turn it on.</Empty></div>
  );
  const counts = { green: 0, yellow: 0, red: 0 } as Record<string, number>;
  for (const s of data.sheets) counts[s.status] = (counts[s.status] || 0) + 1;
  const days = [...new Set(data.sheets.map((s) => s.visit_date))].sort();

  return (
    <div className="mx-auto max-w-[1000px] px-4 py-6 md:px-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div><h1 className="text-[20px] font-bold tracking-tight">Insurance</h1>
          <p className="mt-0.5 text-muted-foreground">{data.enabled ? 'Coverage checked automatically for the next week of visits.'
            : 'Test office: no practice system is connected, so nightly checks are off. Try the Stedi test patients (fictional people) here.'}</p></div>
        <div className="flex flex-wrap gap-2">
          {office.verify_sandbox && <Button variant="outline" size="sm" disabled={sandboxing} onClick={runSandbox}
            title="Svaraa admins, test office only: run the 5 Stedi test members with the Stedi test key">{sandboxing ? 'Checking…' : 'Run sandbox check'}</Button>}
          {office.verify_try && me.try_options && <Button variant="outline" size="sm" onClick={() => setChecking(true)}>Check a patient now</Button>}
        </div>
      </div>
      <div className="mt-5 grid grid-cols-3 gap-3">
        {(['green', 'yellow', 'red'] as const).map((k) => { const I = ST[k].icon; return (
          <div key={k} className="rounded-xl p-4 shadow-surface">
            <div className={cn('flex items-center gap-1.5 text-[12.5px] font-medium', TONE_TEXT[ST[k].tone])}><I className="size-3.5" />{ST[k].label}</div>
            <div className="mt-1 text-[28px] font-bold leading-none tabular">{counts[k] || 0}</div>
          </div>
        ); })}
      </div>
      {!data.sheets.length && <Empty icon={<CheckCircle2 className="size-5" />} title="No visits to check this week" />}
      {days.map((d) => (
        <Section key={d} title={dayLabel(d + 'T12:00:00')}>
          <div className="divide-y overflow-hidden rounded-xl shadow-surface">
            {data.sheets.filter((s) => s.visit_date === d).sort((a, b) => (a.visit_start || '').localeCompare(b.visit_start || '')).map((s) => {
              const st = ST[s.status] || ST.yellow;
              const badge = s.review_status ? <Pill tone="grey">{REVIEW[s.review_status] || s.review_status}</Pill> : <Pill tone={st.tone} dot>{st.label}</Pill>;
              return (
                <button key={s.id} onClick={() => setOpen(s.id)} className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-accent">
                  <span className="w-16 flex-none text-[13px] text-muted-foreground tabular">{fmtTime(s.visit_start)}</span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-semibold">{s.patient_name || 'Patient'} <span className="font-normal text-muted-foreground">· {s.appointment_type || 'Visit'}</span></div>
                    <div className="truncate text-[13px] text-muted-foreground">{s.payer_name || 'No payer on file'}{s.reasons[0] && ` · ${s.reasons[0]}`}</div>
                    <div className="mt-1 sm:hidden">{badge}</div>
                  </div>
                  <div className="hidden flex-none sm:block">{badge}</div>
                </button>
              );
            })}
          </div>
        </Section>
      ))}
      <SheetDrawer id={open} onClose={() => setOpen(null)} onReviewed={load} />
      {office.verify_try && me.try_options && <CheckPatient open={checking} onOpenChange={setChecking} officeId={office.id} options={me.try_options}
        onDone={(id) => { load(); setChecking(false); setOpen(id); }} />}
    </div>
  );
}

function pct(v?: { value: number } | null) { return v?.value == null ? null : `${v.value}%`; }
function usd(v?: { value: number } | null) { return v?.value == null ? null : money(v.value); }

function SheetDrawer({ id, onClose, onReviewed }: { id: string | null; onClose: () => void; onReviewed: () => void }) {
  const { office } = useApp();
  const toast = useToast();
  const [s, setS] = React.useState<Sheet | null>(null);
  const [wide, setWide] = React.useState(() => matchMedia('(min-width: 768px)').matches);
  React.useEffect(() => { const m = matchMedia('(min-width: 768px)'); const on = () => setWide(m.matches); m.addEventListener('change', on); return () => m.removeEventListener('change', on); }, []);
  React.useEffect(() => { setS(null); if (id) api.sheet(office.id, id).then((r) => setS(r.sheet)).catch(() => toast('Could not load this check', { error: true })); }, [id]);
  const review = async (status: 'verified' | 'needs_attention' | 'called_payer') => {
    if (!id) return;
    try { const r = await api.review(office.id, id, status); setS((x) => (x ? { ...x, review: r.review } : x)); toast(REVIEW[status]); onReviewed(); }
    catch { toast('Could not save. Try again.', { error: true }); }
  };
  const st = s ? ST[s.status] || ST.yellow : null;
  const cov = s?.coverage || {};
  const covRows = (['preventive', 'diagnostic', 'basic', 'endo', 'perio', 'oral_surgery', 'major', 'ortho'] as const)
    .map((k) => [k.replace('_', ' '), pct(cov[k] as never)] as const).filter(([, v]) => v);
  return (
    <Drawer open={!!id} onOpenChange={(o) => !o && onClose()}>
      <SheetContent side={wide ? 'right' : 'bottom'} className={cn('overflow-y-auto', wide ? 'w-[460px] sm:max-w-[460px]' : 'max-h-[88vh] rounded-t-2xl')}>
        <SheetHeader>
          <SheetTitle>{s?.patient?.name || 'Insurance check'}</SheetTitle>
          <SheetDescription>{s ? `${s.appointment_type || 'Visit'} · ${dayLabel(s.visit_date + 'T12:00:00')} ${fmtTime(s.visit_start)}` : 'Loading…'}</SheetDescription>
        </SheetHeader>
        {!s ? <div className="space-y-3 p-4"><Skeleton className="h-6 w-40" /><Skeleton className="h-32 w-full" /></div> : (
          <div className="space-y-1 px-4 pb-6">
            <div className="flex flex-wrap items-center gap-2">{st && <Pill tone={st.tone} dot>{st.label}</Pill>}{s.review && <Pill tone="grey">{REVIEW[s.review.status]} · {s.review.by.split('@')[0]} {ago(s.review.at)}</Pill>}</div>
            {s.reasons.length > 0 && <ul className="mt-3 space-y-1.5 text-[13.5px]">{s.reasons.map((r) => <li key={r} className="flex gap-2"><AlertTriangle className="mt-0.5 size-4 flex-none text-amber" />{r}</li>)}</ul>}
            <Section title="Plan">
              <KV rows={[
                ['Payer', s.payer?.name || '—'],
                ['Status', s.plan?.status?.value || '—'],
                ['Member ID', s.subscriber?.member_id?.value || '—'],
                ['Plan', s.plan?.plan_name?.value || '—'],
                ['Checked', s.checked_at ? ago(s.checked_at) : '—']
              ]} />
            </Section>
            <Section title="This year">
              <KV rows={[
                ['Annual max', usd(s.money?.annual_max) || 'Not in the response'],
                ['Remaining', usd(s.money?.annual_max_remaining) || 'Not in the response'],
                ['Deductible', usd(s.money?.deductible) || 'Not in the response'],
                ['Ded. left', usd(s.money?.deductible_remaining) || 'Not in the response']
              ]} />
            </Section>
            <Section title="Coverage">
              {covRows.length ? <div className="grid grid-cols-2 gap-2">{covRows.map(([k, v]) => <div key={k} className="rounded-lg bg-tile px-3 py-2 text-[13px] capitalize"><span className="text-muted-foreground">{k}</span> <b className="float-right tabular">{v}</b></div>)}</div>
                : <p className="text-[13px] text-muted-foreground">{s.general_coinsurance?.value != null ? `Plan pays ${s.general_coinsurance.value}% in general. No category breakdown in the response.` : 'No coverage percentages in the response.'}</p>}
            </Section>
            {!!s.call_for?.length && (
              <Section title="Ask the payer about">
                <ul className="space-y-1.5 text-[13.5px]">{s.call_for.map((c) => <li key={c} className="flex gap-2"><PhoneCall className="mt-0.5 size-4 flex-none text-muted-foreground" />{c}</li>)}</ul>
              </Section>
            )}
            <div className="sticky bottom-0 -mx-4 mt-5 flex flex-wrap gap-2 border-t bg-background px-4 pt-3">
              <Button size="sm" onClick={() => review('verified')}><CheckCircle2 /> Mark verified</Button>
              <Button size="sm" variant="outline" onClick={() => review('called_payer')}><PhoneCall /> Called the payer</Button>
              <Button size="sm" variant="ghost" onClick={() => review('needs_attention')}>Needs attention</Button>
            </div>
          </div>
        )}
      </SheetContent>
    </Drawer>
  );
}
