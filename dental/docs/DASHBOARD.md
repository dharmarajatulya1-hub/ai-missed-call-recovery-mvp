# Request mode, calls dashboard and alerts

Status: built and tested on mocks (32 tests). Nothing deployed. No AWS account,
Cognito pool or RDS database has been created.

## 1. Book or take a request: driven by Supabase

The switch already exists on `businesses` in the live Supabase project, the same
columns the Vapi path reads. No migration.

| `appointment_handling_enabled` | `booking_mode` | NexHealth set in `ai_config.dental.nexhealth` | AI does |
|---|---|---|---|
| true | `live` | yes | **Books** real slots in the PMS |
| true | `live` | no | Takes a **request** (can't book without a PMS) |
| true | `capture` / `callback` | any | Takes a **request** |
| false | any | any | Takes a **request** ("just note it down") |

Logic: `src/lib/booking-mode.js`. The inbound webhook passes it to the prompt as
`{{booking_mode}}`, and the tools enforce it too: in request mode, `lookup_patient`,
`find_open_slots` and `get_upcoming_appointments` refuse, and `book_appointment`
stores a request (patient name, callback number, new or existing, reason, preferred
times, insurance company) instead of writing to the PMS.

To flip an office (example; run it yourself or ask Claude to, it touches the live DB):
```sql
update businesses set appointment_handling_enabled = false where id = '<office id>';  -- note it down
update businesses set appointment_handling_enabled = true, booking_mode = 'live' where id = '<office id>';  -- book (needs NexHealth)
```
Today all 5 live businesses have `appointment_handling_enabled = true, booking_mode = 'capture'`, so a
dental office on the new path would take requests until it is set to `live` and NexHealth is connected.

## 2. Where patient data lives (AWS, under the AWS BAA)

AWS is HIPAA-eligible only after the **AWS BAA is accepted in AWS Artifact** (self-serve, free),
and only for **HIPAA-eligible services**, configured correctly (encryption, access control, logging).
Everything below is on AWS's HIPAA-eligible list:

| Piece | AWS service |
|---|---|
| Retell webhooks, tools, dashboard API and page | Lambda + API Gateway (or Lambda Function URL) |
| Calls, transcripts, summaries, booking requests, messages, staff list, access log | RDS for PostgreSQL (`sql/001_phi_schema.sql`, `sql/003_dashboard.sql`), KMS-encrypted, no public access |
| Recordings | S3 with SSE-KMS |
| Staff sign-in with MFA | Cognito user pool |
| Secrets | Secrets Manager |
| Logs (no PHI by construction) | CloudWatch Logs |

Use a dedicated AWS account for PHI. Supabase keeps office settings only.

## 3. Dashboard

`GET /app` on the same API. Owner and front desk see every call: when, caller name and
number, reason, AI summary, and a status they can change:

- **Needs follow-up** (set automatically for requests, messages and urgent calls)
- **Booked**, **Called back**, **Closed** (set by staff), or **Reopen**

The detail panel shows the request (patient, callback number, visit, preferred times,
insurance), messages and the transcript. Owners with several locations get an
"All locations" view. Every list, view and status change is written to `phi.access_log`.

Sign-in: Cognito hosted login, authorization code + PKCE, tokens in sessionStorage.
Who sees what: `phi.staff_members` (one row per user per office).

Preview locally with made-up calls:
```bash
npm run demo:dashboard   # http://localhost:8787/app
```

### Cognito setup (when approved)
1. User pool: email sign-in, **self sign-up off**, **MFA required** (authenticator app).
2. App client: public (no secret), authorization code grant, PKCE, scopes `openid email`,
   callback and sign-out URL `https://<api>/app`.
3. Domain: Cognito domain or a custom one such as `auth.svaraa.co`.
4. Invite staff in Cognito, then add a `phi.staff_members` row per office with their `sub`.

Env: `COGNITO_REGION`, `COGNITO_USER_POOL_ID`, `COGNITO_CLIENT_ID`, `COGNITO_DOMAIN`, `DASHBOARD_URL`.

## 4. Email alerts with no patient details

After each answered call is analyzed, the office's `businesses.email` gets one email
(only if `call_summary_email_enabled` is on):

> **New call** (or **Urgent call**) for Maple Grove Family Dental. [View in Svaraa]

No caller name, number, reason or summary. The link opens the call after sign-in.
Because the email carries no PHI it can use the existing Resend sender
(`RESEND_API_KEY`, `EMAIL_FROM`); Amazon SES under the AWS BAA is the alternative.
Sent once per call (`call_logs.alert_sent_at`).

## 5. Still needed before a real office

- The `pg` dependency for RDS (needs approval) and an S3 recording sink.
- AWS BAA accepted, the account and resources created, Cognito configured.
- Retell BAA scope confirmed in writing; NexHealth BAA for live booking.
