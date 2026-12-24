import { accessToken } from './auth';
import { ApiError, type Office } from './api';
import { LAB_STATUS } from './lab-api';

/* Settings > Users, Roles, Notifications, Audit log (server: src/dashboard/team-api.js). */

async function call<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const res = await fetch(path, { method, body: body === undefined ? undefined : JSON.stringify(body),
    headers: { authorization: 'Bearer ' + await accessToken(), 'content-type': 'application/json' } });
  if (!res.ok) throw new ApiError(path + ' ' + res.status, res.status, await res.json().catch(() => null));
  return res.json();
}

export type Perm = 'view_calls' | 'play_recordings' | 'manage_appointments' | 'view_insights' | 'manage_lab' | 'change_ai' | 'launch_campaigns' | 'view_billing' | 'manage_users';
export type RoleKey = 'practice_owner' | 'office_manager' | 'receptionist' | 'dentist' | 'billing_staff';
/** /api/me office with the role fields the server adds. */
export type RoleOffice = Office & { role_label?: string; perms?: Perm[]; in_app?: string[] };
export const officePerms = (o: Office) => new Set((o as RoleOffice).perms || []);

export type TeamUser = { sub: string; name: string; email: string; role: RoleKey; active: boolean; phone: string; invited_at: string | null; invited_by: string | null };
export type Team = {
  users: TeamUser[]; roles: { key: RoleKey; label: string }[]; super_admin_label: string; permissions: { key: Perm; label: string }[];
  matrix: Record<RoleKey, Perm[]>; me: string; can_assign_owner: boolean; invites_on: boolean;
};
export type Channel = 'in_app' | 'text' | 'email';
export type NotifyPrefs = {
  saved: boolean; roles: Record<RoleKey, Record<string, Channel[]>>; numbers: { number: string; label: string; events: string[] }[];
  events: { key: string; label: string }[]; channels: Channel[]; roles_list: { key: RoleKey; label: string }[]; texts_on: boolean; emails_on: boolean;
};
export type AuditEntry = { at: string; who: string; action: string; target_type: string; target: string | null };

const o = (id: string) => `/api/offices/${id}`;
export const teamApi = {
  team: (office: string) => call<Team>(`${o(office)}/team`),
  invite: (office: string, b: { name: string; email: string; role: RoleKey; phone?: string }) => call<{ user: TeamUser; email_sent: boolean }>(`${o(office)}/users`, 'POST', b),
  update: (office: string, sub: string, b: Partial<Pick<TeamUser, 'role' | 'active' | 'name' | 'phone'>>) => call<{ user: TeamUser }>(`${o(office)}/users/${sub}`, 'POST', b),
  saveRoles: (office: string, matrix: Record<string, Perm[]>) => call<{ matrix: Team['matrix'] }>(`${o(office)}/roles`, 'PUT', { matrix }),
  prefs: (office: string) => call<NotifyPrefs>(`${o(office)}/notifications`),
  savePrefs: (office: string, b: Pick<NotifyPrefs, 'roles' | 'numbers'>) => call<NotifyPrefs>(`${o(office)}/notifications`, 'PUT', b),
  audit: (office: string, days = 7) => call<{ entries: AuditEntry[] }>(`${o(office)}/audit?days=${days}`)
};

const ACTION: Record<string, string> = {
  pause_ai: 'Paused the AI', pause_ai_failed: 'Tried to pause the AI (failed)', resume_ai: 'Turned the AI back on', resume_ai_failed: 'Tried to turn the AI back on (failed)',
  retention_keep: 'Set recordings to be kept', cleanup_recordings: 'Deleted old recordings and transcripts',
  view_call: 'Opened a call', list_calls: 'Opened the call list', export_calls: 'Exported calls', play_recording: 'Played a recording',
  add_note: 'Added a note', assign_call: 'Took a call-back', unassign_call: 'Released a call-back', send_text: 'Texted a patient',
  view_schedule: 'Opened the schedule', view_office_settings: 'Opened AI settings', update_office_settings: 'Changed AI settings',
  view_users: 'Opened Users', update_roles: 'Changed role permissions', update_notifications: 'Changed notifications', view_audit_log: 'Opened the audit log',
  disable_user: 'Turned off access', enable_user: 'Turned access back on', edit_user: 'Edited a user', admin_usage: 'Opened usage',
  list_verifications: 'Opened insurance checks', view_verification: 'Opened an insurance check', run_verification: 'Ran insurance checks', text_counts: 'Opened text counts',
  follow_up_booked: 'Marked a call booked', follow_up_called_back: 'Marked a call called back', follow_up_closed: 'Closed a call', follow_up_open: 'Reopened a call',
  list_lab_cases: 'Opened the lab cases', create_lab_case: 'Opened a new lab case', view_lab_case: 'Opened a lab case', update_lab_case: 'Edited a lab case',
  add_lab_file: 'Attached a file to a lab case', view_lab_file: 'Opened a lab case file', remove_lab_file: 'Removed a file from a lab case',
  share_lab_case: 'Made a lab link', stop_lab_share: 'Turned off a lab link', send_lab_message: 'Messaged the lab',
  lab_opened_case: 'Signed in to a lab case with the code', lab_viewed_case: 'Viewed a lab case', lab_viewed_file: 'Opened a lab case file', lab_sent_message: 'Messaged the office', lab_wrong_code: 'Entered a wrong code for a lab link',
  callback_reached: 'Logged a call-back (reached)', callback_no_answer: 'Logged a call-back (no answer)', callback_voicemail: 'Logged a call-back (voicemail)'
};
const ROLE_NAME: Record<string, string> = { practice_owner: 'Practice Owner', office_manager: 'Office Manager', receptionist: 'Receptionist', dentist: 'Dentist', billing_staff: 'Billing Staff' };
export function actionText(e: AuditEntry) {
  const [a, arg] = e.action.split(':');
  if (a === 'retention_days') return `Set recordings and transcripts to be deleted after ${arg} days`;
  if (a === 'lab_status' || a === 'lab_set_status') return `Set a lab case to "${LAB_STATUS[arg as keyof typeof LAB_STATUS]?.label || arg}"`;
  if (a === 'invite_user') return `Invited ${e.target || 'a user'} as ${ROLE_NAME[arg] || arg}`;
  if (a === 'change_role') return `Changed ${e.target || 'a user'} to ${ROLE_NAME[arg] || arg}`;
  if (a === 'disable_user' || a === 'enable_user' || a === 'edit_user') return `${ACTION[a]}: ${e.target || 'a user'}`;
  return ACTION[e.action] || e.action.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
}

/** Same events as the server (src/notify/prefs.js eventsForCall), for the in-app bell. */
type CallLike = { emergency_tier: number | null; intent: string | null; outcome: string | null; follow_up_status: string | null; direction: string; last_text_at?: string | null };
export function callEvents(c: CallLike): string[] {
  const ev: string[] = [];
  if (c.emergency_tier || c.intent === 'emergency') ev.push('emergency_call');
  if (c.last_text_at && c.follow_up_status === 'open') ev.push('patient_text');
  if (c.outcome === 'needs_review') ev.push('failed_ai_call');
  if (c.outcome === 'failed') ev.push('failed_booking');
  if (c.intent === 'new_patient') ev.push('new_patient_inquiry');
  if (c.follow_up_status === 'open') ev.push('unresolved_task');
  if (c.outcome === 'abandoned' && c.direction !== 'outbound') ev.push('missed_call_recovery');
  if (c.outcome === 'booked' || c.outcome === 'rescheduled') ev.push('booking_made');
  return ev;
}
/** Does this person's role want this call in the bell? Offices that never set it up see everything, as before. */
export function wantsInApp(o: Office, c: CallLike) {
  const want = (o as RoleOffice).in_app;
  if (!want) return true;
  return callEvents(c).some((e) => want.includes(e));
}
