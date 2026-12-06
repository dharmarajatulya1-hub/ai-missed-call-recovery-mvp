# Svaraa Dental: migration plan (Vapi → Retell, PHI out of Supabase/Vercel)

Status: proposal, 2026-12-06. Nothing here has been deployed or signed.

## 1. Where things stand today (from this repo and the live Supabase schema)

```
Caller → Twilio number → api/webhook.js (Vercel) → Vapi /call
Vapi → api/vapi-webhook.js (Vercel)
   assistant-request → prompt built from Supabase businesses row
   tool-calls        → Cal.com / booking_requests (Supabase)
   transcript        → call_transcripts (Supabase)
   end-of-call-report→ calls: full_transcript, recording_url, summary, customer_phone (Supabase)
   reports           → Resend email (summary), Twilio SMS
```

For a dental office, every one of these hops carries PHI (a caller's number + the fact they
called a dentist + what they said). Today that PHI would sit in Supabase (`calls`,
`call_transcripts`, `booking_requests`), pass through Vercel, Vapi, Twilio, OpenAI, Deepgram,
ElevenLabs and Resend. None of those have a BAA with Svaraa today.

Two findings worth acting on regardless of dental:
- **This GitHub repo is public.** `CLAUDE.md` documents infrastructure, env var names and known
  security landmines. No live secrets were found in tracked files, but make the repo private.
- `svaraa.co`'s signup form lists "Dental Practice" and "Medical Practice" as industries while
  `CLAUDE.md` says dental is not a target vertical. Until the dental path exists, route those
  signups to a waitlist rather than onboarding them on the Vapi path.

## 2. Target architecture

```
                         ┌──────────── Retell (BAA) ─────────────┐
Office main line ──(forward on no-answer/after-hours)──► Retell number → agent: STT · LLM · TTS
                         └───────┬──────────────┬────────────────┘
               call_inbound      │ tools        │ call_* events (+recording_url)
                                 ▼              ▼
                ┌──────── AWS account (BAA) ─────────────────────────────┐
                │ API Gateway → Lambda (dental/src/lambda.js)             │
                │   ├─ RDS Postgres  phi.* (call logs, messages, consent) │
                │   ├─ S3 (SSE-KMS)  recordings/                          │
                │   ├─ Secrets Manager, KMS, CloudTrail                   │
                │   └─ CloudWatch logs (no PHI by construction)          │
                └───────┬──────────────────────────────┬──────────────────┘
                        │ office settings only          │ booking
                        ▼                               ▼
              Supabase (no PHI)                NexHealth (BAA) → Dentrix / Eaglesoft / Open Dental
```

Non-dental customers stay on Vapi + Vercel unchanged ("maintain, don't scale").

### Where patient data lives

| Data | Lives in | Never in |
|---|---|---|
| Live audio, STT, LLM context | Retell (and its BAA subprocessors) | — |
| Recordings | S3 `recordings/` (SSE-KMS); Retell copy deleted by short retention | Supabase, Vercel |
| Transcripts, summaries, caller numbers | RDS `phi.call_logs` | Supabase, logs, email |
| Messages for the front desk | RDS `phi.messages` | SMS/email bodies |
| Booking attempts + PMS ids | RDS `phi.booking_attempts`; PMS via NexHealth | Prompt variables |
| TCPA consent + opt-outs | RDS `phi.contact_consents`, `phi.opt_outs` | — |
| Office hours, insurance list, providers, on-call number | Supabase `businesses.ai_config.dental` | — |
| Daily counts (calls, booked, emergencies) | Supabase `dental_daily_metrics` (optional) | — |

Notifications (owner email/SMS, on-call page) carry no PHI: "Urgent dental call for Maple Grove.
Open: https://app.svaraa.co/c/…" behind login + MFA.

## 3. BAA checklist

| Vendor | Touches PHI? | BAA path | Status / what to confirm |
|---|---|---|---|
| Retell AI | Yes: audio, transcripts, LLM | Request in dashboard (workspace settings), e-sign. Retell's May 2026 blog says pay-as-you-go qualifies; pricing page lists HIPAA under Enterprise | Get in writing: covers Retell-provisioned numbers (Twilio/Telnyx), SMS, recordings, and LLM subprocessors; retention controls; PII redaction (+$0.005/min) |
| AWS | Yes | Accept the AWS BAA in AWS Artifact (self-serve, free). Use only HIPAA-eligible services | Dedicated account for PHI; Lambda, API Gateway, RDS, S3, KMS, Secrets Manager, CloudWatch, SES are eligible |
| NexHealth | Yes | Synchronizer: BAA listed on Scale tier; Builder is "HIPAA-compliant production" | Ask whether Builder ($0.10/call, $0.05/webhook) includes a BAA; practices also sign NexHealth's agreement |
| Each dental practice | — | Svaraa signs a BAA as their business associate | Need a template (counsel) |
| Supabase | No (by design) | Not needed while it holds office settings only | If PHI ever goes there: Team plan + HIPAA add-on |
| Vercel | No (dental path doesn't use it) | Not needed | Keep the dental API off Vercel |
| Twilio | Only if used for dental SMS | HIPAA account needs Security or Enterprise Edition (sales) | Prefer Retell SMS if its BAA covers it, or SES/portal links |
| Resend (email) | Must not | No BAA known | Dental emails contain no PHI; or send via SES under AWS BAA |
| OpenAI / Anthropic direct | Only if we call them ourselves | Vendor BAA, or use Bedrock under the AWS BAA | Not needed for v1 (LLM runs inside Retell) |
| Error monitoring (Sentry etc.) | Must not | — | Don't send request bodies; logger already strips PHI |

Svaraa itself must also meet the HIPAA Security Rule as a business associate: written risk
assessment, policies, workforce training, access controls with MFA, audit logs
(`phi.access_log`), breach/incident procedure, and data retention + deletion.

## 4. Call log schema

Full DDL: `sql/001_phi_schema.sql`. Core table:

| Column | Notes |
|---|---|
| `retell_call_id` | unique; idempotency key for retried webhooks |
| `office_id` | = Supabase `businesses.id` |
| `direction`, `from_number`, `to_number` | numbers are PHI |
| `started_at`, `ended_at`, `duration_seconds`, `disconnection_reason` | from `call_ended` |
| `language` | en / es / other (post-call analysis) |
| `intent` | new_patient, existing_booking, reschedule_cancel, insurance, emergency, billing, records, other |
| `outcome` | booked, pending_confirmation, requested, message_taken, transferred, advised_er, info_only, abandoned, failed |
| `emergency_tier` | 1 (ER), 2 (same day), 3 (soon) |
| `nexhealth_patient_id` | only after identity verification |
| `summary`, `transcript` | PHI; prefer Retell's redacted transcript |
| `recording_s3_key` | S3 object, SSE-KMS |
| `sentiment`, `metrics_counted` | analysis; idempotent PHI-free counters |
| `purge_after` | per-office retention; daily job nulls transcript/summary/recording |

Related: `call_events` (audit of every tool call), `call_refs` (opaque ids for the model),
`messages`, `booking_attempts`, `contact_consents`, `opt_outs`, `outreach_attempts`, `access_log`.

## 5. Phases

| Week | Work | Exit criteria |
|---|---|---|
| 0–1 | Paperwork: AWS account + BAA; Retell BAA + written scope; NexHealth sandbox + BAA question; practice BAA template; repo private; HIPAA policies v1 | Three BAAs signed or answered in writing |
| 1–3 | Deploy this starter to Lambda; wire `pg`, S3 recording copy, SMS pager, Supabase metrics; create Retell agents (`npm run print-agent`); NexHealth sandbox tests; minimal staff inbox (messages, requests, calls) | 30-call scripted test pass (EN/ES, emergencies, insurance, edge cases) |
| 3–6 | Pilot office #1 in **request mode** (no PMS writes), dentist-approved triage text; review every transcript for 2 weeks; then switch to live booking | Zero unsafe triage, ≥90% calls resolved without staff rework |
| 6–8 | Reactivation: recall list via NexHealth (or CSV), consent capture at intake, SMS first then voice, all through `checkOutreach()` | Opt-out honored instantly; no sends outside window |

Cutover per office: provision a Retell number, set conditional forwarding on the office's main
line (busy / no answer / after hours) to it, keep the office's caller ID on outbound if Retell's
verified-number feature allows.

## 6. Rough unit cost (pay-as-you-go list prices, Dec 2026)

Retell per minute: voice infra $0.055 + LLM (GPT-4.1) $0.045 + telephony $0.015 + PII redaction
$0.005 ≈ **$0.12/min** (≈ $0.083 with GPT-5 mini). A practice with 300 AI-handled calls × 2.5 min
≈ $90/mo. NexHealth ≈ $15/location/mo. AWS base (RDS small instance, NAT or Data API, logs)
≈ $60–120/mo shared across offices. So roughly **$110–140 per location per month** at that
volume, before staff inbox hosting. Validate with real call lengths in the pilot.
