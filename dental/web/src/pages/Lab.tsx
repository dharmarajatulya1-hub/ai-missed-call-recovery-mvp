import * as React from 'react';
import { ArrowLeft, Copy, FlaskConical, Mail, Paperclip, Pencil, Plus } from 'lucide-react';
import { useApp, type View } from '@/lib/store';
import { useToast } from '@/components/toast';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Skeleton } from '@/components/ui/skeleton';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Card, PageHead, SegTabs } from '@/components/dash';
import { Empty, Pill } from '@/components/bits';
import { CaseFacts, FileList, Messages, useFresh } from '@/components/lab';
import { ago } from '@/lib/format';
import { dueText, FILE_MAX, isFinished, LAB_STATUS, labApi, labError, type LabCase, type LabDetail, type LabFields, type LabFile, type LabStatus } from '@/lib/lab-api';

type Go = (v: View, id?: string | null) => void;
const ITEMS = ['Crown', 'Bridge', 'Veneer', 'Implant crown', 'Inlay or onlay', 'Denture', 'Partial denture', 'Night guard', 'Aligner or retainer'];
const BLANK: LabFields = { patient_name: '', lab_name: '', lab_email: '', lab_phone: '', item: '', teeth: '', shade: '', instructions: '', due_date: '' };

export function LabPage({ id, go }: { id: string | null; go: Go }) {
  return id ? <CasePage key={id} id={id} go={go} /> : <CaseList go={go} />;
}

const SamplesOnly = () => (
  <p className="rounded-xl border border-amber/30 bg-amber-soft px-4 py-2.5 text-[13px] text-amber">Sample patients only for now. Don't add a real patient's name, chart or X-ray until your privacy agreements are signed.</p>
);

function CaseList({ go }: { go: Go }) {
  const { office } = useApp();
  const [data, setData] = React.useState<{ cases: LabCase[]; samples_only: boolean } | null>(null);
  const [err, setErr] = React.useState(false);
  const [tab, setTab] = React.useState<'open' | 'attention' | 'finished'>('open');
  const [adding, setAdding] = React.useState(false);
  React.useEffect(() => {
    let live = true; setData(null); setErr(false);
    labApi.list(office.id).then((d) => live && setData(d)).catch(() => live && setErr(true));
    return () => { live = false; };
  }, [office.id]);
  if (err) return <div className="p-8"><Empty title="Could not load lab cases">Reload the page to try again.</Empty></div>;
  if (!data) return <div className="mx-auto max-w-[1400px] space-y-4 px-4 py-6 md:px-8"><Skeleton className="h-12 w-60" /><Skeleton className="h-72 w-full" /></div>;

  const groups = {
    open: data.cases.filter((c) => !isFinished(c.status)),
    attention: data.cases.filter((c) => c.unread || c.late),
    finished: data.cases.filter((c) => isFinished(c.status))
  };
  const rows = [...groups[tab]].sort((a, b) => tab === 'finished' ? b.updated_at.localeCompare(a.updated_at) : (a.due_date || '9999').localeCompare(b.due_date || '9999') || a.created_at.localeCompare(b.created_at));
  return (
    <div className="mx-auto max-w-[1400px] space-y-4 px-4 py-6 md:px-8">
      <PageHead icon={<FlaskConical />} title="Lab" sub="Work you send to an outside dental lab, with the files and messages in one place.">
        <Button size="sm" onClick={() => setAdding(true)}><Plus /> New case</Button>
      </PageHead>
      {data.samples_only && <SamplesOnly />}
      {data.cases.length > 0 && <div className="w-fit max-w-full"><SegTabs value={tab} onChange={setTab} items={[['open', 'Open', groups.open.length], ['attention', 'Needs a look', groups.attention.length], ['finished', 'Finished', groups.finished.length]]} /></div>}
      <Card>
        {!rows.length ? (
          <Empty icon={<FlaskConical className="size-5" />} title={!data.cases.length ? 'No lab cases yet' : tab === 'attention' ? 'Nothing needs a look' : tab === 'finished' ? 'No finished cases' : 'No open cases'}>
            {!data.cases.length ? 'Open a case, attach the files, then share it with your lab.' : tab === 'attention' ? 'Late cases and new messages from a lab show here.' : null}
          </Empty>
        ) : (
          <div className="-m-4 divide-y md:-m-5">
            {rows.map((c) => (
              <button key={c.id} onClick={() => go('lab', c.id)} className="flex w-full items-center gap-4 px-4 py-3 text-left first:rounded-t-xl last:rounded-b-xl hover:bg-accent md:px-5">
                <div className="min-w-0 flex-1">
                  <div className="truncate font-semibold">{c.patient_name} <span className="font-normal text-muted-foreground">· {c.item}{c.teeth && `, ${c.teeth}`}</span></div>
                  <div className="truncate text-[13px] text-muted-foreground">{c.lab_name}</div>
                  <div className="mt-1 flex flex-wrap gap-1.5 sm:hidden"><Pill tone={LAB_STATUS[c.status].tone}>{LAB_STATUS[c.status].label}</Pill>{c.unread && <Pill tone="amber" dot>New message</Pill>}</div>
                </div>
                {c.unread && <Pill tone="amber" dot className="hidden sm:inline-flex">New message</Pill>}
                <span className={c.late ? 'flex-none text-[13px] font-medium text-red tabular' : 'flex-none text-[13px] text-muted-foreground tabular'}>{c.late ? `Late, due ${dueText(c.due_date)}` : c.due_date ? `Due ${dueText(c.due_date)}` : 'No due date'}</span>
                <span className="hidden w-[150px] flex-none sm:block"><Pill tone={LAB_STATUS[c.status].tone}>{LAB_STATUS[c.status].label}</Pill></span>
              </button>
            ))}
          </div>
        )}
      </Card>
      {adding && <CaseForm title="New lab case" start={BLANK} samplesOnly={data.samples_only} labs={data.cases} onClose={() => setAdding(false)}
        onSave={async (f, sample) => { const r = await labApi.create(office.id, f, sample); go('lab', r.case.id); }} />}
    </div>
  );
}

function CaseForm({ title, start, samplesOnly, labs = [], onSave, onClose }: {
  title: string; start: LabFields; samplesOnly?: boolean; labs?: LabCase[]; onSave: (f: LabFields, sample: boolean) => Promise<void>; onClose: () => void;
}) {
  const [f, setF] = React.useState<LabFields>(start);
  const [sample, setSample] = React.useState(false);
  const [err, setErr] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const known = [...new Map([...labs].sort((a, b) => a.created_at.localeCompare(b.created_at)).map((c) => [c.lab_name, c])).values()];
  const set = (k: keyof LabFields) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  // Picking a lab used before fills in its email and phone. Changing to another lab takes them out again, so nothing goes to the wrong one.
  const setLab = (e: { target: { value: string } }) => {
    const l = known.find((c) => c.lab_name === e.target.value);
    setF((x) => {
      const was = known.find((c) => c.lab_name === x.lab_name);
      const contacts = l ? { lab_email: l.lab_email, lab_phone: l.lab_phone }
        : was ? { lab_email: x.lab_email === was.lab_email ? '' : x.lab_email, lab_phone: x.lab_phone === was.lab_phone ? '' : x.lab_phone } : {};
      return { ...x, lab_name: e.target.value, ...contacts };
    });
  };
  const askSample = !!samplesOnly && (!start.patient_name || f.patient_name.trim() !== start.patient_name);
  const field = (k: keyof LabFields, label: string, props: React.ComponentProps<typeof Input> = {}) => (
    <label className="block space-y-1.5 text-[13px]"><span className="text-muted-foreground">{label}</span><Input value={f[k]} onChange={set(k)} {...props} /></label>
  );
  const save = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setErr('');
    try { await onSave(f, sample); onClose(); } catch (x) { setErr(labError(x)); setBusy(false); }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription>The lab sees the patient's name, the work and the instructions once you share the case.</DialogDescription></DialogHeader>
        <form onSubmit={save} className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            {field('patient_name', 'Patient', { required: true, maxLength: 80, autoComplete: 'off' })}
            {field('item', 'What to make', { required: true, maxLength: 60, list: 'lab-items', placeholder: 'Crown' })}
            {field('teeth', 'Teeth', { maxLength: 60, placeholder: '#14' })}
            {field('shade', 'Shade', { maxLength: 30, placeholder: 'A2' })}
            {field('lab_name', 'Lab', { required: true, maxLength: 80, list: 'lab-names', onChange: setLab })}
            {field('due_date', 'Due back', { type: 'date' })}
            {field('lab_email', 'Lab email (optional)', { type: 'email', maxLength: 120, autoComplete: 'off' })}
            {field('lab_phone', 'Lab phone (optional)', { type: 'tel', maxLength: 30, autoComplete: 'off' })}
          </div>
          <datalist id="lab-items">{ITEMS.map((x) => <option key={x} value={x} />)}</datalist>
          <datalist id="lab-names">{known.map((c) => <option key={c.lab_name} value={c.lab_name} />)}</datalist>
          <label className="block space-y-1.5 text-[13px]"><span className="text-muted-foreground">Instructions for the lab</span><Textarea rows={4} maxLength={2000} value={f.instructions} onChange={set('instructions')} /></label>
          {askSample && <label className="flex items-start gap-2 text-[13.5px]"><Checkbox className="mt-0.5" checked={sample} onCheckedChange={(v) => setSample(v === true)} /><span>This is a sample patient, not a real person.</span></label>}
          {err && <p role="alert" className="text-[13px] text-red">{err}</p>}
          <DialogFooter><Button type="button" variant="outline" onClick={onClose}>Cancel</Button><Button type="submit" disabled={busy || (askSample && !sample)}>Save</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function CasePage({ id, go }: { id: string; go: Go }) {
  const { office } = useApp();
  const toast = useToast();
  const ref = { office_id: office.id, id };
  const [d, setD] = React.useState<LabDetail | null>(null);
  const [gone, setGone] = React.useState(false);
  const [failed, setFailed] = React.useState(false);
  const [editing, setEditing] = React.useState(false);
  const [removing, setRemoving] = React.useState<LabFile | null>(null);
  const [uploading, setUploading] = React.useState(false);
  const picker = React.useRef<HTMLInputElement>(null);
  const load = React.useCallback(() => labApi.get(ref).then((x) => { setD(x); setFailed(false); }).catch((e) => { setFailed(true); if (e?.status === 404 || e?.status === 403) setGone(true); else toast(labError(e), { error: true }); }), [office.id, id]);
  React.useEffect(() => { setD(null); setGone(false); setFailed(false); load(); }, [load]);
  useFresh(gone ? null : id, d?.case.updated_at, () => labApi.version(ref), load);

  const back = <Button variant="ghost" size="sm" className="-ml-2 text-muted-foreground" onClick={() => go('lab')}><ArrowLeft /> All cases</Button>;
  if (gone) return <div className="mx-auto max-w-[1400px] px-4 py-6 md:px-8">{back}<Card className="mt-3"><Empty title="This case is not in this office">It may belong to another location.</Empty></Card></div>;
  if (!d && failed) return <div className="mx-auto max-w-[1400px] px-4 py-6 md:px-8">{back}<Card className="mt-3"><Empty title="Could not load this case"><Button variant="outline" size="sm" className="mt-2" onClick={() => { setFailed(false); load(); }}>Try again</Button></Empty></Card></div>;
  if (!d) return <div className="mx-auto max-w-[1400px] space-y-4 px-4 py-6 md:px-8">{back}<Skeleton className="h-12 w-60" /><Skeleton className="h-72 w-full" /></div>;
  const c = d.case;
  // Shows the change at once, then reloads: a message from the lab may have come in meanwhile. updated_at stays as it was until
  // that reload, so if it fails the next check still sees something new.
  const setCase = (next: LabCase) => { setD((x) => (x ? { ...x, case: { ...next, updated_at: x.case.updated_at } } : x)); load(); };
  const tryIt = (p: Promise<unknown>) => p.catch((e) => toast(labError(e), { error: true }));

  const upload = async (list: FileList | null) => {
    if (!list?.length) return;
    setUploading(true);
    for (const file of Array.from(list)) {
      if (file.size > FILE_MAX) { toast(`${file.name} is over 4 MB.`, { error: true }); continue; }
      await tryIt(labApi.addFile(ref, file));
    }
    if (picker.current) picker.current.value = '';
    await load(); setUploading(false);
  };

  return (
    <div className="mx-auto max-w-[1400px] space-y-4 px-4 py-6 md:px-8">
      <div>{back}</div>
      <PageHead title={c.patient_name} sub={`${c.item}${c.teeth ? `, ${c.teeth}` : ''} · ${c.lab_name}`} tag={<>{c.sample && <Pill outline>Sample patient</Pill>}{c.late && <Pill tone="red">Late</Pill>}</>}>
        <Select value={c.status} onValueChange={(v) => tryIt(labApi.status(ref, v as LabStatus).then((r) => setCase(r.case)))}>
          <SelectTrigger size="sm" className="min-w-[190px] bg-surface" aria-label="Status"><SelectValue /></SelectTrigger>
          <SelectContent>{(Object.keys(LAB_STATUS) as LabStatus[]).map((s) => <SelectItem key={s} value={s}>{LAB_STATUS[s].label}</SelectItem>)}</SelectContent>
        </Select>
      </PageHead>
      {d.samples_only && <SamplesOnly />}
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <div className="space-y-4">
          <Card title="Case" action={<Button variant="ghost" size="sm" onClick={() => setEditing(true)}><Pencil /> Edit</Button>}>
            <CaseFacts c={c}>{[['Lab', <span className="break-words" key="l">{[c.lab_name, c.lab_phone, c.lab_email].filter(Boolean).join(' · ')}</span>]]}</CaseFacts>
          </Card>
          <Card title="Files" sub="Patient chart, X-rays or photos. PDF, JPG or PNG, up to 4 MB each. The lab sees all of them once you share."
            action={<Button variant="outline" size="sm" disabled={uploading} onClick={() => picker.current?.click()}><Paperclip /> {uploading ? 'Adding…' : 'Attach'}</Button>}>
            <input ref={picker} type="file" multiple hidden accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png" onChange={(e) => upload(e.target.files)} />
            <FileList files={d.files} getUrl={(f) => labApi.fileUrl(ref, f)} onRemove={setRemoving} empty="No files yet." />
          </Card>
        </div>
        <div className="space-y-4">
          <ShareCard c={c} onCase={setCase} />
          <Card title="Messages">
            <Messages messages={d.messages} mine="office" names={{ office: 'Office', lab: c.lab_name }} placeholder={`Message ${c.lab_name}`}
              onSend={async (text) => { await labApi.message(ref, text); await load(); }} />
            {!c.share.on && !isFinished(c.status) && <p className="mt-3 text-[12.5px] text-muted-foreground">The lab can read and answer after you share the case.</p>}
          </Card>
        </div>
      </div>
      {editing && <CaseForm title="Edit case" start={Object.fromEntries(Object.keys(BLANK).map((k) => [k, c[k as keyof LabFields] || ''])) as LabFields} samplesOnly={d.samples_only} labs={[c]} onClose={() => setEditing(false)}
        onSave={async (f, sample) => { const r = await labApi.save(ref, f, sample); setCase(r.case); if (r.link_ended) toast(`The old lab's link is off. Make a new one for ${r.case.lab_name}.`); }} />}
      <Dialog open={!!removing} onOpenChange={(o) => !o && setRemoving(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>Remove this file?</DialogTitle><DialogDescription>{removing?.name} disappears for you and the lab. You can't bring it back.</DialogDescription></DialogHeader>
          <DialogFooter><Button variant="outline" onClick={() => setRemoving(null)}>Keep it</Button>
            <Button variant="destructive" onClick={() => { const f = removing!; setRemoving(null); tryIt(labApi.removeFile(ref, f.id).then(load)); }}>Remove</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function ShareCard({ c, onCase }: { c: LabCase; onCase: (c: LabCase) => void }) {
  const { office } = useApp();
  const toast = useToast();
  const [made, setMade] = React.useState<{ link: string; code: string } | null>(null);
  const [replacing, setReplacing] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const make = async () => {
    setReplacing(false); setBusy(true);
    try { const r = await labApi.share(c); onCase(r.case); setMade({ link: `${location.origin}/app/lab-case#${r.token}`, code: r.code }); }
    catch (e) { toast(labError(e), { error: true }); }
    setBusy(false);
  };
  const stop = () => labApi.stopShare(c).then((r) => { onCase(r.case); toast('Link turned off'); }).catch((e) => toast(labError(e), { error: true }));
  const copy = (text: string, what: string) => navigator.clipboard.writeText(text).then(() => toast(`${what} copied`), () => toast('Select the text and copy it', { error: true }));
  // Opens the office's own mail app. Nothing about the patient, and the code goes separately.
  const mail = (link: string) => `mailto:${encodeURIComponent(c.lab_email)}?subject=${encodeURIComponent(`Lab case from ${office.name}`)}&body=${encodeURIComponent(`Hello,\n\nWe have a lab case for you. Open it here:\n${link}\n\nYou will need a 6-digit code. We will give it to you by phone.\n\n${office.name}`)}`;
  const s = c.share;
  return (
    <Card title="Share with the lab" sub={isFinished(c.status) ? 'This case is finished, so its link is off.'
      : s.locked ? 'Locked after five wrong codes. Make a new link for the lab.'
      : s.on ? (s.opened_at ? `The lab opened it ${ago(s.opened_at)}.` : 'The lab has not opened it yet.') + ` The link works until ${new Date(s.expires_at!).toLocaleDateString([], { month: 'short', day: 'numeric' })}.`
        : s.made ? 'The link is off or has expired.' : 'The lab gets a private link and a 6-digit code. No account needed.'}>
      {!isFinished(c.status) && (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant={s.on && !s.locked ? 'outline' : 'default'} disabled={busy} onClick={() => (s.on && !s.locked ? setReplacing(true) : make())}>{s.on ? 'Make a new link' : 'Make a link'}</Button>
          {s.on && <Button size="sm" variant="ghost" onClick={stop}>Turn off</Button>}
        </div>
      )}
      <Dialog open={replacing} onOpenChange={setReplacing}>
        <DialogContent>
          <DialogHeader><DialogTitle>Make a new link?</DialogTitle><DialogDescription>The link the lab has now stops working right away. You'll need to send the new one.</DialogDescription></DialogHeader>
          <DialogFooter><Button variant="outline" onClick={() => setReplacing(false)}>Cancel</Button><Button onClick={make}>Make a new link</Button></DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={!!made} onOpenChange={(o) => !o && setMade(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>Send this to {c.lab_name}</DialogTitle><DialogDescription>Send the link, then give the code by phone. Both are shown only once. If you lose them, make a new link.</DialogDescription></DialogHeader>
          {made && (
            <div className="min-w-0 space-y-4">
              <div className="space-y-1.5 text-[13px]"><span className="text-muted-foreground">Link</span>
                <span className="flex gap-2"><Input aria-label="Link" readOnly value={made.link} onFocus={(e) => e.target.select()} /><Button type="button" variant="outline" onClick={() => copy(made.link, 'Link')}><Copy /> Copy</Button></span></div>
              <div className="text-[13px]"><span className="text-muted-foreground">Code</span><div className="mt-1 text-[28px] font-bold tracking-[0.2em] tabular">{made.code}</div></div>
              <DialogFooter><Button asChild variant="outline"><a href={mail(made.link)}><Mail /> Email the link</a></Button><Button onClick={() => setMade(null)}>Done</Button></DialogFooter>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </Card>
  );
}
