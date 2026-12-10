-- Incoming texts (src/sms/inbound.js). Postgres store only; the live DynamoDB store needs no change.
-- A text from a number with no earlier call starts a "Text message" thread row with direction 'sms'.
alter table phi.call_logs drop constraint if exists call_logs_direction_check;
alter table phi.call_logs add constraint call_logs_direction_check check (direction in ('inbound','outbound','sms'));
alter table phi.call_logs add column if not exists last_text_at timestamptz;
