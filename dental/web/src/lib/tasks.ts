import type { CallRow } from '@/lib/api';
import { callerName, isOpen, isUrgent, KIND_LABEL, kindOf } from '@/lib/format';
import { outcomeOf, whilePaused } from '@/lib/calls';

const tidyReason = (r: string) => r.replace(/^outreach: (call back )?/i, '').trim();

/** What the team needs to do next, in plain words. */
export function nextStep(c: CallRow): string {
  const name = callerName(c);
  const o = outcomeOf(c);
  if (isUrgent(c)) return `Call ${name} back${c.reason ? ` about ${c.reason.toLowerCase()}` : ' (urgent)'}`;
  if (c.last_text_at && (!c.last_text_out_at || c.last_text_at > c.last_text_out_at)) return `Reply to ${name}'s text`;
  if (c.booking_stuck) return `Check the visit is in your schedule, then tell ${name}`;
  if (c.outcome === 'failed') return `Book the visit in your schedule and call ${name}`;
  if (whilePaused(c)) return `Call ${name} back: nobody picked up`;
  if (c.outcome === 'callback_requested') return `Call ${name} back${c.reason ? `: ${tidyReason(c.reason)}` : ''}`;
  if (o === 'request') return `Confirm a time: ${KIND_LABEL[kindOf(c)].toLowerCase()}`;
  if (o === 'message') return `Return ${name}'s message`;
  if (o === 'hung_up') return `Call back after a dropped call`;
  if (c.direction === 'outbound') return `Follow up from outreach`;
  return `Call back${c.reason ? `: ${c.reason.toLowerCase()}` : ''}`;
}

/** Open conversations in the order to work them: urgent, then visits to check, then whoever has waited longest. */
export const workOrder = (calls: CallRow[]) => calls.filter(isOpen)
  .sort((a, b) => Number(isUrgent(b)) - Number(isUrgent(a)) || Number(!!b.booking_stuck) - Number(!!a.booking_stuck) || a.started_at.localeCompare(b.started_at));
