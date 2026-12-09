# Svaraa Dental (starter)

A separate, HIPAA-minded call path for dental offices. It does **not** touch the live
Vapi/Vercel flow in the rest of this repo; existing customers keep running as they are.

```
Caller ──► Retell number ──► Retell agent (STT + LLM + TTS, under Retell BAA)
                                 │  call_inbound        ──► POST /retell/inbound   → office settings (DynamoDB, no PHI)
                                 │  custom functions    ──► POST /retell/tools/:n  → NexHealth (Dentrix / Eaglesoft / Open Dental)
                                 │  call_* webhooks     ──► POST /retell/events    → PHI store (RDS Postgres + S3, AWS BAA)
NexHealth ── appointment_insertion.complete ──────────► POST /nexhealth/webhook → marks booking confirmed
```

Everything runs against in-memory mocks. Zero npm dependencies, Node 18+.

```bash
cd dental
npm test           # 32 tests: signatures, inbound vars, booking, emergencies, events, TCPA gate, SMS
npm run simulate   # narrated fake calls: new-patient booking + after-hours knocked-out tooth
npm run dev        # local server on :8787 with mocks (signature check off; never in production)
PUBLIC_BASE_URL=https://your-api npm run print-agent   # Retell LLM + agent JSON to create
npm run demo:dashboard # calls dashboard with made-up calls on http://localhost:8787/app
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
| `src/lib/booking-mode.js` | Book vs. take a request, from `businesses.appointment_handling_enabled` + `booking_mode` (see `docs/DASHBOARD.md`) |
| `src/dashboard/*` | Calls dashboard page + API (Cognito sign-in, per-office access, follow-up status, access audit) |
| `src/notify/email.js` | "New call, view in Svaraa" email with no patient details |
| `src/eligibility/*` | Insurance verification: Stedi 270/271 client, X12 271 parser, verification sheet, green/yellow/red rules, nightly job (see `docs/VERIFICATION.md`) |
| `src/outbound/eligibility.js` | TCPA gate: consent scope, opt-outs, 9am–8pm local, no Sundays, 1/day and 3/week caps, STOP keywords |
| `src/store/*` | Office store (DynamoDB; Supabase REST kept for the one-time copy) and PHI store (DynamoDB, memory, Postgres) |
| `sql/001_phi_schema.sql` | PHI schema for RDS: call_logs, call_events, messages, booking_attempts, contact_consents, opt_outs, outreach_attempts, access_log |
| `sql/002_supabase_metrics.sql` | Optional PHI-free daily counters for the existing Supabase project |
| `src/lambda.js` / `src/server.js` | AWS Lambda handler / plain HTTP server (Cloud Run) around one router |

## Design rules baked into the code

- **PHI never lands in Supabase, Vercel, logs, emails or pager texts.** The dental product runs
  entirely in AWS: office settings sit next to the PHI in DynamoDB (`scripts/dental-office.js`
  copies them from Supabase once and adds new offices). Logs keep only event types,
  opaque ids and masked phones (`src/lib/log.js`). HIPAA controls and runbook: `docs/HIPAA.md`.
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
3. ~~Verify NexHealth field names~~: checked against the current docs; test live booking end to end with `docs/NEXHEALTH-SANDBOX.md`.
4. Dentist approves triage tiers and first-aid lines per office.
5. ~~Staff inbox behind login + MFA~~: done, see `docs/DASHBOARD.md` (needs the Cognito pool created).

See `docs/MIGRATION.md` for the full plan, BAA checklist and data-flow map.
