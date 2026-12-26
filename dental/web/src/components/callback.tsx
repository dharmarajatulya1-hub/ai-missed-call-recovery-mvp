import * as React from 'react';
import { CalendarCheck, Copy, PhoneOff, UserCheck, Voicemail } from 'lucide-react';
import { api, type CallRow, type FollowUp } from '@/lib/api';
import { useApp } from '@/lib/store';
import { useToast } from '@/components/toast';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { callerName, fmtPhone, reasonText, STATUS } from '@/lib/format';

/** Everything the team can do to one call, with the same toasts and undo wherever it is done. */
export function useCallActions(reload: () => void = () => {}) {
  const { calls, patchCall } = useApp();
  const toast = useToast();
  const failed = () => toast('Could not save. Try again.', { error: true });
  const setStatus = async (id: string, s: FollowUp) => {
    const before = (calls.find((c) => c.id === id)?.follow_up_status || 'none') as FollowUp;
    patchCall(id, { follow_up_status: s });
    try {
      await api.followUp(id, s);
      toast(s === 'open' ? 'Reopened' : s === 'closed' ? 'Marked done' : `Marked ${STATUS[s].label.toLowerCase()}`, {
        undo: before === 'none' ? undefined : () => { patchCall(id, { follow_up_status: before }); api.followUp(id, before).then(reload).catch(() => toast('Could not undo', { error: true })); }
      });
      reload();
    } catch { patchCall(id, { follow_up_status: before }); failed(); }
  };
  const assign = async (id: string, to: 'me' | null | string) => {
    try { const r = await api.assign(id, to); patchCall(id, { assigned_to: r.assigned_to }); toast(!to ? 'Unassigned' : to === 'me' ? 'Assigned to you' : `Assigned to ${to.split('@')[0]}`); reload(); } catch { failed(); }
  };
  const logTry = async (id: string, result: 'reached' | 'no_answer' | 'voicemail') => {
    try {
      const r = await api.callback(id, result);
      patchCall(id, { callback_count: r.callback_count, last_callback_at: r.last_callback_at, last_callback_result: r.last_callback_result });
      if (result !== 'reached') { const still = calls.find((c) => c.id === id)?.follow_up_status === 'open' ? '. Still open.' : ''; toast((result === 'voicemail' ? 'Voicemail logged' : 'No answer logged') + still); };
      reload(); return true;
    } catch { failed(); return false; }
  };
  return { setStatus, assign, logTry };
}

/** Call someone back and say how it went, in one place. The dashboard dials nothing itself: the number opens your phone. */
export function CallbackDialog({ call, close, reload }: { call: CallRow; close: () => void; reload?: () => void }) {
  const toast = useToast();
  // A caller can ask to be reached on another number; only the full call has it.
  const [asked, setAsked] = React.useState<string | null | undefined>(undefined);
  React.useEffect(() => { let on = true; api.call(call.id).then((x) => on && setAsked([...x.requests, ...x.messages.filter((m) => !m.reason?.startsWith('text_'))].map((r) => r.callback_number).find(Boolean) || null)).catch(() => on && setAsked(null)); return () => { on = false; }; }, [call.id]);
  const number = asked || call.from_number; const other = asked && call.from_number && fmtPhone(asked) !== fmtPhone(call.from_number) ? call.from_number : null;
  const { setStatus, logTry } = useCallActions(reload);
  const [busy, setBusy] = React.useState(false);
  const run = (fn: () => Promise<unknown>) => async () => { setBusy(true); await fn(); setBusy(false); close(); };
  const copy = () => navigator.clipboard?.writeText(fmtPhone(number)).then(() => toast('Number copied'), () => toast('Select the number to copy it'));
  const Opt = ({ icon, label, onClick }: { icon: React.ReactNode; label: string; onClick: () => void }) =>
    <Button variant="outline" className="h-11 justify-start" disabled={busy} onClick={onClick}><span className="text-muted-foreground">{icon}</span>{label}</Button>;
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && close()}>
      <DialogContent className="sm:max-w-[480px]">
        <DialogHeader><DialogTitle>Call {callerName(call)}</DialogTitle><DialogDescription>{reasonText(call)}</DialogDescription></DialogHeader>
        {asked === undefined ? <div className="h-[42px]" aria-busy="true" /> : number ? <div><div className="flex items-center gap-2"><a href={`tel:${number}`} className="text-[28px] font-bold tracking-[-.02em] tabular hover:underline">{fmtPhone(number)}</a><Button variant="ghost" size="icon" aria-label="Copy number" onClick={copy}><Copy /></Button></div>{other && <p className="text-muted-foreground tabular">They asked for a call at this number. They called from {fmtPhone(other)}.</p>}</div>
          : <p className="text-muted-foreground">There is no phone number on this call.</p>}
        <div><h3 className="mb-2 font-medium">How did it go?</h3>
          <div className="grid gap-2 sm:grid-cols-2">
            <Opt icon={<CalendarCheck />} label="Booked a visit" onClick={run(async () => { if (await logTry(call.id, 'reached')) await setStatus(call.id, 'booked'); })} />
            <Opt icon={<UserCheck />} label="Reached, all done" onClick={run(async () => { if (await logTry(call.id, 'reached')) await setStatus(call.id, 'called_back'); })} />
            <Opt icon={<Voicemail />} label="Left a voicemail" onClick={run(() => logTry(call.id, 'voicemail'))} />
            <Opt icon={<PhoneOff />} label="No answer" onClick={run(() => logTry(call.id, 'no_answer'))} />
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
