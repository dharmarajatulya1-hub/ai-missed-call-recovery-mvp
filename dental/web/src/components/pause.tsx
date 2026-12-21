import * as React from 'react';
import { AlertTriangle, PhoneForwarded, PhoneIncoming } from 'lucide-react';
import { useApp } from '@/lib/store';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Card } from '@/components/dash';
import { useToast } from '@/components/toast';
import { fmtPhone, fmtWhen } from '@/lib/format';
import { pauseError, safetyApi, type PauseLength } from '@/lib/safety-api';
import { cn } from '@/lib/utils';

const LENGTHS: [PauseLength, string, string][] = [
  ['1h', 'For 1 hour', 'It comes back on by itself.'], ['today', 'For the rest of today', 'It comes back on at midnight.'], ['until_resumed', 'Until we turn it back on', 'You have to turn it back on.']
];
const untilText = (iso: string | null) => (iso ? `until ${fmtWhen(iso)}` : 'until someone turns it back on');

function useResume() {
  const { office, reloadPause, aiName } = useApp();
  const toast = useToast();
  const [busy, setBusy] = React.useState(false);
  const resume = async () => {
    setBusy(true);
    try { await safetyApi.setPause(office.id, { paused: false }); toast(`${aiName} is answering calls again`); }
    catch (e) { toast(pauseError(e), { error: true }); }
    finally { await reloadPause(); setBusy(false); }
  };
  return { busy, resume };
}

/** Across every page while calls are going to the team, so nobody forgets. */
export function PauseBanner() {
  const { pause, aiName } = useApp();
  const { busy, resume } = useResume();
  if (!pause || (!pause.paused && !pause.unsure)) return null;
  return (
    <div role="status" className="flex flex-none flex-wrap items-center gap-x-3 gap-y-1.5 border-b bg-amber-soft px-4 py-2 text-[13.5px] md:px-6">
      {pause.unsure ? <AlertTriangle className="size-4 flex-none text-amber" /> : <PhoneForwarded className="size-4 flex-none text-amber" />}
      <span className="min-w-0 flex-1">{pause.unsure
        ? <><b>We can't confirm who is answering your calls.</b> We check again every 5 minutes and Svaraa has been told. Call your line to be sure.</>
        : <><b>{aiName} is paused.</b> Calls ring {fmtPhone(pause.number) || 'your team'} {untilText(pause.until)}.</>}</span>
      {pause.can_change && <Button size="sm" variant="outline" onClick={resume} disabled={busy}>{busy ? 'Turning on…' : `Turn ${aiName} back on`}</Button>}
    </div>
  );
}

/** On the AI voice agent page. Hidden until Svaraa has set it up for this office. */
export function PauseCard() {
  const { office, pause, reloadPause, aiName, me } = useApp();
  const toast = useToast();
  const { busy: resuming, resume } = useResume();
  const [open, setOpen] = React.useState(false);
  const [length, setLength] = React.useState<PauseLength>('1h');
  const [number, setNumber] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  if (!pause) return null;
  if (!pause.available && !pause.paused) {
    return me.is_admin ? <Card className="mt-4" title={`Pause ${aiName}`} sub="Not set up for this office. Turn it on in Settings, under “Who picks up when a caller needs a person?”. Only Svaraa admins see this note."><span /></Card> : null;
  }
  const start = () => { setNumber(pause.number || ''); setLength(pause.timers ? '1h' : 'until_resumed'); setOpen(true); };
  const go = async () => {
    setBusy(true);
    try {
      const r = await safetyApi.setPause(office.id, { paused: true, duration: length, ...(pause.can_change_number ? { number } : {}) });
      toast(`${aiName} is paused. Calls ring ${fmtPhone(r.number)}.`); setOpen(false);
    } catch (e) { toast(pauseError(e), { error: true }); }
    finally { await reloadPause(); setBusy(false); }
  };
  return (
    <Card className="mt-4" title={pause.paused ? `${aiName} is paused` : 'Take the calls back'}
      sub={pause.paused ? `Calls ring ${fmtPhone(pause.number)} ${untilText(pause.until)}.${pause.by ? ` Paused by ${pause.by}.` : ''}`
        : `Pause ${aiName} and calls ring your team instead. Use it for a staff meeting, a problem, or when you want to answer yourselves.`}
      action={!pause.can_change ? undefined : pause.paused || pause.unsure
        ? <Button size="sm" onClick={resume} disabled={resuming}><PhoneIncoming /> {resuming ? 'Turning on…' : `Turn ${aiName} back on`}</Button>
        : <Button size="sm" variant="outline" onClick={start}><PhoneForwarded /> Pause {aiName}</Button>}>
      <p className="text-[13px] text-muted-foreground">{pause.can_change ? 'If nobody picks up within 25 seconds, the caller hears that you will call back, and the call waits for you in Calls.' : 'Your role can see this but not change it.'}</p>
      <Dialog open={open} onOpenChange={(o) => !busy && setOpen(o)}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>Pause {aiName}?</DialogTitle><DialogDescription>New calls ring your team. A call {aiName} is already on carries on.</DialogDescription></DialogHeader>
          <div className="space-y-2" role="radiogroup" aria-label="How long">
            {LENGTHS.filter(([k]) => pause.timers || k === 'until_resumed').map(([k, label, hint]) => (
              <label key={k} className={cn('flex cursor-pointer items-start gap-3 rounded-lg border p-3', length === k && 'border-brand bg-brand-soft/50')}>
                <input type="radio" name="pause-length" className="mt-1 accent-[var(--brand)]" checked={length === k} onChange={() => setLength(k)} />
                <span><span className="block text-[14px] font-medium">{label}</span><span className="block text-xs text-muted-foreground">{hint}</span></span>
              </label>
            ))}
          </div>
          <label className="block"><span className="mb-1 block text-[12.5px] text-muted-foreground">Ring this phone</span>
            <Input type="tel" value={pause.can_change_number ? number : fmtPhone(pause.number)} disabled={!pause.can_change_number} onChange={(e) => setNumber(e.target.value)} placeholder="(555) 555-0101" />
            <span className="mt-1 block text-xs text-muted-foreground">Use a phone someone is near now, not {aiName}'s own number.</span></label>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setOpen(false)} disabled={busy}>Cancel</Button>
            <Button onClick={go} disabled={busy || !(pause.can_change_number ? number.trim() : pause.number)}>{busy ? 'Pausing…' : `Pause ${aiName}`}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
