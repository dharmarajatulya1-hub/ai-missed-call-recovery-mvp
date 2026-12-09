# Insurance verification

Checks the insurance of every patient on the schedule for the next few days, every night, and shows a
verification sheet per visit in the dashboard's **Insurance verification** tab (green, yellow, red). Phase 1 of the build
plan: electronic checks only. AI payer calls (phase 2) will fill the "Ask the payer" list on yellow sheets.

## How it works

1. **10:00 UTC nightly** (EventBridge rule `svaraa-dental-verify`, input `{"job":"verify"}`) the Lambda runs
   `src/eligibility/job.js` for each office with `ai_config.dental.verification.enabled`.
2. It reads appointments for the next `days_ahead` days (default 3) from NexHealth, with each patient's primary
   insurance coverage.
3. Visits checked in the last 7 days are skipped. A patient checked in the last 30 days on the same plan re-uses
   that answer (no new charge). Everyone else gets one Stedi 270/271 check (STC 35, dental).
4. `src/eligibility/x12-271.js` parses the raw 271 (standard X12, so a second clearinghouse can reuse it),
   `sheet.js` builds the sheet, `rules.js` decides the status and what to ask the payer.
5. Sheets live in the items table (`VERIF#<office>` / `<visit date>#<appointment id>`), KMS-encrypted like all PHI.
   Staff review ("Mark verified", "I called the payer", "Needs attention", plus a note) is kept across re-checks.
   Every list, view, review and manual run is written to the access log.

| Status | Means |
|---|---|
| Ready (green) | Active, with percentages and an annual maximum, no planned treatment that needs history |
| Check before visit (yellow) | Usable, but missing a maximum or percentages, a new patient, planned major treatment, or other insurance |
| Problem (red) | Not active, payer error (bad member ID, DOB mismatch...), or the check failed |
| No insurance (gray) | Nothing on file in the PMS: self-pay, or insurance not entered yet |

## Turning it on for an office

Office settings (DynamoDB, `OFFICE#<id>` PROFILE, under `ai_config.dental`):

```json
"verification": { "enabled": true, "npi": "1234567893", "organization_name": "Example Dental",
                  "days_ahead": 3, "max_checks_per_run": 150, "payer_map": { "<PMS payer id>": "<Stedi payer id>" } }
```

The office also needs `nexhealth.subdomain` and `nexhealth.location_id`. `payer_map` covers PMS payer IDs that
differ from Stedi's (look them up in Stedi's payer network). The NPI is the practice's (type 2) NPI.

## Environment

| Variable | |
|---|---|
| `STEDI_API_KEY` | Stedi API key. A **test** key only answers Stedi's mock members. Production needs pay-as-you-go + the signed Stedi BAA. |
| `STEDI_BASE_URL` | Optional, defaults to `https://healthcare.us.stedi.com/2026-06-01` |
| `NEXHEALTH_API_KEY` | Needed to read the schedule and coverages |
| `ENABLE_VERIFY=1` | `deploy/aws-deploy.sh` creates the nightly rule and raises the Lambda timeout to 600 s |

## Trying it

- Offline: `npm run demo:dashboard`, open http://localhost:8787/app, click **Insurance verification**. Six fictional visits,
  answered from `fixtures/stedi/*.x12`.
- Against the Stedi sandbox: `STEDI_API_KEY=<test key> npm run stedi:sandbox` sends Stedi's five dental mock
  requests and prints what our parser made of each answer (`--raw` saves the 271s to /tmp).
- Tests: `node --test test/verification.test.js`.

## Sandbox check (test office)

For an office with `ai_config.test_office = true`, a Svaraa admin sees **Run sandbox check** in the tab. It sends
Stedi's five dental mock members (Ameritas, Anthem, Cigna, MetLife, UHC; NPI 1999999984; fictional people) and
stores their sheets dated today (`<today>#sandbox-<payer>`). The route (`POST /api/verifications/sandbox`) refuses
non-admins, non-test offices, and any Stedi key not marked as a test key (`STEDI_KEY_MODE=test`, which the deploy sets
when you pass it). Offline it answers from `fixtures/stedi/sandbox-*.x12`. Audited as `run_verification_sandbox`.

## To verify before real patients

- NexHealth: `GET /insurance_coverages` field names (`subscriber_num`, `subscription_relation`,
  `insurance_plan.payer_id`) and `include[]=patient` on `/appointments` were not in the public docs. Check in the sandbox.
- Stedi: the `CDT` service entry for procedure-level checks (not sent yet), and error body shapes.
- Coinsurance direction: the 271 standard sends the patient's share (EB08 0.2 = patient pays 20%). Spot-check a few
  payers against their portal before trusting the "Plan pays" numbers.
- BAAs: Stedi, NexHealth, AWS, and each practice, before any real patient is checked.
