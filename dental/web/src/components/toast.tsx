import * as React from 'react';
import { cn } from '@/lib/utils';

type T = { id: number; text: string; undo?: () => void; error?: boolean };
const Ctx = React.createContext<(text: string, opts?: { undo?: () => void; error?: boolean }) => void>(() => {});
export const useToast = () => React.useContext(Ctx);

/** One toast at a time, top centre (the bottom belongs to message boxes and save bars), with an optional Undo. (No toast library: they inject <style> tags.) */
export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [t, setT] = React.useState<T | null>(null);
  const timer = React.useRef<number>(0);
  const show = React.useCallback((text: string, opts: { undo?: () => void; error?: boolean } = {}) => {
    window.clearTimeout(timer.current);
    setT({ id: Date.now(), text, ...opts });
    timer.current = window.setTimeout(() => setT(null), opts.undo ? 6000 : 3200);
  }, []);
  return (
    <Ctx.Provider value={show}>
      {children}
      <div role="status" aria-live="polite"
        className={cn('fixed top-4 left-1/2 z-[70] flex h-[42px] -translate-x-1/2 items-center gap-2.5 whitespace-nowrap rounded-xl pl-3.5 pr-1.5 text-[13.5px] font-medium shadow-float transition-all duration-200',
          t?.error ? 'bg-red text-white' : 'bg-foreground text-background',
          t ? 'pointer-events-auto translate-y-0 opacity-100' : 'pointer-events-none -translate-y-5 opacity-0')}>
        <span>{t?.text}</span>
        {t?.undo
          ? <button className="h-[30px] rounded-lg bg-background/15 px-2.5 font-semibold" onClick={() => { t.undo?.(); setT(null); }}>Undo</button>
          : <span className="w-2" />}
      </div>
    </Ctx.Provider>
  );
}
