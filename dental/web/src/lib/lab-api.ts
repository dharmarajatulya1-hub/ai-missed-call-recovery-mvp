import { accessToken } from './auth';
import { ApiError } from './api';
import type { Tone } from './format';

/* The Lab tab (server: src/dashboard/lab-api.js). */

export type LabStatus = 'to_send' | 'sent' | 'in_progress' | 'shipped' | 'received' | 'done' | 'cancelled';
export const LAB_STATUS: Record<LabStatus, { label: string; tone: Tone }> = {
  to_send: { label: 'Not sent yet', tone: 'grey' },
  sent: { label: 'Sent to lab', tone: 'blue' },
  in_progress: { label: 'Lab is working on it', tone: 'blue' },
  shipped: { label: 'On its way back', tone: 'amber' },
  received: { label: 'Back in the office', tone: 'green' },
  done: { label: 'Finished', tone: 'grey' },
  cancelled: { label: 'Cancelled', tone: 'grey' }
};
export const isFinished = (s: LabStatus) => s === 'done' || s === 'cancelled';

export type LabFields = { patient_name: string; lab_name: string; lab_email: string; lab_phone: string; item: string; teeth: string; shade: string; instructions: string; due_date: string };
export type LabCase = LabFields & {
  id: string; office_id: string; status: LabStatus; status_by?: 'office' | 'lab'; sample: boolean; created_at: string; created_by: string; updated_at: string;
  unread: boolean; late: boolean;
  share: { on: boolean; locked: boolean; made: boolean; expires_at: string | null; created_at: string | null; created_by: string | null; opened_at: string | null };
};
export type LabFile = { id: string; name: string; type: string; size: number; at: string; by?: string };
export type LabMessage = { id: string; from: 'office' | 'lab'; by?: string; text: string; at: string };
export type LabDetail = { case: LabCase; files: LabFile[]; messages: LabMessage[]; samples_only: boolean };
export type GuestCase = {
  office: { name: string };
  case: Omit<LabFields, 'lab_email' | 'lab_phone'> & { status: LabStatus; sample: boolean; updated_at: string };
  files: LabFile[]; messages: LabMessage[]; can_set: LabStatus[];
};

async function send<T>(token: string | null, path: string, method = 'GET', body?: unknown): Promise<T> {
  const res = await fetch(path, { method, body: body === undefined ? undefined : JSON.stringify(body),
    headers: { ...(token ? { authorization: 'Bearer ' + token } : {}), 'content-type': 'application/json' } });
  if (!res.ok) throw new ApiError(path + ' ' + res.status, res.status, await res.json().catch(() => null));
  return res.json();
}
const call = async <T>(path: string, method?: string, body?: unknown) => send<T>(await accessToken(), path, method, body);
const one = (c: Pick<LabCase, 'office_id' | 'id'>) => `/api/lab/cases/${c.office_id}/${c.id}`;
type Ref = Pick<LabCase, 'office_id' | 'id'>;

export const labApi = {
  summary: (office: string) => call<{ unread: number; overdue: number }>(`/api/lab/summary?office_id=${office}`),
  list: (office: string) => call<{ cases: LabCase[]; samples_only: boolean }>(`/api/lab/cases?office_id=${office}`),
  create: (office: string, f: LabFields, sample: boolean) => call<{ case: LabCase }>('/api/lab/cases', 'POST', { ...f, office_id: office, sample }),
  get: (c: Ref) => call<LabDetail>(one(c)),
  version: (c: Ref) => call<{ updated_at: string }>(`${one(c)}/version`),
  save: (c: Ref, f: LabFields, sample: boolean) => call<{ case: LabCase; link_ended: boolean }>(one(c), 'PUT', { ...f, sample }),
  status: (c: Ref, status: LabStatus) => call<{ case: LabCase }>(`${one(c)}/status`, 'POST', { status }),
  addFile: async (c: Ref, file: File) => call<{ file: LabFile }>(`${one(c)}/files`, 'POST', { name: file.name, data: await base64(file) }),
  removeFile: (c: Ref, id: string) => call<{ ok: true }>(`${one(c)}/files/${id}/remove`, 'POST', {}),
  fileUrl: (c: Ref, id: string) => call<{ url: string }>(`${one(c)}/files/${id}`).then((r) => r.url),
  message: (c: Ref, text: string) => call<{ message: LabMessage }>(`${one(c)}/messages`, 'POST', { text }),
  share: (c: Ref) => call<{ case: LabCase; token: string; code: string }>(`${one(c)}/share`, 'POST', {}),
  stopShare: (c: Ref) => call<{ case: LabCase }>(`${one(c)}/share/stop`, 'POST', {})
};

const g = '/api/lab-share';
export const guestApi = {
  open: (token: string, code: string) => send<{ session: string }>(null, `${g}/open`, 'POST', { token, code }).then((r) => r.session),
  get: (s: string) => send<GuestCase>(s, `${g}/case`),
  version: (s: string) => send<{ updated_at: string }>(s, `${g}/version`),
  fileUrl: (s: string, id: string) => send<{ url: string }>(s, `${g}/files/${id}`).then((r) => r.url),
  message: (s: string, text: string) => send<{ message: LabMessage }>(s, `${g}/messages`, 'POST', { text }),
  status: (s: string, status: LabStatus) => send<{ status: LabStatus }>(s, `${g}/status`, 'POST', { status })
};

function base64(file: File): Promise<string> {
  return new Promise((ok, fail) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result).split(',')[1] || '');
    r.onerror = () => fail(new Error('unreadable'));
    r.readAsDataURL(file);
  });
}

/** Opens a file link in a new tab. The tab is opened first, inside the click, or the browser blocks it as a pop-up. */
export async function openFile(getUrl: () => Promise<string>) {
  const tab = window.open('', '_blank');
  if (tab) tab.opener = null;
  try { const url = await getUrl(); if (tab) tab.location.replace(url); else location.assign(url); }
  catch (e) { tab?.close(); throw e; }
}

export const FILE_MAX = 4 * 1024 * 1024;
const ERR: Record<string, string> = {
  sample_only: 'Only sample patients can be added for now.', bad_file: 'Could not read that file.', bad_file_type: 'Use a PDF, JPG or PNG file.', file_too_big: 'Files can be up to 4 MB.',
  too_many_files: 'A case can hold 20 files.', files_unavailable: 'File storage is not available right now.', file_not_saved: 'The file was not saved. Try again.',
  case_closed: 'This case is finished. Change its status first.', bad_text: 'Messages can be up to 2,000 characters.', too_many_messages: 'This case has reached its message limit.', already_back: 'The office already has this case back.', changed: 'The office just changed this case. Here is the latest.'
};
export function labError(e: unknown) {
  const b = (e instanceof ApiError ? e.body : null) as { error?: string; errors?: string[] } | null;
  return b?.errors?.[0] || ERR[b?.error || ''] || 'Something went wrong. Try again.';
}

export const dueText = (d: string) => (d ? new Date(d + 'T12:00:00').toLocaleDateString([], { month: 'short', day: 'numeric' }) : 'No due date');
export const sizeText = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

/** Quietly asks "has anything changed?" every 20 seconds while the page is in view. */
export const POLL_MS = 20000;
