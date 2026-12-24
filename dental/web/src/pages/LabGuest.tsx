import * as React from 'react';
import { ToastProvider, useToast } from '@/components/toast';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, PageHead } from '@/components/dash';
import { Pill } from '@/components/bits';
import { CaseFacts, FileList, Messages, useFresh } from '@/components/lab';
import { ApiError } from '@/lib/api';
import { IDLE_MS } from '@/lib/auth';
import { guestApi, LAB_STATUS, labError, type GuestCase, type LabStatus } from '@/lib/lab-api';

/**
 * What the outside lab sees at /app/lab-case#<token>. No account: the link plus the code the office gave them.
 * The token stays after the # so it never reaches a server log. The session ends with the tab, or after 15 idle minutes.
 */
const KEY = 'lab_session';
const token = () => location.hash.slice(1);
/** Kept with the token it belongs to, so opening a second case in the same tab asks for its own code. */
const saved = () => { try { const s = JSON.parse(sessionStorage.getItem(KEY) || 'null'); return s?.token === token() ? (s.session as string) : null; } catch { return null; } };

export function LabGuest() {
  const [link, setLink] = React.useState(token);
  const [session, setSession] = React.useState(saved);
  const [closed, setClosed] = React.useState(false);
  const leave = React.useCallback(() => { sessionStorage.removeItem(KEY); setSession(null); }, []);
  React.useEffect(() => { document.title = 'Lab case · Svaraa'; const on = () => { setLink(token()); setClosed(false); setSession(saved()); }; addEventListener('hashchange', on); return () => removeEventListener('hashchange', on); }, []);
  React.useEffect(() => {
    let last = Date.now();
    // Checked before the clock restarts, so waking a computer that slept does not keep the case open.
    const on = () => { if (Date.now() - last > IDLE_MS) leave(); last = Date.now(); };
    const evs = ['pointerdown', 'keydown', 'scroll', 'mousemove', 'touchstart'];
    evs.forEach((e) => addEventListener(e, on, { passive: true, capture: true }));
    const t = setInterval(() => { if (Date.now() - last > IDLE_MS) leave(); }, 30000);
    return () => { clearInterval(t); evs.forEach((e) => removeEventListener(e, on, { capture: true })); };
  }, [leave]);
  return (
    <ToastProvider>
      <main className="min-h-full bg-ground">
        {closed || !link ? <Note title="This link is not active">Ask the dental office to send you a new one.</Note>
          : session ? <Case session={session} onEnd={leave} onClosed={() => { leave(); setClosed(true); }} />
            : <CodeForm key={link} onOpen={(s) => { sessionStorage.setItem(KEY, JSON.stringify({ token: token(), session: s })); setSession(s); }} onClosed={() => setClosed(true)} />}
      </main>
    </ToastProvider>
  );
}

const Note = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <div className="mx-auto max-w-[420px] px-4 pt-[18vh]"><Card><h1 className="text-[18px] font-bold tracking-tight">{title}</h1><div className="mt-1 text-[14px] text-muted-foreground">{children}</div></Card></div>
);

function CodeForm({ onOpen, onClosed }: { onOpen: (s: string) => void; onClosed: () => void }) {
  const [code, setCode] = React.useState('');
  const [err, setErr] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [locked, setLocked] = React.useState(false);
  const go = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setErr('');
    try { onOpen(await guestApi.open(token(), code)); return; }
    catch (x) {
      const st = x instanceof ApiError ? x.status : 0; const left = (x instanceof ApiError ? x.body as { left?: number } : null)?.left;
      if (st === 410) return onClosed();
      if (st === 423) setLocked(true);
      else setErr(st === 401 ? `That code is not right. ${left} ${left === 1 ? 'try' : 'tries'} left.` : 'Could not open the case. Try again.');
    }
    setBusy(false); setCode('');
  };
  if (locked) return <Note title="This link is locked">Too many wrong codes. Ask the dental office for a new link.</Note>;
  return (
    <Note title="Open your lab case">
      <p>Enter the 6-digit code the dental office gave you.</p>
      <form onSubmit={go} className="mt-4 space-y-3">
        <Input autoFocus inputMode="numeric" autoComplete="one-time-code" aria-label="6-digit code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} className="h-12 text-center text-[22px] tracking-[0.3em] text-foreground tabular" />
        {err && <p role="alert" className="text-[13px] text-red">{err}</p>}
        <Button type="submit" className="w-full" disabled={code.length !== 6 || busy}>Open</Button>
      </form>
    </Note>
  );
}

const SET_LABEL: Partial<Record<LabStatus, string>> = { in_progress: "We're working on it", shipped: "It's on its way back" };

function Case({ session, onEnd, onClosed }: { session: string; onEnd: () => void; onClosed: () => void }) {
  const toast = useToast();
  const [d, setD] = React.useState<GuestCase | null>(null);
  const failed = (e: unknown) => {
    const st = e instanceof ApiError ? e.status : 0;
    if (st === 410) onClosed(); else if (st === 401) onEnd(); else toast(labError(e), { error: true });
  };
  const [stuck, setStuck] = React.useState(false);
  const load = React.useCallback(() => guestApi.get(session).then((x) => { setD(x); setStuck(false); }).catch((e) => { setStuck(true); failed(e); }), [session]);
  React.useEffect(() => { load(); }, [load]);
  useFresh(session, d?.case.updated_at, () => guestApi.version(session), load);
  if (!d) return stuck ? <Note title="Could not load the case"><Button variant="outline" size="sm" className="mt-3" onClick={() => { setStuck(false); load(); }}>Try again</Button></Note> : null;
  const c = d.case;
  return (
    <div className="mx-auto max-w-[1100px] space-y-4 px-4 py-6 md:px-8">
      <div className="flex items-center gap-3 text-[13px] text-muted-foreground"><span className="min-w-0 flex-1 truncate">Lab case from <b className="text-foreground">{d.office.name}</b></span><Button variant="ghost" size="sm" onClick={onEnd}>Close case</Button></div>
      <PageHead title={c.patient_name} sub={`${c.item}${c.teeth ? `, ${c.teeth}` : ''}`} tag={<><Pill tone={LAB_STATUS[c.status].tone}>{LAB_STATUS[c.status].label}</Pill>{c.sample && <Pill outline>Sample patient</Pill>}</>}>
        {d.can_set.map((s) => <Button key={s} size="sm" variant="outline" onClick={() => guestApi.status(session, s).catch(failed).then(load)}>{SET_LABEL[s]}</Button>)}
      </PageHead>
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <div className="space-y-4">
          <Card title="Case"><CaseFacts c={c} /></Card>
          <Card title="Files"><FileList files={d.files} getUrl={(f) => guestApi.fileUrl(session, f)} empty="The office has not attached any files." /></Card>
        </div>
        <Card title="Messages"><Messages messages={d.messages} mine="lab" names={{ office: d.office.name, lab: c.lab_name }} placeholder={`Message ${d.office.name}`}
          onSend={async (text) => { await guestApi.message(session, text); await load(); }} /></Card>
      </div>
    </div>
  );
}
