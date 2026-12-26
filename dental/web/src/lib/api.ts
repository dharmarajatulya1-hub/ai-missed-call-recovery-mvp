import { accessToken, login } from './auth';

export class ApiError extends Error { status: number; body: unknown; constructor(m: string, s: number, b: unknown) { super(m); this.status = s; this.body = b; } }

async function call<T>(path: string, opts: RequestInit = {}): Promise<T> {
  const res = await fetch(path, { ...opts, headers: { ...(opts.headers || {}), authorization: 'Bearer ' + await accessToken(), 'content-type': 'application/json' } });
  if (res.status === 401) { sessionStorage.removeItem('at'); sessionStorage.removeItem('exp'); await login(); }
  if (!res.ok) throw new ApiError(path + ' ' + res.status, res.status, await res.json().catch(() => null));
  return res.json();
}
const post = <T>(path: string, body: unknown) => call<T>(path, { method: 'POST', body: JSON.stringify(body) });
const qs = (o: Record<string, string | number | undefined | null>) => {
  const p = new URLSearchParams(); for (const [k, v] of Object.entries(o)) if (v != null && v !== '') p.set(k, String(v));
  const s = p.toString(); return s ? '?' + s : '';
};

export type FollowUp = 'none' | 'open' | 'booked' | 'called_back' | 'closed';
export type Office = { id: string; name: string; role: string; booking_mode: string; ai_name?: string; timezone: string; business_hours: Record<string, { start?: string; end?: string; closed?: boolean }> | null; verification: boolean; verify_try?: boolean; verify_sandbox?: boolean };
export type TryOptions = { payers: { id: string; label: string }[]; categories: { key: string; label: string }[] };
export type Me = { email: string; offices: Office[]; is_admin: boolean; editable_offices: { id: string; name: string }[]; try_options?: TryOptions };
export type CallRow = {
  id: string; office_id: string; retell_call_id: string; direction: 'inbound' | 'outbound' | 'sms'; from_number: string | null; started_at: string;
  duration_seconds: number | null; caller_name: string | null; reason: string | null; intent: string | null; outcome: string | null;
  emergency_tier: number | null; office_emailed?: boolean; paged_at?: string | null; page_acked_at?: string | null; summary: string | null; follow_up_status: FollowUp | null; follow_up_at: string | null; language: string | null;
  sentiment?: 'positive' | 'neutral' | 'negative' | null; campaign_name: string | null; campaign_type: string | null;
  assigned_to: string | null; assigned_at: string | null; callback_count: number | null; last_callback_at: string | null; last_callback_result: string | null;
  last_text_at?: string | null; last_text_out_at?: string | null; last_auto_reply_at?: string | null; ai_paused?: boolean | null;
  /** A visit or change the practice system has not confirmed (15 minutes or more). */
  booking_stuck?: boolean; recording_deleted_at?: string | null;
};
export type TextMessage = {
  id: string; reason: string | null; urgency: string | null; caller_name: string | null; callback_number: string | null; note: string | null; status: string; created_at?: string;
  sent_by?: string | null; send_status?: 'sent' | 'failed' | null; send_error?: string | null;
};
export type TextingState = {
  can_send: boolean; reason: 'sending_off' | 'no_number' | 'opted_out' | 'quiet_hours' | null; max: number; window: { start: string; end: string };
  auto_reply: boolean; ai_paused: boolean; auto_replies: number;
};
export type BookingRequest = {
  id: string; status: string; appointment_kind: string | null; patient_name: string | null; callback_number: string | null;
  is_new_patient: boolean | null; insurance_carrier: string | null; reason: string | null; preferred_times: string[] | null; start_time?: string | null; created_at?: string | null;
};
export type CallDetail = {
  call: CallRow & { transcript: string | null; has_recording: boolean; ended_at: string | null; disconnection_reason: string | null; to_number: string | null };
  notes: { id: string; at: string; by: string; text: string }[];
  history: { at: string; by: string; action: string }[];
  requests: BookingRequest[];
  messages: TextMessage[];
  texting?: TextingState;
};
export type Revenue = {
  days: number; totals: { calls: number; after_hours: number; won: number; won_by_ai: number; won_by_team: number; won_from_outreach: number;
    new_patients: number; pipeline: number; kept: number; estimated_value: number; pipeline_value: number };
  values: Record<string, number> | null; estimate: true;
};
export type SheetRow = {
  id: string; visit_date: string; visit_start: string | null; appointment_type: string | null; patient_name: string | null; payer_name: string | null;
  status: 'green' | 'yellow' | 'red' | string; reasons: string[]; needs_call: boolean; review_status: string | null; checked_at: string | null; reused: boolean;
};
type Val<T> = { value: T; source?: string } | null;
export type Sheet = {
  id: string; visit_date: string; visit_start: string | null; appointment_type: string | null; status: string; reasons: string[]; call_for?: string[];
  patient: { name: string | null; dob?: string | null; is_new?: boolean } | null; payer: { id: string | null; name: string | null } | null;
  subscriber?: { member_id?: Val<string>; relationship?: string | null } | null;
  plan?: { status?: Val<string>; plan_name?: Val<string> | null; group_number?: Val<string> | null } | null;
  money?: Record<string, Val<number>>; coverage?: Record<string, Val<number>>; general_coinsurance?: Val<number>;
  frequencies?: { label?: string; text?: string }[]; notes?: string[]; errors?: unknown[]; checked_at: string | null;
  review: { status: string; note: string | null; by: string; at: string } | null;
};
export type Campaign = {
  id: string; office_id: string; name: string; status: string; created_at: string; created_by: string; started_at?: string | null;
  sources?: { file: string; vendor?: string; report?: string; rows: number; added: number }[]; target_count: number; channel: string; max_attempts?: number;
  summary: { total: number; queued: number; dialing: number; called: number; reached: number; requested: number; callback: number; voicemail: number;
    no_answer: number; retrying: number; opted_out: number; failed: number; blocked: number; blocked_reasons?: Record<string, number>; by_status?: Record<string, number> };
  consent_attested?: boolean; attested_by?: string | null;
};
export type OutreachInfo = {
  status: { enabled: boolean; live: boolean; test_numbers: number; agent_configured: boolean; per_tick: number };
  can_manage: string[]; channels: Record<string, { voice: boolean; sms: boolean }>; campaigns: Campaign[]; attestation_text?: string; max_rows?: number;
};
export type CampaignTarget = {
  id: string; first_name: string; last_name: string | null; phone: string; campaign: string; due_date: string | null; pms_ref: string | null; status: string;
  attempts: number; last_result: string | null; block_reason: string | null; next_attempt_at: string | null; last_attempt_at: string | null; has_dob: boolean;
};
export type CampaignDetail = { campaign: Campaign; summary: Campaign['summary']; can_manage: boolean; targets: CampaignTarget[] };
export type ImportFile = { file: string; error?: string; vendor?: string; report?: string; kind?: string; rows?: number; added?: number;
  skipped?: Record<string, number>; columns?: string[] };
export type ImportResult = { campaign: Campaign; files: ImportFile[]; added: number; warning: string | null };
export type Totals = { calls: number; answered_by_ai: number; to_team: number; hung_up: number; booked: number; moved: number; cancelled: number; value: number };
type Bucket = { n: number; value: number };
export type Overview = {
  range: string; bucket: 'hour' | 'day'; labels: (number | string)[]; from: string; to: string; prev_from: string; prev_to: string;
  now: Totals; prev: Totals; series: Record<keyof Totals, number[]>; prev_calls: number[];
  by_hour: { hour: number; inbound: number; outbound: number; ai: number; team: number; hung_up: number }[];
  resolution: { ai: number; team: number; needs_call_back: number; hung_up: number }; prev_resolution: Overview['resolution'];
  topics: Record<string, number>;
  topic_detail: Record<string, { n: number; booked: number; prev: number }>;
  hours: Record<'open' | 'closed', { n: number; booked: number }>;
  visits: { booked: number; requested_open: number; moved: number; cancelled: number; booked_by_ai: number; booked_by_team: number };
  value: { total: number; after_hours: Bucket; by_ava_open_hours: Bucket; by_team: Bucket; from_outreach: Bucket; waiting: Bucket };
  funnel: { calls: number; answered: number; ai_alone: number; visit: number };
  heat: { days: string[]; bands: [number, number][]; grid: number[][] };
  quality: { avg_seconds: number | null; languages: Record<string, number>; sentiment: { positive: number; neutral: number; negative: number }; after_hours: number; urgent: number; new_patients: number };
  values: Record<string, number>; estimate: true; timezone: string;
};
export type ScheduleAppt = {
  id: string; start_time: string; end_time: string; patient_name: string | null; is_new_patient: boolean; kind: string | null;
  provider_id: string | null; provider_name: string | null; operatory_id: string | null; confirmed: boolean; checked_in: boolean; no_show?: boolean; booked_by_ai: boolean; booking_status: string | null;
  patient_id?: string | null; operatory_name?: string | null; location_name?: string | null;
  status?: ApptStatus; cancelled?: boolean; booked_by?: 'ai' | 'office'; call_id?: string | null;
  note?: string | null; created_at?: string | null; confirmed_at?: string | null; cancelled_at?: string | null;
};
export type ApptStatus = 'scheduled' | 'confirmed' | 'checked_in' | 'completed' | 'no_show' | 'cancelled';
export type Schedule = { connected: boolean; source?: 'live' | 'sandbox' | 'mock'; timezone: string; from?: string; days?: number; appointments: ScheduleAppt[]; names_pending?: number };
export type Settings = {
  id: string; name: string; timezone: string; booking_mode: string;
  business_hours: Record<string, { start?: string; end?: string; closed?: boolean }>;
  estimated_tokens?: number; token_budget?: number;
  dental: {
    ai_name?: string; address?: string; recording_enabled?: boolean; default_language?: string; weekly_summary?: boolean;
    insurance_notes?: string; new_patient_offer?: string; payment_options?: string; cancellation_policy?: string; parking_notes?: string;
    emergency_policy?: string; faq?: string; approved_first_aid?: string[];
    on_call?: { enabled?: boolean; transfer_number?: string; mode?: string; callback_minutes?: number };
    staff_transfer?: { enabled?: boolean; number?: string };
    pause?: { enabled?: boolean; ai_number?: string };
    visit_values?: Record<string, number>;
    booking_rules?: { bookable_kinds?: string[]; self_cancel?: boolean; self_reschedule?: boolean; change_min_hours?: number };
    texting?: { missed_call_textback?: boolean; reminders?: boolean; auto_reply?: boolean; booking_confirmation?: boolean };
    outreach?: { from_number?: string; callback_number?: string; holidays?: string[]; channels?: { voice?: boolean; sms?: boolean } };
    accepted_insurance?: string[]; providers?: string[]; services?: string[];
  };
};

export type Usage = {
  range: { since: string; days: number; timezone: string };
  totals: { calls: number; minutes: number; avg_duration_seconds: number; cost_usd: number; cost_per_call_usd: number | null; cost_per_minute_usd: number | null;
    calls_with_cost: number; llm_tokens: number; avg_tokens_per_call: number | null; latency_p50_ms: number | null };
  by_day: { date: string; calls: number; minutes: number; cost_usd: number }[];
  by_office: { office_id: string; name: string; calls: number; minutes: number; cost_usd: number; llm_tokens: number; follow_ups: number; urgent: number }[];
  by_product: { product: string; cost_usd: number }[];
  outcomes: Record<string, number>;
};

export const api = {
  me: () => call<Me>('/api/me'),
  calls: (o: { office_id?: string; status?: string; before?: string; limit?: number; purpose?: 'export' }) => call<{ calls: CallRow[] }>('/api/calls' + qs(o)).then((r) => r.calls),
  call: (id: string) => call<CallDetail>(`/api/calls/${id}`),
  followUp: (id: string, status: FollowUp) => post<{ id: string; follow_up_status: FollowUp }>(`/api/calls/${id}/follow-up`, { status }),
  note: (id: string, text: string) => post<{ note: CallDetail['notes'][number] }>(`/api/calls/${id}/notes`, { text }),
  recording: (id: string) => call<{ url: string }>(`/api/calls/${id}/recording`),
  assign: (id: string, to: 'me' | null | string) => post<{ assigned_to: string | null }>(`/api/calls/${id}/assign`, { to }),
  /** Take over from the AI (pause automated text replies in this conversation) or hand it back. */
  aiPause: (id: string, paused: boolean) => post<{ id: string; ai_paused: boolean }>(`/api/calls/${id}/ai`, { paused }),
  people: (officeId: string) => call<{ people: { email: string; name: string; role: string }[] }>(`/api/offices/${officeId}/people`).then((r) => r.people),
  callback: (id: string, result: 'reached' | 'no_answer' | 'voicemail') =>
    post<{ callback_count: number; last_callback_at: string; last_callback_result: string }>(`/api/calls/${id}/callback`, { result }),
  text: (id: string, text: string) => post<{ message: TextMessage }>(`/api/calls/${id}/text`, { text }),
  textSummary: (office_id: string) => call<{ today: { received: number; sent: number; auto: number; failed: number }; auto_reply: boolean; sending: boolean }>('/api/texts/summary' + qs({ office_id })),
  schedule: (office_id: string, from: string, days: number) => call<Schedule>('/api/schedule' + qs({ office_id, from, days })),
  overview: (office_id: string, range: string) => call<Overview>('/api/overview' + qs({ office_id, range })),
  revenue: (office_id: string, days: number) => call<Revenue>('/api/revenue' + qs({ office_id, days })),
  verifications: (office_id: string) => call<{ from: string; to: string; enabled: boolean; sheets: SheetRow[] }>('/api/verifications' + qs({ office_id })),
  sheet: (office: string, id: string) => call<{ sheet: Sheet }>(`/api/verifications/${office}/${encodeURIComponent(id)}`),
  review: (office: string, id: string, status: 'verified' | 'needs_attention' | 'called_payer') =>
    post<{ review: Sheet['review'] }>(`/api/verifications/${office}/${encodeURIComponent(id)}/review`, { status }),
  outreach: (office_id: string) => call<OutreachInfo>('/api/outreach' + qs({ office_id })),
  campaign: (id: string) => call<CampaignDetail>(`/api/campaigns/${id}`),
  createCampaign: (b: { office_id: string; name: string; attest: boolean; channel: 'sms' | 'voice'; files: { name: string; text: string }[] }) => post<ImportResult>('/api/campaigns', b),
  campaignStatus: (id: string, status: 'running' | 'paused' | 'cancelled') => post<{ campaign: Campaign }>(`/api/campaigns/${id}/status`, { status }),
  settings: (office: string) => call<Settings>(`/api/offices/${office}/settings`),
  saveSettings: (office: string, body: unknown) => call<Settings>(`/api/offices/${office}/settings`, { method: 'PUT', body: JSON.stringify(body) }),
  usage: (days: number) => call<Usage>('/api/admin/usage' + qs({ days })),
  sandboxCheck: (office_id: string) => post<{ summary: { checked: number; failed: number; errors?: string[] } }>('/api/verifications/sandbox', { office_id }),
  tryCheck: (body: Record<string, string>) => post<{ sheet_id: string; status: string; errors?: string[]; reasons?: string[] }>('/api/verifications/try', body)
};

/** Up to `pages` x 200 most recent calls for an office (enough for 30 days at a small practice). */
export async function recentCalls(office_id: string, sinceIso: string, pages = 5): Promise<CallRow[]> {
  const out: CallRow[] = []; let before: string | undefined;
  for (let i = 0; i < pages; i++) {
    const got = await api.calls({ office_id, limit: 200, before });
    out.push(...got);
    if (got.length < 200 || (got.at(-1)?.started_at || '') < sinceIso) break;
    before = got.at(-1)!.started_at;
  }
  return out;
}
