import * as React from 'react';

/** Pages with a draft say so here; leaving by the menu, the Back button, a tab or the office switcher asks first. */
const drafts = new Set<symbol>();
let leaving = false;
/** Signing out (the 15-minute logoff included) or in again must never wait for an answer. */
export const leaveNow = () => { leaving = true; };
export function useUnsaved(dirty: boolean) {
  React.useEffect(() => {
    if (!dirty) return;
    const me = Symbol(); drafts.add(me);
    const warn = (e: BeforeUnloadEvent) => { if (!leaving) e.preventDefault(); };
    addEventListener('beforeunload', warn);
    return () => { drafts.delete(me); removeEventListener('beforeunload', warn); };
  }, [dirty]);
}
export const okToLeave = () => !drafts.size || window.confirm('Leave without saving? The changes on this page will be lost.');
