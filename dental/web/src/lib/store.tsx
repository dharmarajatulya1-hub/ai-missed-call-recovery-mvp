import { setZone } from './format';
import { okToLeave } from './unsaved';
import * as React from 'react';
import { safetyApi, type PauseState } from './safety-api';
import { api, recentCalls, type CallRow, type Me, type Office, type Settings } from './api';

export type View = 'today' | 'calls' | 'agent' | 'appointments' | 'lab' | 'patients' | 'reports' | 'outreach' | 'insurance' | 'integrations' | 'settings' | 'activity' | 'admin';
export const VIEWS: Record<View, string> = { today: 'Home', calls: 'Inbox', appointments: 'Schedule', patients: 'Patients', lab: 'Lab', reports: 'Reports', agent: 'Phone assistant', activity: 'Activity log', settings: 'Settings', admin: 'Svaraa admin', outreach: 'Campaigns', insurance: 'Insurance checks', integrations: 'Integrations' };

/** Hash routes: #today, #calls, #calls/<id>, #settings/<tab>. Alert emails and staff texts link to #calls/<id>, so these keys stay as they are. */
export function useRoute(): [View, string | null, (v: View, id?: string | null) => void] {
  const parse = () => {
    let [v, id] = location.hash.replace(/^#/, '').split('/');
    if (v === 'tasks') v = 'calls'; // old links
    return [(v in VIEWS ? v : 'today') as View, id || null] as const;
  };
  const [r, setR] = React.useState(parse); const at = React.useRef(r); at.current = r;
  // Settings tabs each have their own draft; the assistant's tabs share one.
  const leaves = (v: View, id: string | null) => v !== at.current[0] || (v === 'settings' && id !== at.current[1]);
  React.useEffect(() => { const on = () => {
    const next = parse();
    if (leaves(next[0], next[1]) && !okToLeave()) { history.pushState(null, '', '#' + at.current[0] + (at.current[1] ? '/' + at.current[1] : '')); return; }
    setR(next);
  }; addEventListener('hashchange', on); return () => removeEventListener('hashchange', on); }, []);
  const go = React.useCallback((v: View, id?: string | null) => {
    if (leaves(v, id || null) && !okToLeave()) return;
    const h = '#' + v + (id ? '/' + id : '');
    if (location.hash !== h) history.pushState(null, '', h);
    setR([v, id || null]);
  }, []);
  return [r[0], r[1], go];
}

/** The date range on Reports. */
export type RangeKey = 'today' | 'yesterday' | '7d' | '30d';
export const RANGE_LABEL: Record<RangeKey, string> = { today: 'Today', yesterday: 'Yesterday', '7d': 'Last 7 days', '30d': 'Last 30 days' };

type App = {
  me: Me; office: Office; offices: Office[]; setOffice: (id: string) => void;
  settings: Settings | null; applySettings: (s: Settings) => void; aiName: string;
  /** null until loaded (or if it could not be read): then nothing is claimed about who answers. */
  pause: PauseState | null; reloadPause: () => Promise<void>;
  calls: CallRow[]; callsLoaded: boolean; callsFailed: boolean; reloadCalls: () => Promise<void>; patchCall: (id: string, p: Partial<CallRow>) => void;
  dark: boolean; setDark: (d: boolean) => void;
  range: RangeKey; setRange: (r: RangeKey) => void;
};
const Ctx = React.createContext<App | null>(null);
export const useApp = () => { const c = React.useContext(Ctx); if (!c) throw new Error('no app'); return c; };

const THIRTY_DAYS = 30 * 864e5;

export function AppProvider({ me, children }: { me: Me; children: React.ReactNode }) {
  const [edited, setEdited] = React.useState<Record<string, Partial<Office>>>({}); // hours and time zone saved since sign-in
  const offices = React.useMemo(() => me.offices.map((o) => (edited[o.id] ? { ...o, ...edited[o.id] } : o)), [me.offices, edited]);
  const [officeId, setOfficeId] = React.useState(() => {
    const saved = localStorage.getItem('svaraa_office');
    return offices.find((o) => o.id === saved)?.id || offices[0]?.id;
  });
  const office = offices.find((o) => o.id === officeId) || offices[0];
  const [settings, setSettings] = React.useState<Settings | null>(null);
  const [calls, setCalls] = React.useState<CallRow[]>([]);
  const [callsLoaded, setLoaded] = React.useState(false);
  const [callsFailed, setCallsFailed] = React.useState(false);
  const [pause, setPause] = React.useState<PauseState | null>(null);
  const [dark, setDarkState] = React.useState(() => document.documentElement.classList.contains('dark'));

  const setDark = (d: boolean) => {
    document.documentElement.classList.toggle('dark', d);
    localStorage.setItem('svaraa_theme', d ? 'dark' : 'light');
    setDarkState(d);
  };
  const [range, setRangeState] = React.useState<RangeKey>(() => {
    const r = localStorage.getItem('svaraa_range'); return (r && r in RANGE_LABEL ? r : '7d') as RangeKey;
  });
  const setRange = (r: RangeKey) => { localStorage.setItem('svaraa_range', r); setRangeState(r); };
  const setOffice = (id: string) => { localStorage.setItem('svaraa_office', id); setOfficeId(id); };

  setZone(office?.timezone);
  const wanted = React.useRef(office?.id); wanted.current = office?.id; // an answer for the office you just left is dropped
  const reloadCalls = React.useCallback(async () => {
    if (!office) return;
    const rows = await recentCalls(office.id, new Date(Date.now() - THIRTY_DAYS).toISOString());
    if (wanted.current !== office.id) return;
    setCalls(rows); setLoaded(true); setCallsFailed(false);
  }, [office?.id]);

  const pauseAt = React.useRef(0);
  const reloadPause = React.useCallback(async () => {
    if (!office) return;
    const p = await safetyApi.pause(office.id).catch(() => null);
    if (wanted.current !== office.id) return;
    if (p) { setPause(p); pauseAt.current = Date.now(); }
    else if (Date.now() - pauseAt.current > 150000) setPause(null); // two failed refreshes: stop claiming who answers
  }, [office?.id]);

  React.useEffect(() => {
    setLoaded(false); setCallsFailed(false); setPause(null); reloadPause(); setCalls([]); setSettings(null);
    let on = true;
    reloadCalls().catch(() => { if (on) { setLoaded(true); setCallsFailed(true); } });
    if (office && me.editable_offices.some((o) => o.id === office.id)) api.settings(office.id).then((s) => on && setSettings(s)).catch(() => {});
    // Fresh calls every minute while the tab is open.
    const t = setInterval(() => { if (document.visibilityState === 'visible') { reloadCalls().catch(() => {}); reloadPause(); } }, 60000);
    return () => { on = false; clearInterval(t); };
  }, [office?.id]);

  const patchCall = (id: string, p: Partial<CallRow>) => setCalls((cs) => cs.map((c) => (c.id === id ? { ...c, ...p } : c)));
  const aiName = settings?.dental?.ai_name || office?.ai_name || 'Your assistant';

  if (!office) return <div className="p-10 text-center text-muted-foreground">Your account is not linked to an office yet. Ask your Svaraa contact to add you.</div>;
  return <Ctx.Provider value={{ me, office, offices, setOffice, settings, applySettings: (s) => { setSettings(s); setEdited((e) => ({ ...e, [s.id]: { timezone: s.timezone, business_hours: s.business_hours as Office['business_hours'] } })); }, aiName, pause, reloadPause, calls, callsLoaded, callsFailed, reloadCalls, patchCall, dark, setDark, range, setRange }}>{children}</Ctx.Provider>;
}
