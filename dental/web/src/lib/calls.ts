import type { CallRow } from './api';
import type { RangeKey } from './store';
import { afterHours, isOpen, isUrgent } from './format';

/** Shared call rules for the call log, Tasks and the Command Center. Same groups as src/dashboard/overview.js. */
const DAY = 864e5;
const TRANSFERRED = ['transferred', 'warm_transfer'];
const REQUESTED = ['requested', 'pending_confirmation', 'needs_review', 'callback_requested'];

/** [start, end) of the top-bar date range, in the browser's time zone. */
export function rangeWindow(range: RangeKey, now = new Date()): [number, number] {
  const midnight = new Date(now); midnight.setHours(0, 0, 0, 0);
  if (range === 'today') return [midnight.getTime(), now.getTime() + 1];
  if (range === 'yesterday') return [midnight.getTime() - DAY, midnight.getTime()];
  return [now.getTime() - (range === '30d' ? 30 : 7) * DAY, now.getTime() + 1];
}
export const inRange = (c: CallRow, w: [number, number]) => { const t = Date.parse(c.started_at); return t >= w[0] && t < w[1]; };

export type Outcome = 'hung_up' | 'urgent' | 'booked' | 'moved' | 'cancelled' | 'transferred' | 'request' | 'message' | 'call_back' | 'spam' | 'answered';
export const OUTCOME: Record<Outcome, { label: string; tone: 'red' | 'amber' | 'green' | 'blue' | 'grey' }> = {
  booked: { label: 'Visit booked', tone: 'green' }, moved: { label: 'Visit moved', tone: 'green' }, cancelled: { label: 'Visit cancelled', tone: 'grey' },
  request: { label: 'Visit request taken', tone: 'blue' }, answered: { label: 'Question answered', tone: 'grey' }, transferred: { label: 'Transferred to staff', tone: 'blue' },
  message: { label: 'Message for the team', tone: 'blue' }, call_back: { label: 'Call back needed', tone: 'amber' }, urgent: { label: 'Urgent', tone: 'red' },
  hung_up: { label: 'Hung up', tone: 'grey' }, spam: { label: 'Spam or robocall', tone: 'grey' }
};
/** A call that rang the office because the AI was paused (src/voice/calls.js). */
export const whilePaused = (c: Pick<CallRow, 'retell_call_id'>) => c.retell_call_id?.startsWith('twilio_') ?? false;

export function outcomeOf(c: CallRow): Outcome {
  if (whilePaused(c) && c.outcome === 'abandoned') return c.follow_up_status === 'booked' ? 'booked' : 'call_back';
  if (c.outcome === 'abandoned') return 'hung_up';
  if (isUrgent(c)) return 'urgent';
  if (c.outcome === 'booked' || c.follow_up_status === 'booked') return 'booked';
  if (c.outcome === 'rescheduled') return 'moved';
  if (c.outcome === 'cancelled') return 'cancelled';
  if (TRANSFERRED.includes(c.outcome || '')) return 'transferred';
  if (REQUESTED.includes(c.outcome || '')) return 'request';
  if (c.outcome === 'message_taken') return 'message';
  if (c.intent === 'spam') return 'spam';
  if (isOpen(c)) return 'call_back';
  return 'answered';
}

export type Topic = 'urgent' | 'spam' | 'change_visit' | 'new_patient_visit' | 'book_visit' | 'insurance' | 'message' | 'question';
const isNew = (c: CallRow) => c.intent === 'new_patient' || /^new patient/i.test(c.reason || '');
export function topicOf(c: CallRow): Topic {
  if (isUrgent(c)) return 'urgent';
  if (c.intent === 'spam') return 'spam';
  if (c.outcome === 'rescheduled' || c.outcome === 'cancelled' || c.intent === 'reschedule_cancel') return 'change_visit';
  if (c.outcome === 'booked' || c.follow_up_status === 'booked' || REQUESTED.includes(c.outcome || '') || /^(new|existing) patient:/i.test(c.reason || '')) return isNew(c) ? 'new_patient_visit' : 'book_visit';
  if (c.intent === 'insurance' || /insurance/i.test(c.reason || '')) return 'insurance';
  if (c.outcome === 'message_taken') return 'message';
  return 'question';
}

/** Who handled it: the AI answers every call; some go on to the team. */
export function handledBy(c: CallRow, ai: string): string {
  if (c.direction === 'sms') return c.last_text_out_at && c.last_text_out_at !== c.last_auto_reply_at ? 'Team (text)' : c.last_auto_reply_at ? `${ai} (text)` : 'Text';
  if (whilePaused(c)) return c.outcome === 'abandoned' ? `Nobody (${ai} was paused)` : `Team (${ai} was paused)`;
  if (c.outcome === 'abandoned') return 'Nobody (hung up)';
  if (TRANSFERRED.includes(c.outcome || '')) return `${ai}, then team`;
  return ai;
}

export type Segment = 'all' | 'inbound' | 'outbound' | 'texts' | 'transferred' | 'hung_up' | 'after_hours' | 'urgent';
export const SEGMENTS: Record<Segment, string> = {
  all: 'All calls', inbound: 'Inbound', outbound: 'Outbound', texts: 'Texts', transferred: 'Transferred', hung_up: 'Hung up', after_hours: 'After hours', urgent: 'Urgent'
};
export function inSegment(c: CallRow, s: Segment): boolean {
  switch (s) {
    case 'inbound': return c.direction === 'inbound';
    case 'outbound': return c.direction === 'outbound';
    case 'texts': return c.direction === 'sms';
    case 'transferred': return TRANSFERRED.includes(c.outcome || '');
    case 'hung_up': return c.outcome === 'abandoned' && !whilePaused(c);
    case 'after_hours': return c.direction === 'inbound' && afterHours(c.started_at);
    case 'urgent': return isUrgent(c);
    default: return true;
  }
}
