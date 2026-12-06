# Svaraa Dental (starter)

A separate, HIPAA-minded call path for dental offices. It does **not** touch the live
Vapi/Vercel flow in the rest of this repo; existing customers keep running as they are.

```
Caller ──► Retell number ──► Retell agent (STT + LLM + TTS, under Retell BAA)
                                 │  call_inbound        ──► POST /retell/inbound   → office settings (Supabase, no PHI)
                                 │  custom functions    ──► POST /retell/tools/:n  → NexHealth (Dentrix / Eaglesoft / Open Dental)
                                 │  call_* webhooks     ──► POST /retell/events    → PHI store (RDS Postgres + S3, AWS BAA)
NexHealth ── appointment_insertion.complete ──────────► POST /nexhealth/webhook → marks booking confirmed
```

Everything runs against in-memory mocks. Zero npm dependencies, Node 18+.

```bash
cd dental
npm test           # 24 tests: signatures, inbound vars, booking, emergencies, events, TCPA gate, SMS
npm run simulate   # narrated fake calls: new-patient booking + after-hours knocked-out tooth
npm run dev        # local server on :8787 with mocks (signature check off; never in production)
PUBLIC_BASE_URL=https://your-api npm run print-agent   # Retell LLM + agent JSON to create
```

## What's here

| Path | What it does |
|---|---|
| `src/prompts/receptionist.js` | Inbound dental receptionist prompt (new patients, existing patients, insurance, emergency triage, AI + recording disclosure, Spanish) and the Retell tool definitions |
| `src/prompts/reactivation.js` | Outbound recall agent, voicemail script, SMS templates, Retell create-call body |
| `src/retell/verify.js` | `X-Retell-Signature` check (HMAC-SHA256 of raw body + timestamp, 5-minute window) |
| `src/retell/inbound.js` | Office lookup by dialed number → dynamic variables (strings, no PHI) |
| `src/retell/events.js` | `call_started` / `call_ended` / `call_analyzed` → PHI call log, recording copy, PHI-free counters |
| `src/tools/index.js` | Tool handlers: lookup_patient, find_open_slots, book_appointment, get_upcoming_appointments, request_change, escalate_emergency, take_message, record_sms_consent, verify_identity, record_opt_out |
| `src/nexhealth/client.js` / `mock.js` | NexHealth API client and an in-memory twin (async PMS write-back simulated) |
| `src/outbound/eligibility.js` | TCPA gate: consent scope, opt-outs, 9am–8pm local, no Sundays, 1/day and 3/week caps, STOP keywords |
| `src/store/*` | Office store (Supabase REST) and PHI store (memory + Postgres via injected `query`) |
| `sql/001_phi_schema.sql` | PHI schema for RDS: call_logs, call_events, messages, booking_attempts, contact_consents, opt_outs, outreach_attempts, access_log |
| `sql/002_supabase_metrics.sql` | Optional PHI-free daily counters for the existing Supabase project |
| `src/lambda.js` / `src/server.js` | AWS Lambda handler / plain HTTP server (Cloud Run) around one router |

## Design rules baked into the code

- **PHI never lands in Supabase, Vercel, logs, emails or pager texts.** Supabase holds office
  settings (in `businesses.ai_config.dental`, no migration needed). Logs keep only event types,
  opaque ids and masked phones (`src/lib/log.js`).
- **The model never sees PMS ids.** Patients, slots and appointments are opaque refs
  (`pt_…`, `slot_…`, `appt_…`) scoped to one call.
- **"You're booked" only after the PMS confirms.** NexHealth writes to the PMS asynchronously;
  the tool waits up to 6 s for `appointment_insertion.complete`, otherwise says a text will confirm.
- **Identity before details.** Existing-patient actions need name + DOB → exactly one match.
- **Every outbound attempt passes `checkOutreach()`**, and every STOP or "don't call me" is
  recorded as an opt-out across channels.

## Before production (not done here)

1. Signed BAAs: Retell (confirm telephony + SMS + LLM subprocessors in writing), AWS (Artifact),
   NexHealth; a Svaraa↔practice BAA template reviewed by counsel.
2. Replace memory sinks with real ones: `pg` pool for RDS (the one dependency to approve),
   S3 recording copy, BAA-covered SMS pager, Supabase metrics upsert.
3. Verify field names marked `VERIFY` against the free NexHealth sandbox and Retell's API reference.
4. Dentist approves triage tiers and first-aid lines per office.
5. Staff inbox (messages, booking requests, call logs) behind login + MFA.

See `docs/MIGRATION.md` for the full plan, BAA checklist and data-flow map.
