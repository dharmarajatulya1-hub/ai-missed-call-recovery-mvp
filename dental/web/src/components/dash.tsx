import { local } from '@/lib/format';
import * as React from 'react';
import { cn } from '@/lib/utils';
import type { Overview } from '@/lib/api';

/** Shared pieces of the dashboard pages. */

/** Every page sits in this column. */
export function Page({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={cn('mx-auto max-w-[1180px] px-4 pb-24 pt-6 md:px-9 md:pt-[30px]', className)}>{children}</div>;
}

export function PageHead({ title, children }: { title: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div className="mb-6 flex min-h-9 flex-wrap items-center gap-3">
      <h1 className="mr-auto text-[24px] font-bold leading-tight tracking-[-.02em]">{title}</h1>
      {children}
    </div>
  );
}

export function Card({ title, sub, action, count, className, children }: { title?: React.ReactNode; sub?: React.ReactNode; action?: React.ReactNode; count?: number; className?: string; children?: React.ReactNode }) {
  return (
    <section className={cn('min-w-0 rounded-[14px] border bg-surface px-5 py-[18px]', className)}>
      {(title || action) && (
        <div className="mb-2 flex items-start gap-3">
          <div className="min-w-0 flex-1">
            {title && <h2 className="text-[16px] font-bold tracking-[-.01em]">{title}{!!count && <span className="ml-2 font-normal text-muted-foreground tabular">{count}</span>}</h2>}
            {sub && <p className="mt-0.5 text-muted-foreground">{sub}</p>}
          </div>
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

export const LinkBtn = ({ onClick, children, className }: { onClick: () => void; children: React.ReactNode; className?: string }) =>
  <button type="button" onClick={onClick} className={cn('flex-none font-medium text-brand-ink hover:underline', className)}>{children}</button>;

/** The change against the period before, in words anyone can read. */
export function Delta({ now, prev, money: isMoney }: { now: number; prev: number; money?: boolean }) {
  const was = isMoney ? money(prev) : prev.toLocaleString('en-US');
  return <span className="text-[13px] text-muted-foreground tabular">{now === prev ? 'Same as before' : !prev ? 'None in the period before' : `${now > prev ? 'Up' : 'Down'} from ${was}`}</span>;
}

/** Calls per day (or hour): grey bars, the current one in blue, the number on top. */
export function Bars({ data, name, height = 170 }: { data: { v: number; label: string; tip: string; on?: boolean }[]; name: string; height?: number }) {
  const max = Math.max(1, ...data.map((d) => d.v)); const many = data.length > 14; const every = many ? Math.ceil(data.length / 7) : 1;
  return (
    <div role="img" aria-label={`${name}: ${data.map((d) => `${d.tip} ${d.v}`).join(', ')}`}>
      <div className="flex items-end gap-0.5 border-b border-input" style={{ height }}>
        {data.map((d, i) => (
          <div key={i} className="group relative flex h-full flex-1 flex-col items-center justify-end">
            {!many && <span className={cn('mb-1 text-[13px] tabular', d.on ? 'font-bold text-brand-ink' : 'text-muted-foreground')}>{d.v}</span>}
            <i className={cn('block w-[74%] max-w-11 rounded-t group-hover:brightness-90', d.on ? 'bg-brand' : 'bg-bar')} style={{ height: d.v ? Math.max(3, (d.v / max) * (height - 28)) : 0 }} />
            <span className={cn('pointer-events-none absolute bottom-full z-10 mb-[-26px] hidden whitespace-nowrap rounded-md bg-[#111113] px-2.5 py-1.5 text-[13px] text-white group-hover:block', i < 2 ? 'left-0' : i > data.length - 3 ? 'right-0' : '')}>{d.tip}: {d.v}</span>
          </div>
        ))}
      </div>
      <div className="mt-[7px] flex gap-0.5 text-[13px] text-muted-foreground">
        {data.map((d, i) => <span key={i} className={cn('w-0 flex-1 whitespace-nowrap text-center', d.on && 'font-medium text-foreground', many && 'flex justify-center')}>{i % every === 0 ? d.label : ''}</span>)}
      </div>
    </div>
  );
}

/** A row with a label, a bar and a number. */
export function BarRow({ label, n, max, on, right }: { label: React.ReactNode; n: number; max: number; on?: boolean; right?: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[minmax(110px,190px)_minmax(0,1fr)_auto] items-center gap-3.5 py-[7px]">
      <span className="min-w-0">{label}</span>
      <span className="block h-2.5"><i className={cn('block h-full rounded-r', on ? 'bg-brand' : 'bg-bar')} style={{ width: `${max ? (n / max) * 100 : 0}%` }} /></span>
      <span className="min-w-8 text-right tabular">{right ?? n}</span>
    </div>
  );
}

/** A left column that names the group and a card of rows on the right (Settings and the AI setup). */
export function Group({ title, note, children, plain }: { title: React.ReactNode; note?: React.ReactNode; children: React.ReactNode; plain?: boolean }) {
  return (
    <section className="grid gap-x-10 gap-y-2 lg:grid-cols-[220px_minmax(0,1fr)] [&+&]:mt-6">
      <div className="lg:pt-4"><h2 className="text-[16px] font-bold tracking-[-.01em]">{title}</h2>{note && <p className="mt-1 text-muted-foreground">{note}</p>}</div>
      {plain ? <div className="min-w-0">{children}</div> : <div className="min-w-0 divide-y rounded-[14px] border bg-surface px-5">{children}</div>}
    </section>
  );
}

export const money = (n: number) => '$' + Math.round(n).toLocaleString('en-US');
export const pct = (n: number, d: number) => (d ? Math.round((n / d) * 100) : 0);

const short = (iso: string) => local(iso).toLocaleDateString([], { month: 'short', day: 'numeric' });
/** "Dec 9 to Dec 15" (or one day). */
export function spanText(o: Pick<Overview, 'from' | 'to' | 'range'>) {
  const end = new Date(new Date(o.to).getTime() - 1).toISOString();
  return short(o.from) === short(end) ? short(o.from) : `${short(o.from)} to ${short(end)}`;
}
export function prevSpanText(o: Pick<Overview, 'prev_from' | 'prev_to'>) {
  const end = new Date(new Date(o.prev_to).getTime() - 1).toISOString();
  return short(o.prev_from) === short(end) ? short(o.prev_from) : `${short(o.prev_from)} to ${short(end)}`;
}
export const hourLabel = (h: number) => (h % 24 === 0 ? '12 AM' : h < 12 ? `${h} AM` : h === 12 ? '12 PM' : `${h - 12} PM`);

export const TOPIC_LABEL: Record<string, string> = {
  book_visit: 'Book a visit', new_patient_visit: 'New patient visit', change_visit: 'Move or cancel a visit', insurance: 'Insurance question',
  urgent: 'Urgent problem', message: 'Message for the team', hung_up: 'Hung up early', not_reached: 'Not reached', question: 'General question', spam: 'Spam or robocall'
};

/** Underline tabs. */
export function SegTabs<T extends string>({ value, onChange, items, label, className }: { value: T; onChange: (v: T) => void; items: [T, React.ReactNode, number?][]; label?: string; className?: string }) {
  const box = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => { // on a phone, keep the chosen tab in view
    const b = box.current; const t = b?.querySelector<HTMLElement>('[aria-selected=true]');
    if (b && t) b.scrollLeft = Math.max(0, t.offsetLeft - b.offsetLeft - (b.clientWidth - t.offsetWidth) / 2);
  }, [value]);
  return (
    <div ref={box} className={cn('flex gap-5 overflow-x-auto border-b [scrollbar-width:none]', className)} role="tablist" aria-label={label}>
      {items.map(([k, text, n]) => (
        <button key={k} type="button" role="tab" aria-selected={value === k} onClick={() => onChange(k)} className={cn('h-[38px] flex-none whitespace-nowrap font-medium focus-visible:-outline-offset-2',
          value === k ? 'text-foreground shadow-[inset_0_-2px_var(--brand)]' : 'text-muted-foreground hover:text-foreground')}>
          {text}{!!n && <span className="ml-1.5 font-normal text-muted-foreground tabular">{n}</span>}
        </button>
      ))}
    </div>
  );
}

/** A plain number with its name, for a row of figures inside one card. */
export function Figure({ label, value, children }: { label: React.ReactNode; value: React.ReactNode; children?: React.ReactNode }) {
  return <div className="min-w-0 lg:border-l lg:pl-5 lg:first:border-0 lg:first:pl-0"><div className="text-muted-foreground">{label}</div><b className="block text-[30px] font-bold leading-[1.2] tracking-[-.03em] tabular">{value}</b>{children}</div>;
}

/** Whole percentages that add up to 100. */
export function shares(ns: number[]): number[] {
  const total = ns.reduce((a, b) => a + b, 0); if (!total) return ns.map(() => 0);
  const raw = ns.map((n) => (n / total) * 100); const out = raw.map(Math.floor);
  raw.map((x, i) => [x - out[i], i]).sort((a, b) => b[0] - a[0]).slice(0, 100 - out.reduce((a, b) => a + b, 0)).forEach(([, i]) => { out[i]++; });
  return out;
}
