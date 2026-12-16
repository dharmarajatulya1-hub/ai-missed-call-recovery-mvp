import { Lock, ShieldCheck } from 'lucide-react';
import { useApp } from '@/lib/store';
import { Pill } from '@/components/bits';
import { Card, DemoTag } from '@/components/dash';
import { IDLE_MS } from '@/lib/auth';

/*
 * Team & security. Security: how sign-in and patient data are protected today (real).
 * Team list and roles: SAMPLE people; inviting staff is done by Svaraa today, so this list is a preview.
 */
const SAMPLE = [['Amanda Ruiz', 'Front desk', 'Owner'], ['Lisa Chen', 'Front desk', 'Staff'], ['Rachel Ortiz', 'Office manager', 'Staff'], ['Dr. Michael Lee', 'Dentist', 'Staff']];
export function TeamPanel() {
  const { me, office } = useApp();
  return (
    <div className="mt-5 space-y-4">
      <Card title={<span className="flex items-center gap-2"><ShieldCheck className="size-4 text-green" />Security</span>} sub="How sign-in and patient details are protected. Always on.">
        <ul className="space-y-2 text-[14px]">
          {[
            'A one-time code (MFA) is required at every sign-in.',
            `You are signed out after ${Math.round(IDLE_MS / 60000)} minutes without activity.`,
            'Only people Svaraa invites can sign in. Each person sees only their own offices.',
            'Every time someone opens a call, plays a recording or exports calls, it is written to an access log.',
            'Patient details are stored encrypted on HIPAA-eligible AWS services.'
          ].map((t) => <li key={t} className="flex gap-2"><Lock className="mt-0.5 size-4 flex-none text-faint" />{t}</li>)}
        </ul>
      </Card>
      <Card title="You">
        <div className="flex flex-wrap items-center gap-2 text-[14px]">{me.email}<Pill tone="blue">{office.role === 'owner' ? 'Owner' : 'Staff'}</Pill>{me.is_admin && <Pill tone="green">Svaraa admin</Pill>}</div>
      </Card>
      <Card title={<span className="flex items-center gap-2">Team and roles <DemoTag /></span>} sub="Sample people. Svaraa adds your team for you today; inviting from here is coming later.">
        <div className="divide-y">
          {SAMPLE.map(([n, job, role]) => <div key={n} className="flex items-center gap-3 py-2.5 text-[14px]"><span className="flex-1 font-medium">{n}</span><span className="text-muted-foreground">{job}</span><Pill outline>{role}</Pill></div>)}
        </div>
      </Card>
    </div>
  );
}
