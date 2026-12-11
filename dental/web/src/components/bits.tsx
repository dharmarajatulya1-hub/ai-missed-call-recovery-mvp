import * as React from 'react';
import { ChevronRight } from 'lucide-react';
import { Collapsible } from 'radix-ui';
import { cn } from '@/lib/utils';
import type { Tone } from '@/lib/format';
import { initials } from '@/lib/format';

const TONE: Record<Tone, string> = {
  red: 'bg-red-soft text-red',
  amber: 'bg-amber-soft text-amber',
  green: 'bg-green-soft text-green',
  blue: 'bg-blue-soft text-blue',
  grey: 'bg-sel text-muted-foreground'
};

/** Small status pill. Hue means consequence only. */
export function Pill({ tone = 'grey', dot = false, outline = false, className, children }: { tone?: Tone; dot?: boolean; outline?: boolean; className?: string; children: React.ReactNode }) {
  return (
    <span className={cn('inline-flex h-5 items-center gap-1.5 whitespace-nowrap rounded-md px-1.5 text-[11.5px] font-medium',
      outline ? 'text-muted-foreground shadow-[inset_0_0_0_1px_var(--border)]' : TONE[tone], className)}>
      {dot && <i className="size-1.5 rounded-full bg-current" />}
      {children}
    </span>
  );
}

export function Initials({ name, urgent, size = 'md', className }: { name: string; urgent?: boolean; size?: 'sm' | 'md' | 'lg'; className?: string }) {
  return (
    <span className={cn('grid flex-none place-items-center rounded-full font-semibold tracking-wide',
      size === 'sm' ? 'size-7 text-[11px]' : size === 'lg' ? 'size-11 text-sm' : 'size-9 text-xs',
      urgent ? 'bg-red-soft text-red' : 'bg-tile text-muted-foreground shadow-[inset_0_0_0_1px_var(--border)]', className)}>
      {initials(name)}
    </span>
  );
}

/** A clearly marked "this is sample data" tag, for anything not backed by the office's real data yet. */
export function SampleTag({ children = 'Sample data' }: { children?: React.ReactNode }) {
  return <span className="inline-flex h-5 items-center rounded-md border border-dashed px-1.5 text-[11px] text-muted-foreground">{children}</span>;
}

export function Kbd({ children }: { children: React.ReactNode }) {
  return <kbd className="inline-grid h-5 min-w-5 place-items-center rounded-[5px] bg-background px-1 text-[11px] text-faint shadow-[inset_0_0_0_1px_var(--border)]">{children}</kbd>;
}

export function Empty({ icon, title, children }: { icon?: React.ReactNode; title: string; children?: React.ReactNode }) {
  return (
    <div className="grid place-items-center px-6 py-14 text-center text-muted-foreground">
      <div>
        {icon && <div className="mx-auto mb-3 grid size-11 place-items-center rounded-full bg-green-soft text-green">{icon}</div>}
        <div className="font-medium text-foreground">{title}</div>
        {children && <div className="mt-1 text-[13px]">{children}</div>}
      </div>
    </div>
  );
}

export function Section({ title, icon, children, className, action }: { title: string; icon?: React.ReactNode; children: React.ReactNode; className?: string; action?: React.ReactNode }) {
  return (
    <section className={cn('mt-5', className)}>
      <h3 className="mb-2 flex items-center gap-1.5 text-xs font-normal text-muted-foreground">{icon}{title}<span className="ml-auto">{action}</span></h3>
      {children}
    </section>
  );
}

export function Box({ className, children }: { className?: string; children: React.ReactNode }) {
  return <div className={cn('rounded-xl px-4 py-3.5 shadow-[inset_0_0_0_1px_var(--border)]', className)}>{children}</div>;
}

export function KV({ rows }: { rows: [string, React.ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[96px_minmax(0,1fr)] gap-x-3 gap-y-2 text-[13.5px]">
      {rows.map(([k, v]) => <React.Fragment key={k}><dt className="text-faint">{k}</dt><dd>{v}</dd></React.Fragment>)}
    </dl>
  );
}

/** A quiet collapsible section: small muted label, closed by default, content kept (nothing lost, just folded). */
export function Fold({ title, hint, defaultOpen = false, children, className }: { title: string; hint?: React.ReactNode; defaultOpen?: boolean; children: React.ReactNode; className?: string }) {
  const [open, setOpen] = React.useState(defaultOpen);
  return (
    <Collapsible.Root open={open} onOpenChange={setOpen} className={cn('mt-6 border-t pt-3', className)}>
      <Collapsible.Trigger className="group flex w-full items-center gap-1.5 rounded-md py-1 text-left text-[13px] text-muted-foreground hover:text-foreground">
        <ChevronRight className="size-3.5 transition-transform group-data-[state=open]:rotate-90" />
        <span>{title}</span>{hint && <span className="ml-auto text-xs">{hint}</span>}
      </Collapsible.Trigger>
      <Collapsible.Content className="pt-3">{children}</Collapsible.Content>
    </Collapsible.Root>
  );
}
