import * as React from 'react';
import { ArrowDownRight, ArrowUpRight } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { Overview } from '@/lib/api';

/** Shared pieces of the Command Center and Reports pages. */

export function Card({ title, sub, action, className, children }: { title?: React.ReactNode; sub?: React.ReactNode; action?: React.ReactNode; className?: string; children: React.ReactNode }) {
  return (
    <section className={cn('rounded-xl bg-surface p-4 shadow-card md:p-5', className)}>
      {(title || action) && (
        <div className="mb-3 flex items-start gap-3">
          <div className="min-w-0 flex-1">
            {title && <h2 className="text-[14.5px] font-bold tracking-tight">{title}</h2>}
            {sub && <p className="mt-0.5 text-[12.5px] text-muted-foreground">{sub}</p>}
          </div>
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

export type ChipTone = 'blue' | 'teal' | 'violet' | 'amber' | 'rose' | 'green' | 'grey';
const CHIP: Record<ChipTone, string> = {
  blue: 'bg-blue-soft text-blue', teal: 'bg-teal-soft text-teal', violet: 'bg-violet-soft text-violet', amber: 'bg-amber-soft text-amber',
  rose: 'bg-rose-soft text-rose', green: 'bg-green-soft text-green', grey: 'bg-sel text-muted-foreground'
};
export function IconChip({ tone, children, className }: { tone: ChipTone; children: React.ReactNode; className?: string }) {
  return <span className={cn('grid size-9 flex-none place-items-center rounded-lg [&_svg]:size-[18px]', CHIP[tone], className)}>{children}</span>;
}

/** "+12%" against the period before. goodUp=false for numbers you want to fall (hang-ups, cancellations). */
export function Delta({ now, prev, goodUp = true, money: isMoney }: { now: number; prev: number; goodUp?: boolean; money?: boolean }) {
  const pct = prev ? Math.round(((now - prev) / prev) * 100) : now ? null : 0;
  const up = now > prev; const flat = now === prev;
  const good = flat ? null : up === goodUp;
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-[12px]">
      <span className={cn('inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 font-semibold tabular',
        good === null ? 'bg-sel text-muted-foreground' : good ? 'bg-green-soft text-green' : 'bg-red-soft text-red')}>
        {!flat && (up ? <ArrowUpRight className="size-3" /> : <ArrowDownRight className="size-3" />)}
        {pct === null ? 'New' : `${pct > 0 ? '+' : ''}${pct}%`}
      </span>
      <span className="text-muted-foreground">vs {isMoney ? money(prev) : prev} before</span>
    </div>
  );
}

export function Spark({ data, tone = 'var(--chart-1)' }: { data: number[]; tone?: string }) {
  const max = Math.max(1, ...data);
  const w = 100 / Math.max(1, data.length);
  return (
    <svg viewBox="0 0 100 32" preserveAspectRatio="none" className="h-9 w-full" aria-hidden>
      {data.map((v, i) => <rect key={i} x={i * w + w * 0.18} width={w * 0.64} y={32 - Math.max(1.5, (v / max) * 30)} height={Math.max(1.5, (v / max) * 30)} rx={0.8}
        fill={tone} opacity={v ? 0.85 : 0.18} />)}
    </svg>
  );
}

/** A row with a label, a soft bar and a number. */
export function BarRow({ label, n, max, tone = 'var(--chart-1)', right }: { label: React.ReactNode; n: number; max: number; tone?: string; right?: React.ReactNode }) {
  return (
    <div className="text-[13px]">
      <div className="flex items-baseline justify-between gap-2"><span className="min-w-0 truncate">{label}</span><span className="font-semibold tabular">{right ?? n}</span></div>
      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-tile"><div className="h-full rounded-full" style={{ width: `${max ? (n / max) * 100 : 0}%`, background: tone }} /></div>
    </div>
  );
}

export const money = (n: number) => '$' + Math.round(n).toLocaleString('en-US');
export const pct = (n: number, d: number) => (d ? Math.round((n / d) * 100) : 0);

const short = (iso: string) => new Date(iso).toLocaleDateString([], { month: 'short', day: 'numeric' });
/** "Dec 9 to Dec 15" (or one day). */
export function spanText(o: Pick<Overview, 'from' | 'to' | 'range'>) {
  const end = new Date(new Date(o.to).getTime() - 1).toISOString();
  return short(o.from) === short(end) ? short(o.from) : `${short(o.from)} to ${short(end)}`;
}
export function prevSpanText(o: Pick<Overview, 'prev_from' | 'prev_to'>) {
  const end = new Date(new Date(o.prev_to).getTime() - 1).toISOString();
  return short(o.prev_from) === short(end) ? short(o.prev_from) : `${short(o.prev_from)} to ${short(end)}`;
}
export const hourLabel = (h: number) => (h === 0 ? '12a' : h < 12 ? `${h}a` : h === 12 ? '12p' : `${h - 12}p`);

export const TOPIC_LABEL: Record<string, string> = {
  book_visit: 'Book a visit', new_patient_visit: 'New patient visit', change_visit: 'Move or cancel a visit', insurance: 'Insurance question',
  urgent: 'Tooth pain or injury', message: 'Message for the team', question: 'General question', spam: 'Spam or robocall'
};

/** A small dashed tag for screens that show sample data, not the office's own. */
export function DemoTag({ children = 'Demo' }: { children?: React.ReactNode }) {
  return <span className="inline-flex h-5 items-center rounded-md border border-dashed border-amber/60 bg-amber-soft px-1.5 text-[11px] font-semibold uppercase tracking-wide text-amber">{children}</span>;
}

/** Page title row used by every page: big title, one line under it, actions on the right. */
export function PageHead({ title, sub, tag, icon, children }: { title: React.ReactNode; sub?: React.ReactNode; tag?: React.ReactNode; icon?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-start gap-3">
      {icon && <HeadIcon>{icon}</HeadIcon>}
      <div className="min-w-0 flex-1">
        <h1 className="flex flex-wrap items-center gap-2 text-[22px] font-bold tracking-tight">{title}{tag}</h1>
        {sub && <p className="mt-0.5 text-muted-foreground">{sub}</p>}
      </div>
      {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
    </div>
  );
}

/** Number card with a colored icon: the stat row on most pages. */
export function StatCard({ tone, icon, label, value, sub, onClick, active }: { tone: ChipTone; icon: React.ReactNode; label: React.ReactNode; value: React.ReactNode; sub?: React.ReactNode; onClick?: () => void; active?: boolean }) {
  const body = <>
    <IconChip tone={tone}>{icon}</IconChip>
    <div className="min-w-0">
      <div className="text-[12.5px] text-muted-foreground">{label}</div>
      <div className="text-[24px] font-bold leading-tight tracking-tight tabular">{value}</div>
      {sub && <div className="text-xs text-faint">{sub}</div>}
    </div>
  </>;
  const cls = cn('flex items-start gap-3 rounded-xl bg-surface p-4 text-left shadow-card', active && 'ring-2 ring-brand/40');
  return onClick ? <button onClick={onClick} className={cn(cls, 'transition-shadow hover:ring-1 hover:ring-brand/30')}>{body}</button> : <div className={cls}>{body}</div>;
}

/** The blue pill tab bar. */
export function SegTabs<T extends string>({ value, onChange, items }: { value: T; onChange: (v: T) => void; items: [T, React.ReactNode, number?][] }) {
  return (
    <div className="flex gap-1 overflow-x-auto rounded-xl bg-surface p-1 shadow-card" role="tablist">
      {items.map(([k, label, n]) => (
        <button key={k} role="tab" aria-selected={value === k} onClick={() => onChange(k)} className={cn('flex h-8 flex-none items-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-[13px] font-medium',
          value === k ? 'bg-brand text-white' : 'text-muted-foreground hover:bg-accent hover:text-foreground')}>
          {label}{n != null && <span className={cn('rounded-full px-1.5 text-[11px] tabular', value === k ? 'bg-white/20' : 'bg-sel')}>{n}</span>}
        </button>
      ))}
    </div>
  );
}

/** The blue icon tile beside a page title, as in the prototype. */
export function HeadIcon({ children }: { children: React.ReactNode }) {
  return <div className="grid size-11 flex-none place-items-center rounded-xl bg-brand-soft text-brand [&_svg]:size-5">{children}</div>;
}
