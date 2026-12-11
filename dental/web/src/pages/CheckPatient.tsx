import * as React from 'react';
import { api, ApiError, type TryOptions } from '@/lib/api';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';

/*
 * "Check a patient": one typed-in insurance check (POST /api/verifications/try). The server allows it only for
 * Svaraa admins or the office owner, on test offices, with the Stedi TEST key; the button only shows when /api/me says so.
 * Quick-fill rows are Stedi's published fictional test members (same list as the classic view).
 */
const TEST_PEOPLE = [
  { first_name: 'Falcon', last_name: 'Dent', dob: '1985-06-07', payer_id: 'AMTAS00425', member_id: '007007007' },
  { first_name: 'Aardvark', last_name: 'Dent', dob: '1970-12-12', payer_id: '84103', member_id: 'AFK987654321' },
  { first_name: 'Jaguar', last_name: 'Dent', dob: '1996-05-05', payer_id: '62308', member_id: 'U3141592653', procedure: 'D2740' },
  { first_name: 'James', last_name: 'Doe', dob: '1901-01-01', payer_id: '62308', member_id: 'U9876543210', procedure: 'D4341' },
  { first_name: 'Elephant', last_name: 'Dent', dob: '1984-02-29', payer_id: '10134', member_id: '88877788' },
  { first_name: 'Beaver', last_name: 'Dent', dob: '1969-06-28', payer_id: '52133', member_id: '404404404', procedure: 'preventive' },
  { first_name: 'Falcon', last_name: 'Dent', dob: '1985-06-07', payer_id: 'AMTAS00425', member_id: '123456789', bad: 'wrong member ID' }
];
const ERR: Record<string, string> = { stedi_key_not_test: 'Stedi is not in test mode, so manual checks are off.', not_a_test_office: 'Manual checks only run for the test office.', forbidden: 'Only Svaraa admins or the office owner can run this.' };
const FIELDS = ['first_name', 'last_name', 'dob', 'payer_id', 'member_id', 'procedure'] as const;
type Form = Record<(typeof FIELDS)[number], string>;
const EMPTY: Form = { first_name: '', last_name: '', dob: '', payer_id: '', member_id: '', procedure: '' };

export function CheckPatient({ open, onOpenChange, officeId, options, onDone }: { open: boolean; onOpenChange: (o: boolean) => void; officeId: string; options: TryOptions; onDone: (sheetId: string) => void }) {
  const [f, setF] = React.useState<Form>(EMPTY);
  const [fieldErr, setFieldErr] = React.useState<Record<string, string>>({});
  const [status, setStatus] = React.useState<{ tone: 'ok' | 'err' | 'info'; text: string } | null>(null);
  const [busy, setBusy] = React.useState(false);
  const label = (id: string) => options.payers.find((p) => p.id === id)?.label || id;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setFieldErr({}); setBusy(true);
    setStatus({ tone: 'info', text: `Asking ${label(f.payer_id)}. Some payers take up to 20 seconds.` });
    try {
      const r = await api.tryCheck({ office_id: officeId, ...Object.fromEntries(FIELDS.map((k) => [k, f[k].trim()])) });
      if (r.errors?.length) setStatus({ tone: 'err', text: `The payer could not match this patient: ${(r.reasons || [])[0] || r.errors.join(', ')}. Sheet saved.` });
      else setStatus({ tone: 'ok', text: 'Done. Opening the sheet.' });
      onDone(r.sheet_id);
    } catch (err) {
      const b = ((err as ApiError).body || {}) as { error?: string; errors?: Record<string, string>; code?: string };
      if (b.error === 'invalid') { setFieldErr(b.errors || {}); setStatus({ tone: 'err', text: 'Fix the fields marked in red.' }); }
      else if (b.error === 'stedi_error') setStatus({ tone: 'err', text: `Stedi refused the request (${b.code}). In test mode only the listed test patients work.` });
      else setStatus({ tone: 'err', text: ERR[b.error || ''] || 'Could not run the check.' });
    } finally { setBusy(false); }
  };
  const input = (k: (typeof FIELDS)[number], lbl: string, props: React.ComponentProps<typeof Input> = {}) => (
    <label className="block"><span className="mb-1 block text-[12.5px] font-medium text-muted-foreground">{lbl}</span>
      <Input value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} aria-invalid={!!fieldErr[k]} {...props} />
      {fieldErr[k] && <span className="text-xs text-red">{fieldErr[k]}</span>}</label>
  );
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-[520px]">
        <DialogHeader><DialogTitle>Check a patient's insurance</DialogTitle><DialogDescription>Test mode: only Stedi's fictional test members return results.</DialogDescription></DialogHeader>
        <div className="flex flex-wrap gap-1.5">
          {TEST_PEOPLE.map((p, i) => <button key={i} type="button" onClick={() => { setF({ ...EMPTY, ...p }); setFieldErr({}); setStatus(null); }}
            className={cn('rounded-md px-2 py-1 text-[11.5px] font-medium shadow-[inset_0_0_0_1px_var(--input)] hover:bg-accent', p.bad && 'text-red')}>{p.first_name} {p.last_name}{p.bad ? ` (${p.bad})` : ''}</button>)}
        </div>
        <form onSubmit={submit} className="grid gap-3 sm:grid-cols-2">
          {input('first_name', 'First name', { autoComplete: 'off' })}
          {input('last_name', 'Last name', { autoComplete: 'off' })}
          {input('dob', 'Date of birth', { type: 'date' })}
          <label className="block"><span className="mb-1 block text-[12.5px] font-medium text-muted-foreground">Payer</span>
            <select className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm" value={f.payer_id} onChange={(e) => setF({ ...f, payer_id: e.target.value })}>
              <option value="">Choose…</option>{options.payers.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
            </select>{fieldErr.payer_id && <span className="text-xs text-red">{fieldErr.payer_id}</span>}</label>
          {input('member_id', 'Member ID', { autoComplete: 'off' })}
          {input('procedure', 'Planned treatment (optional)', { list: 'try-procs', placeholder: 'e.g. D2740 or preventive' })}
          <datalist id="try-procs">{options.categories.map((c) => <option key={c.key} value={c.key} label={c.label} />)}</datalist>
          <div className="flex items-center gap-3 sm:col-span-2">
            <Button type="submit" disabled={busy}>{busy ? 'Checking…' : 'Check insurance'}</Button>
            {status && <span className={cn('text-[13px]', status.tone === 'err' ? 'text-red' : status.tone === 'ok' ? 'text-green' : 'text-muted-foreground')}>{status.text}</span>}
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
