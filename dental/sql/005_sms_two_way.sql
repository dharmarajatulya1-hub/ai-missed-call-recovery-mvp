-- Two-way texting (src/sms/conversation.js, src/sms/auto-reply.js). Postgres store only; the live DynamoDB store needs no change.
-- Outgoing texts are rows in phi.messages (same table and encryption as caller messages): reason 'text_out' (staff) or 'text_auto'.
alter table phi.messages add column if not exists sent_by text;
alter table phi.messages add column if not exists send_status text check (send_status in ('sent','failed'));
alter table phi.messages add column if not exists send_error text;
alter table phi.call_logs add column if not exists last_text_out_at timestamptz;
alter table phi.call_logs add column if not exists last_auto_reply_at timestamptz;
alter table phi.call_logs add column if not exists ai_paused boolean not null default false;
alter table phi.call_logs add column if not exists auto_reply_count integer not null default 0;
alter table phi.call_logs add column if not exists auto_handoff_sent boolean not null default false;
alter table phi.call_logs add column if not exists auto_emergency_sent boolean not null default false;
