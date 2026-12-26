import * as React from 'react';

/** Our dialogs open from state, not from a Radix trigger, so remember what had focus and give it back on close. */
export function useReturnFocus(p: { onOpenAutoFocus?: (e: Event) => void; onCloseAutoFocus?: (e: Event) => void }) {
  const from = React.useRef<HTMLElement | null>(null);
  return {
    onOpenAutoFocus: (e: Event) => { from.current = document.activeElement as HTMLElement | null; p.onOpenAutoFocus?.(e); },
    onCloseAutoFocus: (e: Event) => { p.onCloseAutoFocus?.(e); if (!e.defaultPrevented && from.current?.isConnected && from.current !== document.body) { e.preventDefault(); from.current.focus(); } }
  };
}
