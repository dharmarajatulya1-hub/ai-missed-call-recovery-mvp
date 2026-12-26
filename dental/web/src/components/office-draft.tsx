import * as React from 'react';
import { api, ApiError, type Settings } from '@/lib/api';
import { useApp } from '@/lib/store';
import { useToast } from '@/components/toast';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';
import { useUnsaved } from '@/lib/unsaved';

/*
 * One draft of the office's settings, shared by the assistant's page and Settings > Practice. Saves through
 * PUT /api/offices/:id/settings (the same endpoint and permission check as the classic view); the server merges key by key.
 */
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));
export type SetDraft = (fn: (x: Settings) => void) => void;
export type OfficeDraft = { d: Settings | null; saved: Settings | null; set: SetDraft; bar: React.ReactNode; failed: boolean };

export function useOfficeDraft(canEdit: boolean): OfficeDraft {
  const { office, me, applySettings } = useApp();
  const toast = useToast();
  const [saved, setSaved] = React.useState<Settings | null>(null);
  const [d, setD] = React.useState<Settings | null>(null);
  const [errors, setErrors] = React.useState<string[]>([]);
  const [busy, setBusy] = React.useState(false);
  const [failed, setFailed] = React.useState(false);
  React.useEffect(() => {
    let on = true; setSaved(null); setD(null); setErrors([]); setFailed(false);
    if (canEdit) api.settings(office.id).then((s) => { if (on) { setSaved(s); setD(clone(s)); } }).catch(() => on && setFailed(true));
    return () => { on = false; };
  }, [office.id, canEdit]);
  const set: SetDraft = (fn) => setD((cur) => { const n = clone(cur!); fn(n); return n; });
  const dirty = !!d && JSON.stringify(d) !== JSON.stringify(saved);
  useUnsaved(dirty);

  const save = async () => {
    if (!d) return;
    setBusy(true); setErrors([]);
    // Only what was changed here goes along, so two open tabs or two people don't put each other's old values back.
    const differs = (a: unknown, b: unknown) => JSON.stringify(a) !== JSON.stringify(b);
    const adminOnly = ['texting', 'pause']; // outreach switches are never sent from here
    const dental = Object.fromEntries(Object.entries(d.dental).filter(([k, v]) => k !== 'outreach' && (me.is_admin || !adminOnly.includes(k)) && differs(v, saved?.dental[k as keyof Settings['dental']])));
    const body = { dental, ...(d.timezone !== saved?.timezone ? { timezone: d.timezone } : {}), ...(differs(d.business_hours, saved?.business_hours) ? { business_hours: d.business_hours } : {}) };
    try {
      const next = await api.saveSettings(office.id, body);
      setSaved(next); setD((cur) => (cur === d ? clone(next) : cur)); // keep anything typed while it was saving
      applySettings(next); toast('Saved. The next call uses it.');
    } catch (e) {
      const b = (e as ApiError).body as { errors?: string[] } | null;
      setErrors(b?.errors || ['Could not save. Try again.']);
    } finally { setBusy(false); }
  };
  const bar = dirty ? (
    <div className="sticky bottom-3 z-20 mt-6 flex flex-wrap items-center gap-2 rounded-[14px] border bg-surface py-3 pl-5 pr-3 shadow-float">
      <div className="mr-auto min-w-0 max-sm:w-full" role="status">{errors.length ? <ul className="text-red">{errors.map((e) => <li key={e}>{e}</li>)}</ul> : <span className="font-medium">Changes not saved yet</span>}</div>
      <Button variant="ghost" onClick={() => { setD(clone(saved)); setErrors([]); }}>Discard</Button>
      <Button onClick={save} disabled={busy}>{busy ? 'Saving' : 'Save changes'}</Button>
    </div>
  ) : null;
  return { d, saved, set, bar, failed };
}

/** One setting on one line: what it is on the left, the control on the right. */
export function Line({ label, hint, children, htmlFor }: { label: React.ReactNode; hint?: React.ReactNode; children: React.ReactNode; htmlFor?: string }) {
  return (
    <div className="flex min-h-[60px] flex-wrap items-center gap-x-5 gap-y-2 py-3">
      <div className="min-w-[180px] flex-1"><label htmlFor={htmlFor} className="font-medium">{label}</label>{hint && <p className="text-muted-foreground">{hint}</p>}</div>
      {children}
    </div>
  );
}
export function SwitchLine({ label, hint, checked, onChange }: { label: string; hint?: React.ReactNode; checked: boolean; onChange: (v: boolean) => void }) {
  return <div className="flex min-h-[60px] items-center gap-5 py-3"><div className="min-w-0 flex-1"><span className="font-medium">{label}</span>{hint && <p className="text-muted-foreground">{hint}</p>}</div><Switch checked={checked} onCheckedChange={onChange} aria-label={label} /></div>;
}
/** A setting that needs room to write: the label sits above the box. */
export function Block({ label, hint, children }: { label: string; hint?: React.ReactNode; children: React.ReactNode }) {
  return <label className="block py-3.5"><span className="mb-1.5 flex items-baseline gap-3"><span className="flex-1 font-medium">{label}</span>{hint && <span className="text-[13px] text-muted-foreground tabular">{hint}</span>}</span>{children}</label>;
}
export const selectCls = cn('h-9 max-w-full rounded-md border border-input bg-surface px-2.5 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-60');
