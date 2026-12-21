import type { CallRow } from '@/lib/api';
import { callerName, isOpen, isUrgent, KIND_LABEL, kindOf } from '@/lib/format';
import { outcomeOf, whilePaused } from '@/lib/calls';

/*
 * The to-do side of the Communication Hub (this replaced the separate Tasks page). Every open conversation is a task.
 * Due times follow a simple rule: urgent within the hour after the call, others by 5 PM the same working day
 * (the next working day if the call came after 3 PM).
 */
export function dueOf(c: CallRow): Date {
  const t = new Date(c.started_at);
  if (isUrgent(c)) return new Date(t.getTime() + 3600e3);
  const d = new Date(t);
  if (d.getHours() >= 15) d.setDate(d.getDate() + 1);
  while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1);
  d.setHours(17, 0, 0, 0);
  return d;
}

/** What the team needs to do next, in plain words. */
export function nextStep(c: CallRow): string {
  const name = callerName(c);
  const o = outcomeOf(c);
  if (isUrgent(c)) return `Call ${name} back${c.reason ? ` about ${c.reason.toLowerCase()}` : ' (urgent)'}`;
  if (c.last_text_at && (!c.last_text_out_at || c.last_text_at > c.last_text_out_at)) return `Reply to ${name}'s text`;
  if (c.booking_stuck) return `Check the visit is in your schedule, then tell ${name}`;
  if (c.outcome === 'failed') return `Book the visit in your schedule and call ${name}`;
  if (whilePaused(c)) return `Call ${name} back: nobody picked up`;
  if (o === 'request') return `Confirm a time: ${KIND_LABEL[kindOf(c)].toLowerCase()}`;
  if (o === 'message') return `Return ${name}'s message`;
  if (o === 'hung_up') return `Call back after a dropped call`;
  if (c.direction === 'outbound') return `Follow up from outreach`;
  return `Call back${c.reason ? `: ${c.reason.toLowerCase()}` : ''}`;
}

export type Due = { at: Date; overdue: boolean; today: boolean; text: string };
export function due(c: CallRow, now = Date.now()): Due {
  const at = dueOf(c);
  const today = at.toDateString() === new Date(now).toDateString();
  const overdue = at.getTime() < now;
  const time = at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const day = at.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
  const text = overdue ? `Overdue${today ? ` since ${time}` : ` since ${day}`}` : today ? `Due ${time}` : `Due ${day}`;
  return { at, overdue, today, text };
}

export type Group = 'first' | 'today' | 'later';
export const GROUP_LABEL: Record<Group, string> = { first: 'Do first', today: 'Due today', later: 'Coming up' };
export const groupOf = (c: CallRow, now = Date.now()): Group => {
  const d = due(c, now);
  return isUrgent(c) || c.booking_stuck || d.overdue ? 'first' : d.today ? 'today' : 'later';
};
/** Open conversations in the order to work them: urgent, then by due time. */
export const workOrder = (calls: CallRow[]) => calls.filter(isOpen)
  .sort((a, b) => Number(isUrgent(b)) - Number(isUrgent(a)) || Number(!!b.booking_stuck) - Number(!!a.booking_stuck) || dueOf(a).getTime() - dueOf(b).getTime());
