import * as React from 'react';
import { Trash2 } from 'lucide-react';
import { useApp } from '@/lib/store';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Card } from '@/components/dash';
import { useToast } from '@/components/toast';
import { fmtWhen } from '@/lib/format';
import { safetyApi, type Retention } from '@/lib/safety-api';

const CHOICES = [30, 60, 90, 180, 365];
const label = (d: number | null) => (d == null ? 'Keep them' : d === 365 ? '1 year' : `${d} days`);

/** Settings > Security: how long recordings and transcripts are kept. Deleting is permanent, so it asks first. */
export function RetentionCard() {
  const { office } = useApp();
  const toast = useToast();
  const [r, setR] = React.useState<Retention | null | undefined>(undefined);
  const [pick, setPick] = React.useState<number | null>(null);
  const [ask, setAsk] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => { setR(undefined); safetyApi.retention(office.id).then((x) => { setR(x); setPick(x.days); }).catch(() => setR(null)); }, [office.id]);

  if (r === undefined) return <Skeleton className="h-32 w-full rounded-xl" />;
  if (r === null) return null;
  const options: (number | null)[] = [null, ...new Set([...CHOICES, ...(r.days ? [r.days] : [])])].sort((a, b) => (a ?? 0) - (b ?? 0));
  const save = async () => {
    setBusy(true);
    try { setR(await safetyApi.setRetention(office.id, pick)); setAsk(false); toast(pick == null ? 'Saved. Nothing is deleted.' : `Saved. The first cleanup is in about a day.`); }
    catch { toast('Could not save. Try again.', { error: true }); }
    finally { setBusy(false); }
  };
  const waiting = r.starts_at && !r.last_run && new Date(r.starts_at) > new Date();
  return (
    <Card title={<span className="flex items-center gap-2"><Trash2 className="size-4 text-faint" />Recordings and transcripts</span>}
      sub="How long to keep them. The call itself, its summary and your notes always stay.">
      {!r.ready ? <p className="text-[13px] text-muted-foreground">Kept for now. Automatic deletion is not set up yet; ask your Svaraa contact.</p> : <>
        <div className="flex flex-wrap items-center gap-2">
          <select aria-label="Keep recordings and transcripts for" className="h-9 rounded-md border bg-surface px-2 text-[13.5px] outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
            value={pick ?? ''} onChange={(e) => setPick(e.target.value === '' ? null : Number(e.target.value))}>
            {options.map((d) => <option key={d ?? 'keep'} value={d ?? ''}>{label(d)}</option>)}
          </select>
          {pick !== r.days && <Button size="sm" onClick={() => (pick == null ? save() : setAsk(true))} disabled={busy}>Save</Button>}
        </div>
        <p className="mt-2 text-[13px] text-muted-foreground">{r.days == null ? 'Nothing is deleted automatically.'
          : waiting ? `Starts ${fmtWhen(r.starts_at)}. Until then you can still change your mind.`
            : `Checked once a day${r.last_run ? `, last on ${r.last_run}` : ''}. ${r.removed} removed so far.`}</p>
      </>}
      <Dialog open={ask} onOpenChange={(o) => !busy && setAsk(o)}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>Delete recordings and transcripts after {label(pick)}?</DialogTitle>
            <DialogDescription>From about a day from now, anything older than {label(pick)} is deleted from the dashboard for good. Nobody can bring it back for you. Encrypted safety backups keep a copy for a while longer. Check any record-keeping rules your practice has first.</DialogDescription></DialogHeader>
          <DialogFooter><Button variant="ghost" onClick={() => setAsk(false)} disabled={busy}>Cancel</Button>
            <Button variant="destructive" onClick={save} disabled={busy}>{busy ? 'Saving…' : `Delete after ${label(pick)}`}</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
