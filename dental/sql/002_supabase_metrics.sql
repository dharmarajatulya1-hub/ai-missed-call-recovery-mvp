-- OPTIONAL, for the existing Supabase project. PHI-free daily counts per office so
-- the current dashboard/digest can keep working without patient data.
-- Do NOT add caller numbers, names, transcripts or summaries here.
-- Office dental settings need no migration: they live in businesses.ai_config->'dental'.
create table if not exists public.dental_daily_metrics (
  business_id    uuid not null references public.businesses(id),
  day            date not null,
  calls          integer not null default 0,
  after_hours    integer not null default 0,
  booked         integer not null default 0,
  requested      integer not null default 0,
  messages       integer not null default 0,
  emergencies    integer not null default 0,
  spanish_calls  integer not null default 0,
  primary key (business_id, day)
);
alter table public.dental_daily_metrics enable row level security;
