-- Svaraa Dental: PHI store schema.
-- Target: Amazon RDS for PostgreSQL (or Aurora) in a BAA-covered AWS account,
-- encrypted at rest with KMS, TLS enforced (rds.force_ssl=1), no public access.
-- NOTHING here goes into Supabase. Supabase keeps office settings only and,
-- optionally, PHI-free daily counts (see 002_supabase_metrics.sql).

create schema if not exists phi;
create extension if not exists pgcrypto;

-- One row per call (inbound or outbound).
create table phi.call_logs (
  id                   uuid primary key default gen_random_uuid(),
  office_id            uuid not null,                 -- = Supabase businesses.id (not PHI)
  retell_call_id       text not null unique,
  direction            text not null check (direction in ('inbound','outbound')),
  from_number          text,                          -- PHI (identifier linked to a dental office)
  to_number            text,
  started_at           timestamptz,
  ended_at             timestamptz,
  duration_seconds     integer,
  disconnection_reason text,
  language             text check (language in ('en','es','other')),
  intent               text check (intent in ('new_patient','existing_booking','reschedule_cancel','insurance','emergency','billing','records','other')),
  outcome              text check (outcome in ('booked','pending_confirmation','requested','message_taken','transferred','advised_er','info_only','abandoned','failed')),
  emergency_tier       smallint check (emergency_tier in (1,2,3)),
  nexhealth_patient_id text,                          -- set only after identity verification
  summary              text,                          -- PHI
  transcript           text,                          -- PHI; prefer Retell PII-redacted transcript
  recording_s3_key     text,                          -- s3://<phi-bucket>/recordings/<office>/<call>.wav (SSE-KMS)
  sentiment            text check (sentiment in ('positive','neutral','negative')),
  metrics_counted      boolean not null default false,   -- idempotency for PHI-free counters
  purge_after          timestamptz not null default (now() + interval '6 years'), -- set per office retention policy
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now()
);
create index on phi.call_logs (office_id, started_at desc);

-- Every tool call / state change during a call (audit trail; args are minimum-necessary).
create table phi.call_events (
  id          bigserial primary key,
  call_log_id uuid references phi.call_logs(id) on delete cascade,
  retell_call_id text not null,
  type        text not null,          -- e.g. tool.lookup_patient, tool.book_appointment, webhook.call_ended
  outcome     text,
  payload     jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now()
);
create index on phi.call_events (retell_call_id);

-- Opaque refs the LLM sees (pt_xxx, slot_xxx, appt_xxx) -> real ids. Short-lived.
create table phi.call_refs (
  retell_call_id text not null,
  ref            text not null,
  value          jsonb not null,
  expires_at     timestamptz not null default (now() + interval '1 day'),
  primary key (retell_call_id, ref)
);

-- Messages for the front desk (the "inbox").
create table phi.messages (
  id                 uuid primary key default gen_random_uuid(),
  office_id          uuid not null,
  retell_call_id     text,
  reason             text not null,
  urgency            text not null default 'normal' check (urgency in ('normal','high','emergency')),
  caller_name        text,
  callback_number    text,
  note               text,
  preferred_language text,
  status             text not null default 'new' check (status in ('new','in_progress','done')),
  handled_by         uuid,              -- staff user id
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
create index on phi.messages (office_id, status, created_at desc);

-- Booking attempts and their PMS write-back status (NexHealth is async).
create table phi.booking_attempts (
  id                       uuid primary key default gen_random_uuid(),
  office_id                uuid not null,
  retell_call_id           text,
  nexhealth_appointment_id text unique,
  nexhealth_patient_id     text,
  appointment_kind         text not null,
  start_time               timestamptz,
  preferred_times          jsonb,
  status                   text not null check (status in ('requested','pending','confirmed','failed','cancelled')),
  failure_reason           text,
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now()
);

-- TCPA consent ledger: one row per grant; revocation stamps revoked_at.
create table phi.contact_consents (
  id             uuid primary key default gen_random_uuid(),
  office_id      uuid not null,
  phone_e164     text not null,
  channel        text not null check (channel in ('sms','voice')),
  scope          text not null check (scope in ('appointments','appointments_and_recall','marketing')),
  consent_type   text not null check (consent_type in ('prior_express','prior_express_written')),
  source         text not null,      -- inbound_call | intake_form | web_form | sms_keyword | staff_entry
  evidence_ref   text,               -- retell_call_id, form id, or message sid
  disclosure_text text,              -- exact words the patient agreed to
  captured_at    timestamptz not null default now(),
  revoked_at     timestamptz,
  revocation_source text             -- STOP keyword, verbal on call, staff, etc.
);
create index on phi.contact_consents (office_id, phone_e164) where revoked_at is null;

-- Office-level opt-out / internal do-not-contact list (all channels unless channel set).
create table phi.opt_outs (
  office_id   uuid not null,
  phone_e164  text not null,
  channel     text not null default 'all' check (channel in ('all','sms','voice')),
  source      text not null,
  created_at  timestamptz not null default now(),
  primary key (office_id, phone_e164, channel)
);

-- Outbound attempts (for frequency caps + reporting).
create table phi.outreach_attempts (
  id                   uuid primary key default gen_random_uuid(),
  office_id            uuid not null,
  campaign             text not null,           -- hygiene_recall | unscheduled_treatment | lapsed_patient
  phone_e164           text not null,
  nexhealth_patient_id text,
  channel              text not null check (channel in ('sms','voice')),
  status               text not null,           -- queued | sent | delivered | answered | voicemail | failed | blocked
  block_reason         text,
  retell_call_id       text,
  created_at           timestamptz not null default now()
);
create index on phi.outreach_attempts (office_id, phone_e164, created_at desc);

-- HIPAA access audit: who viewed/exported what.
create table phi.access_log (
  id          bigserial primary key,
  actor       text not null,        -- staff user id or service name
  action      text not null,        -- view_call | play_recording | export | delete
  target_type text not null,
  target_id   text not null,
  ip          inet,
  created_at  timestamptz not null default now()
);

-- Retention job (run daily): delete expired refs; null out transcripts/recordings past policy.
-- delete from phi.call_refs where expires_at < now();
-- update phi.call_logs set transcript = null, summary = null, recording_s3_key = null
--   where purge_after < now() and transcript is not null;
