-- Svaraa Dental: request mode + calls dashboard. Runs after 001_phi_schema.sql in
-- the same BAA-covered RDS database. Nothing here goes into Supabase.

-- What the dashboard list shows per call.
alter table phi.call_logs
  add column if not exists caller_name      text,          -- PHI: as said on the call
  add column if not exists reason           text,          -- short label, e.g. "New patient: Cleaning / checkup (cleaning)"
  add column if not exists follow_up_status text not null default 'none'
    check (follow_up_status in ('none','open','booked','called_back','closed')),
  add column if not exists follow_up_by     uuid,          -- phi.staff_members.id
  add column if not exists follow_up_at     timestamptz,
  add column if not exists alert_sent_at    timestamptz;   -- idempotency for the PHI-free email alert
create index if not exists call_logs_followup_idx on phi.call_logs (office_id, follow_up_status, started_at desc);

-- Request-mode details (status 'requested' rows have no PMS ids).
alter table phi.booking_attempts
  add column if not exists patient_name      text,
  add column if not exists callback_number   text,
  add column if not exists is_new_patient    boolean,
  add column if not exists insurance_carrier text,
  add column if not exists reason            text;

-- Who can sign in to the dashboard, and which offices they see.
-- cognito_sub is the Cognito user pool "sub" claim. One row per (user, office),
-- so an owner of five locations has five rows.
create table if not exists phi.staff_members (
  id          uuid primary key default gen_random_uuid(),
  cognito_sub text not null,
  email       text not null,
  office_id   uuid not null,                 -- = Supabase businesses.id
  role        text not null default 'front_desk' check (role in ('owner','front_desk')),
  active      boolean not null default true,
  created_at  timestamptz not null default now(),
  unique (cognito_sub, office_id)
);

-- Call notes and "who handled it" history (PHI: note text). Each capped at 200 entries by the app.
alter table phi.call_logs
  add column if not exists notes   jsonb not null default '[]'::jsonb,   -- [{id, at, by, text}]
  add column if not exists history jsonb not null default '[]'::jsonb;   -- [{at, by, action}]
