import { accessToken, login } from './auth';
import { ApiError, type Office } from './api';
import { LAB_STATUS } from './lab-api';

/* Settings > People, Roles, Alerts; Activity log (server: src/dashboard/team-api.js). */

async function call<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const res = await fetch(path, { method, body: body === undefined ? undefined : JSON.stringify(body),
    headers: { authorization: 'Bearer ' + await accessToken(), 'content-type': 'application/json' } });
  if (res.status === 401) { sessionStorage.removeItem('at'); sessionStorage.removeItem('exp'); await login(); }
  if (!res.ok) throw new ApiError(path + ' ' + res.status, res.status, await res.json().catch(() => null));
  return res.json();
}

export type Perm = 'view_calls' | 'play_recordings' | 'manage_appointments' | 'view_insights' | 'manage_lab' | 'change_ai' | 'launch_campaigns' | 'view_billing' | 'manage_users' | 'view_activity';
export type RoleKey = 'practice_owner' | 'office_manager' | 'receptionist' | 'dentist' | 'billing_staff';
/** /api/me office with the role fields the server adds. */
export type RoleOffice = Office & { role_label?: string; perms?: Perm[]; in_app?: string[] };
export const officePerms = (o: Office) => new Set((o as RoleOffice).perms || []);

export type TeamUser = { sub: string; name: string; email: string; role: RoleKey; active: boolean; phone: string; invited_at: string | null; invited_by: string | null };
export type Team = {
  users: TeamUser[]; roles: { key: RoleKey; label: string }[]; super_admin_label: string; permissions: { key: Perm; label: string }[];
  matrix: Record<RoleKey, Perm[]>; me: string; can_assign_owner: boolean; locked_roles: RoleKey[]; invites_on: boolean;
};
export type Channel = 'in_app' | 'text' | 'email';
export type NotifyPrefs = {
  saved: boolean; roles: Record<RoleKey, Record<string, Channel[]>>; numbers: { number: string; label: string; events: string[] }[];
  events: { key: string; label: string }[]; channels: Channel[]; roles_list: { key: RoleKey; label: string }[]; texts_on: boolean; emails_on: boolean;
};
export type AuditEntry = { at: string; who: string; action: string; target_type: string; target: string | null; call_id?: string | null };

const o = (id: string) => `/api/offices/${id}`;
export const teamApi = {
  team: (office: string) => call<Team>(`${o(office)}/team`),
  invite: (office: string, b: { name: string; email: string; role: RoleKey; phone?: string }) => call<{ user: TeamUser; email_sent: boolean }>(`${o(office)}/users`, 'POST', b),
  update: (office: string, sub: string, b: Partial<Pick<TeamUser, 'role' | 'active' | 'name' | 'phone'>>) => call<{ user: TeamUser }>(`${o(office)}/users/${sub}`, 'POST', b),
  saveRoles: (office: string, matrix: Record<string, Perm[]>, seen: Record<string, Perm[]>) => call<{ matrix: Team['matrix'] }>(`${o(office)}/roles`, 'PUT', { matrix, seen }),
  prefs: (office: string) => call<NotifyPrefs>(`${o(office)}/notifications`),
  savePrefs: (office: string, b: Partial<Pick<NotifyPrefs, 'roles' | 'numbers'>>) => call<NotifyPrefs>(`${o(office)}/notifications`, 'PUT', b),
  audit: (office: string, days = 7, kind = 'all') => call<{ entries: AuditEntry[] }>(`${o(office)}/audit?days=${days}&kind=${kind}`)
};

const ACTION: Record<string, string> = {
  pause_ai: 'Paused the AI', pause_ai_failed: 'Tried to pause the AI (failed)', resume_ai: 'Turned the AI back on', resume_ai_failed: 'Tried to turn the AI back on (failed)',
  retention_keep: 'Set recordings to be kept', cleanup_recordings: 'Deleted old recordings and transcripts',
  view_call: 'Opened a call', list_calls: 'Opened the call list', export_calls: 'Exported calls', play_recording: 'Played a recording',
  add_note: 'Added a note', assign_call: 'Took a call-back', unassign_call: 'Released a call-back', send_text: 'Texted a patient', send_text_failed: 'Tried to text a patient (failed)', ai_take_over: 'Took over a text conversation', ai_hand_back: 'Handed a text conversation back',
  view_schedule: 'Opened the schedule', view_office_settings: 'Opened the settings', update_office_settings: 'Changed the settings',
  view_users: 'Opened People', update_roles: 'Changed role permissions', update_notifications: 'Changed alerts', view_audit_log: 'Opened the activity log',
  disable_user: 'Turned off access for', enable_user: 'Turned on access for', edit_user: 'Edited', admin_usage: 'Opened usage',
  list_verifications: 'Opened insurance checks', view_verification: 'Opened an insurance check', run_verification: 'Ran insurance checks', text_counts: 'Opened text counts',
  follow_up_booked: 'Marked a call booked', follow_up_called_back: 'Marked a call called back', follow_up_closed: 'Marked a call done', follow_up_open: 'Reopened a call',
  list_lab_cases: 'Opened the lab cases', create_lab_case: 'Added a lab case', view_lab_case: 'Opened a lab case', update_lab_case: 'Edited a lab case',
  add_lab_file: 'Attached a file to a lab case', view_lab_file: 'Opened a lab case file', remove_lab_file: 'Removed a file from a lab case',
  share_lab_case: 'Made a lab link', stop_lab_share: 'Turned off a lab link', send_lab_message: 'Messaged the lab',
  lab_opened_case: 'Signed in to a lab case with the code', lab_viewed_case: 'Viewed a lab case', lab_viewed_file: 'Opened a lab case file', lab_sent_message: 'Messaged the office', lab_wrong_code: 'Entered a wrong code for a lab link',
  list_campaigns: 'Opened campaigns', view_campaign: 'Opened a campaign', create_campaign: 'Added a campaign', campaign_running: 'Started or resumed a campaign', campaign_paused: 'Paused a campaign', campaign_cancelled: 'Cancelled a campaign',
  callback_reached: 'Logged a call-back (reached)', callback_no_answer: 'Logged a call-back (no answer)', callback_voicemail: 'Logged a call-back (voicemail)'
};
const ROLE_NAME: Record<string, string> = { practice_owner: 'owner', office_manager: 'office manager', receptionist: 'front desk', dentist: 'dentist', billing_staff: 'billing' };
export function actionText(e: AuditEntry) {
  const [a, arg] = e.action.split(':');
  if (a === 'retention_days') return `Set recordings and transcripts to be deleted after ${arg} days`;
  if (a === 'lab_status' || a === 'lab_set_status') return `Set a lab case to "${LAB_STATUS[arg as keyof typeof LAB_STATUS]?.label || arg}"`;
  if (a === 'invite_user') return `Invited ${e.target || 'a person'} as ${ROLE_NAME[arg] || arg}`;
  if (a === 'change_role') return `Changed ${e.target || 'a person'} to ${ROLE_NAME[arg] || arg}`;
  if (a === 'disable_user' || a === 'enable_user' || a === 'edit_user') return `${ACTION[a]} ${e.target || 'a person'}`;
  return ACTION[e.action] || e.action.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
}
