import { accessToken } from './auth';
import { ApiError } from './api';

/* Pause Ava (server: src/voice/pause.js) and how long recordings are kept (src/jobs/cleanup.js). */

async function call<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const res = await fetch(path, { method, body: body === undefined ? undefined : JSON.stringify(body),
    headers: { authorization: 'Bearer ' + await accessToken(), 'content-type': 'application/json' } });
  if (!res.ok) throw new ApiError(path + ' ' + res.status, res.status, await res.json().catch(() => null));
  return res.json();
}

export type PauseLength = '1h' | 'today' | 'until_resumed';
export type PauseState = {
  available: boolean; reason?: 'not_set_up' | 'not_configured'; paused: boolean; unsure: boolean; number: string | null; until: string | null; by: string | null; at: string | null;
  /** The job that ends a timed pause is running. When not, only "until we turn it back on" is offered. */
  timers: boolean;
  can_change: boolean; can_change_number: boolean;
};
export type Retention = {
  ready: boolean; days: number | null; starts_at: string | null; changed_at: string | null; changed_by: string | null; last_run: string | null; removed: number;
  min_days: number; max_days: number; suggested_days: number;
};

export const safetyApi = {
  pause: (office: string) => call<PauseState>(`/api/offices/${office}/ai-pause`),
  setPause: (office: string, b: { paused: boolean; duration?: PauseLength; number?: string }) => call<PauseState>(`/api/offices/${office}/ai-pause`, 'POST', b),
  retention: (office: string) => call<Retention>(`/api/offices/${office}/retention`),
  setRetention: (office: string, days: number | null) => call<Retention>(`/api/offices/${office}/retention`, 'PUT', { days })
};

const PAUSE_ERR: Record<string, string> = {
  bad_number: 'Add a US phone number to ring.', number_is_ai_line: 'That number is answered by an AI. Pick a phone your team answers.',
  busy: 'Someone else is changing this right now. Try again in a minute.', pause_failed: 'Could not pause. Your AI is still answering. Svaraa has been told.',
  resume_failed: 'Could not turn it back on yet. Calls still ring your team. We keep trying every 5 minutes, and Svaraa has been told.',
  timer_off: 'Timed pauses are not working right now. Pick “Until we turn it back on”.',
  not_set_up: 'Pausing is not set up for this office yet.', not_configured: 'Pausing is not set up for this office yet.', forbidden: 'Your role does not allow this.'
};
export const pauseError = (e: unknown) => {
  const b = (e as ApiError)?.body as { error?: string; unsure?: boolean } | null;
  if (b?.unsure && b.error === 'pause_failed') return 'Something went wrong and we could not check who is answering. Call your office line to be sure. Svaraa has been told.';
  return PAUSE_ERR[b?.error || ''] || 'Something went wrong. Try again.';
};
