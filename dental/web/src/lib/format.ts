import type { BookingRequest, CallRow, FollowUp, Office } from './api';

/*
 * Every time in the app is the office's time, whoever is looking. The store sets the zone when an office is picked;
 * local() gives a Date whose hours and day read as they do at the office.
 */
let clock: Intl.DateTimeFormat | null = null;
export const setZone = (timeZone?: string) => {
  try { clock = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }); } catch { clock = null; }
};
export const local = (x: string | number = Date.now()): Date => {
  const d = new Date(x); if (!clock || Number.isNaN(d.getTime())) return d;
  const p = Object.fromEntries(clock.formatToParts(d).map((y) => [y.type, Number(y.value)]));
  return new Date(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
};

export const fmtPhone = (p?: string | null) => {
  const d = String(p || '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
  return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : (p || '');
};
export const fmtTime = (iso?: string | null) => iso ? local(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
export const isToday = (iso: string) => local(iso).toDateString() === local().toDateString();
export const dayLabel = (iso: string) => {
  const d = local(iso); const y = local(); y.setDate(y.getDate() - 1);
  if (d.toDateString() === local().toDateString()) return 'Today';
  if (d.toDateString() === y.toDateString()) return 'Yesterday';
  return d.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' });
};
export const fmtWhen = (iso?: string | null) => {
  if (!iso) return '';
  const l = dayLabel(iso);
  return l === 'Today' ? fmtTime(iso) : l === 'Yesterday' ? `Yesterday ${fmtTime(iso)}` : local(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
};
export const fmtLen = (s: number) => (s < 60 ? `${Math.round(s)} sec` : `${Math.round(s / 60)} min`);
export const fmtDur = (s?: number | null) => s == null ? '' : `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;
export const ago = (iso: string) => {
  const m = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
};
export const money = (n: number) => '$' + Math.round(n).toLocaleString('en-US');
export const initials = (name: string) => {
  const w = name.split('@')[0].replace(/[^A-Za-z ]/g, ' ').trim().split(/\s+/).filter(Boolean);
  return w.length ? (w[0][0] + (w[1]?.[0] || '')).toUpperCase() : '?';
};

export const STATUS: Record<FollowUp, { label: string; tone: Tone }> = {
  open: { label: 'Needs follow-up', tone: 'amber' },
  booked: { label: 'Booked', tone: 'green' },
  called_back: { label: 'Called back', tone: 'blue' },
  closed: { label: 'Done', tone: 'grey' },
  none: { label: 'No action needed', tone: 'grey' }
};
export type Tone = 'red' | 'amber' | 'green' | 'blue' | 'grey';

export const callerName = (c: Pick<CallRow, 'caller_name' | 'from_number'>) => c.caller_name || (c.from_number ? fmtPhone(c.from_number) : 'Unknown caller');
/** "New patient: New patient exam" says it twice, and "Existing patient:" is the usual case. */
const tidy = (r?: string | null) => (r || '').replace(/^new patient: (?=new patient)/i, '').replace(/^existing patient: /i, '');
export const reasonText = (c: Pick<CallRow, 'reason' | 'intent' | 'outcome'>) =>
  tidy(c.reason) || ({ emergency: 'Urgent', new_patient: 'New patient', insurance: 'Insurance question', spam: 'Spam or robocall' } as Record<string, string>)[c.intent || '']
  || ({ abandoned: 'Hung up', voicemail: 'Left a voicemail', no_answer: 'No answer', opted_out: 'Asked us to stop', booked: 'Book a visit', requested: 'Book a visit', rescheduled: 'Move or cancel a visit', cancelled: 'Move or cancel a visit' } as Record<string, string>)[c.outcome || ''] || 'General question';
export const isUrgent = (c: Pick<CallRow, 'emergency_tier' | 'intent'>) => !!c.emergency_tier || c.intent === 'emergency';
export const isOpen = (c: Pick<CallRow, 'follow_up_status'>) => c.follow_up_status === 'open';

// Same rules as src/dashboard/revenue.js kindOf().
const LABEL_TO_KIND: Record<string, string> = { 'new patient exam': 'new_patient_exam', 'cleaning / checkup': 'hygiene_recall', 'emergency visit': 'emergency_exam', consultation: 'consult', 'follow-up': 'follow_up' };
export function kindOf(c: Pick<CallRow, 'reason' | 'intent' | 'emergency_tier'>) {
  const m = /^(?:new|existing) patient: ([^(]+)/i.exec(c.reason || '');
  if (m) { const k = LABEL_TO_KIND[m[1].trim().toLowerCase()]; if (k) return k; }
  if (c.intent === 'emergency' || c.emergency_tier) return 'emergency_exam';
  if (c.intent === 'new_patient') return 'new_patient_exam';
  return 'follow_up';
}
export const KIND_LABEL: Record<string, string> = { new_patient_exam: 'New patient exam', hygiene_recall: 'Cleaning and checkup', emergency_exam: 'Emergency exam', consult: 'Consultation', follow_up: 'Follow-up visit' };

/** How a call ended, in plain words (for the "How calls ended" bars). */
export function outcomeGroup(c: CallRow): string {
  if (c.outcome === 'booked' || c.outcome === 'rescheduled') return 'Visit booked or moved';
  if (['requested', 'pending_confirmation', 'needs_review', 'callback_requested'].includes(c.outcome || '')) return 'Visit request taken';
  if (c.emergency_tier || c.intent === 'emergency') {
    if (c.outcome === 'transferred' || c.outcome === 'warm_transfer') return 'Urgent, transferred';
    if (Number(c.emergency_tier) === 1 || c.outcome === 'advised_er') return 'Urgent, sent to the ER';
    return 'Urgent, needs a call back';
  }
  if (c.outcome === 'message_taken') return 'Message for the team';
  if (c.outcome === 'transferred' || c.outcome === 'warm_transfer') return 'Transferred to staff';
  if (c.outcome === 'abandoned') return 'Hung up early';
  if (c.intent === 'spam') return 'Spam or robocall';
  return 'Question answered';
}

/** Where an AI booking stands in the practice system (booking_attempts.status). */
export function bookingState(r: BookingRequest): { label: string; tone: Tone; detail: string } {
  switch (r.status) {
    case 'confirmed': return { label: 'Booked in your schedule', tone: 'green', detail: 'Your practice system confirmed it.' };
    case 'pending': return { label: 'Booked, waiting for your system', tone: 'amber', detail: 'Sent to your practice system. It has not confirmed yet.' };
    case 'rescheduled': return { label: 'Moved in your schedule', tone: 'green', detail: 'The visit was moved to a new time.' };
    case 'failed': return { label: 'Not in your schedule', tone: 'red', detail: 'Your practice system did not take it. Your team needs to book it.' };
    case 'cancelled': return { label: 'Cancelled', tone: 'grey', detail: 'The visit was cancelled on the call.' };
    case 'slot_unavailable': return { label: 'Not booked', tone: 'amber', detail: 'The time was taken. Your team needs to offer another one.' };
    default: return { label: 'Not booked', tone: 'amber', detail: 'A request only. Your team needs to confirm a time.' };
  }
}

/** "Agent: ... / User: ..." transcript into turns. */
export function parseTranscript(t?: string | null): { who: 'ai' | 'caller'; text: string }[] {
  if (!t) return [];
  const out: { who: 'ai' | 'caller'; text: string }[] = [];
  for (const line of t.split('\n')) {
    const m = /^(Agent|User|AI|Caller)\s*:\s*(.*)$/i.exec(line.trim());
    if (m) out.push({ who: /^(agent|ai)$/i.test(m[1]) ? 'ai' : 'caller', text: m[2] });
    else if (line.trim() && out.length) out[out.length - 1].text += ' ' + line.trim();
  }
  return out;
}

export const historyText = (a: string) => {
  if (a === 'status:open') return 'Reopened';
  if (a.startsWith('status:')) return 'Marked ' + (STATUS[a.slice(7) as FollowUp]?.label || a.slice(7)).toLowerCase();
  if (a.startsWith('assign:')) return `Assigned to ${a.slice(7).split('@')[0] || 'someone'}`;
  if (a === 'unassign') return 'Let go of this call';
  if (a.startsWith('callback:')) return { reached: 'Called back, reached them', no_answer: 'Called back, no answer', voicemail: 'Called back, left a voicemail', texted: 'Texted them' }[a.slice(9)] || 'Called back';
  if (a === 'note') return 'Added a note';
  if (a === 'ai:taken_over') return 'Took over the conversation';
  if (a === 'ai:handed_back') return 'Handed the conversation back';
  return a;
};
export const who = (email: string, me: string) => (email && email === me ? 'You' : (email || '').split('@')[0] || 'Someone');

/** Was the office closed? Same rule as the server's count (src/lib/time.js): the office's own hours and time zone, 8 to 6 on weekdays if none are set. */
export function afterHours(iso: string, office: Pick<Office, 'timezone' | 'business_hours'>): boolean {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: office.timezone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  const day = p.weekday.toLowerCase(); const now = `${p.hour}:${p.minute}`;
  if (!office.business_hours) return now < '08:00' || now >= '18:00' || day === 'sat' || day === 'sun';
  const h = office.business_hours[day];
  return !h || !!h.closed || !h.start || !h.end || now < h.start.padStart(5, '0') || now >= h.end.padStart(5, '0');
}

/** Download calls as CSV (same columns and formula guard as the classic view's Export CSV). */
export function downloadCallsCsv(rows: CallRow[], officeName: (id: string) => string, extra?: { head: string[]; of: (c: CallRow) => string[] }) {
  const cell = (v: unknown) => {
    let t = v == null ? '' : String(v);
    if (/^[=+\-@\t\r]/.test(t)) t = "'" + t; // stop spreadsheets treating text as a formula
    return /[",\n\r]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t;
  };
  const head = ['Date', 'Time', 'Caller name', 'Phone', 'Reason', 'Status', 'Urgent', 'Duration (sec)', 'Location', 'Summary', ...(extra?.head || [])];
  const lines = [head, ...rows.map((c) => {
    const d = c.started_at ? local(c.started_at) : null;
    return [d ? d.toLocaleDateString('en-CA') : '', d ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '', c.caller_name || '', c.from_number ? fmtPhone(c.from_number) : '',
      reasonText(c), STATUS[(c.follow_up_status || 'none') as FollowUp]?.label || '', isUrgent(c) ? 'Yes' : 'No', c.duration_seconds == null ? '' : Math.round(c.duration_seconds), officeName(c.office_id), c.summary || '', ...(extra?.of(c) || [])];
  })];
  const csv = '﻿' + lines.map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a'); a.href = url; a.download = 'svaraa-calls-' + new Date().toLocaleDateString('en-CA') + '.csv';
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

/**
 * The urgent banner, in true words: what Ava did, whether someone was texted right away (paged_at is set only when a
 * text really went out) and answered, and whether the office's "new call" email went out.
 */
export function urgentNote(c: Pick<CallRow, 'emergency_tier' | 'outcome' | 'paged_at' | 'page_acked_at' | 'direction'>, emailed: boolean): string {
  const told = c.page_acked_at && c.page_acked_at >= (c.paged_at || '') ? 'The person we texted replied that they have it.' : c.paged_at ? 'Someone was texted right away and has not replied yet.' : 'Nobody was texted right away.';
  if (c.direction === 'sms') return `The patient sent an urgent text. ${told} Call this patient now.`;
  const did = c.outcome === 'transferred' || c.outcome === 'warm_transfer' ? 'Ava transferred the call to the team.'
    : Number(c.emergency_tier) === 1 || c.outcome === 'advised_er' ? 'Ava told the caller to call 911 or go to the nearest emergency room. ' + told
    : told;
  return `${did}${emailed ? ' The office was emailed about this call.' : ''} Call this patient back now.`;
}
