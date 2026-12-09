# Reactivation calls and texts: scripts and consent rules

Engineering guardrails, not legal advice. Have a TCPA/HIPAA attorney review before the first send.
Code: `src/prompts/reactivation.js` (scripts) and `src/outbound/eligibility.js` (the gate).

## End-to-end flow (outbound AI calls)

1. **Import** (dashboard → Outreach → New campaign, owners and Svaraa admins). Upload one or more PMS
   exports: Open Dental Recall List / Treatment Finder, Dentrix Continuing Care / Unscheduled Treatment,
   Eaglesoft recall / planned services (`src/outbound/csv-import.js`, column profiles in
   `src/outbound/pms/`, copied from the found-money audit). Each patient becomes a target with first and
   last name, phone (mobile preferred), birthdate if present, provider name, type (recall, lapsed 18+ months,
   unscheduled treatment), due date and chart id. Fees, codes, teeth, insurance, addresses and notes are
   dropped at parse time. Rows with an upcoming appointment, no phone, or a duplicate phone+name are skipped.
   Up to 5,000 patients and 5 MB per import.
2. **Consent basis.** The uploader can tick the attestation (the office collected the numbers from patients and
   its intake paperwork covers automated/AI recall calls). It is stored on the campaign with who and when,
   and the gate then accepts the patient-provided number (`rely_on_provided_number`). Without it, only
   numbers with a recorded consent grant are called; the rest end as "Not called: no consent".
3. **Start** the campaign. The dialer (`src/outbound/runner.js`) runs every 5 minutes from EventBridge
   (`{"job":"outreach"}`), starts at most `OUTREACH_MAX_PER_TICK` (default 2) calls per office per tick, and
   runs `checkOutreach()` for every dial: opt-outs, consent, 9am–8pm office time, Mon–Sat, office no-call
   days, 1 touch/day and 3/week per phone. Quiet hours leave targets queued; caps push them a day or more.
4. **Call** via Retell `POST /v2/create-phone-call` with the outreach agent (`override_agent_id`),
   `idempotency_key` per attempt, and only the patient's first name, office name/number and provider name as
   variables. Last name and birthdate stay in DynamoDB; `verify_identity` checks them server-side (birthdate
   if the export had one, otherwise last name; two tries max). Voicemail: Retell `voicemail_option`
   leaves the fixed PHI-free message.
5. **Results.** `call_ended` updates the target: voicemail / no answer / busy are retried after
   `OUTREACH_RETRY_HOURS` (48) up to 2 attempts; a booking request, call-back time, opt-out, wrong number or
   "talked, no booking" is final. Booking requests and call-backs land in Calls as "Needs follow-up" with an
   Outreach badge and trigger the usual PHI-free alert email; unanswered attempts stay on the Outreach tab.
6. **Campaign view** shows patients, called, reached, booking requests, call backs, voicemail, opted out and
   not called (with reasons), and each patient's status.

### Switches (Lambda env, set by deploy/aws-deploy.sh)

| Variable | Effect |
|---|---|
| `ENABLE_OUTREACH=1` (deploy) → `OUTREACH_ENABLED=1` | Turns on the 5-minute schedule and the dialer. Off by default. |
| `OUTREACH_TEST_NUMBERS` | Until `OUTREACH_LIVE=1`, only these E.164 numbers are dialed; everyone else stays queued. |
| `OUTREACH_LIVE=1` | Dial real patients. Only after the AWS, Retell and carrier BAAs are signed. |
| `OUTREACH_FROM_NUMBER` | Default caller ID (must be imported in Retell with outbound termination). Offices can override in Office settings → Outreach calls. |
| `RETELL_OUTBOUND_AGENT_ID` | Filled from `.retell-state.json` after `scripts/retell-setup.js` creates the outreach agent. |

### Testing with made-up data

`npm test` covers import, gate, dialing, retries, identity checks and opt-out against mocks.
`npm run demo:dashboard` seeds a demo campaign (fake Retell) at http://localhost:8787/app → Outreach.
For a live test call: put your own phone in `OUTREACH_TEST_NUMBERS`, import a CSV with a made-up patient
on that number, start the campaign during calling hours, and wait for the next 5-minute tick.

## The rules the gate enforces

| Rule | Why | Default |
|---|---|---|
| AI voice counts as "artificial voice" | FCC 2024 declaratory ruling: AI-generated voice calls fall under TCPA robocall rules | Every outbound AI call needs consent |
| Recall/treatment calls need prior express consent | Health care messages from a HIPAA covered entity (or its business associate) need only prior express consent, even to cell phones | Recorded grant with scope `appointments_and_recall`, or office opts in to relying on the patient-provided number after counsel review (`rely_on_provided_number`, off by default) |
| Promotions need written consent | Any offer, discount or upsell is telemarketing → prior express **written** consent | `promotion` campaign blocked without a `prior_express_written` grant |
| Calling hours | Federal 8am–9pm recipient local time; FL, OK, MD and others are stricter (8am–8pm) | 9am–8pm recipient local, Mon–Sat, office holidays off |
| Frequency | The healthcare exemption caps at 1 message/day and 3/week; FL caps solicitation calls at 3/24h | 1 per day and 3 per 7 days per phone, across calls and texts |
| Opt-out | Revocation by any reasonable means, honored within 10 business days (FCC proposed cutting to 7). Texts: STOP and its synonyms | Honored instantly, all channels, office-wide. STOP, QUIT, END, REVOKE, OPT OUT, CANCEL, UNSUBSCRIBE, ALTO, PARAR, CANCELAR; verbal "don't call me" on a call |
| Identify the caller | Name of the provider and a callback number at the start | Greeting names the office and says it's an AI assistant; voicemail gives the office number |
| HIPAA minimum necessary | Voicemail and SMS can be heard/read by others | Office name + patient first name + callback number only; never procedure or tooth |

Why not lean on the healthcare **exemption** (64.1200(a)(9)(iv))? It requires calls under about a
minute, texts ≤160 characters, a key-press opt-out, and no booking conversation. A conversational
AI that books in-call doesn't fit, so we rely on consent instead and still follow the exemption's
caps and opt-out style.

FCC status (Dec 2026): a September 2026 order lets callers limit an opt-out to one category of
informational calls and designate exclusive opt-out methods, replacing the delayed "revoke-all"
rule; it takes effect 30 days after Federal Register publication. We don't rely on either:
any opt-out stops everything from that office.

## Capturing consent

1. **Inbound calls:** the receptionist asks "Is it okay if we text this number about your
   appointment?" → `record_sms_consent` stores the exact wording and the call id as evidence.
2. **Intake form (best):** a separate, unticked checkbox: "I agree that [Office] may call and text
   me at this number, including with automated and AI-assisted calls and texts, about appointments,
   recall reminders and my dental care. Consent is not required to receive care. Msg & data rates
   may apply. Reply STOP to opt out."
3. **Promotions (only if wanted):** a second, separate checkbox with prior express written consent
   language and e-signature.

## Outbound call (AI voice)

English only. Greeting: "Hi, this is Ava, an AI assistant calling from Maple Grove Family Dental. This call may
be recorded. May I speak with Maria?"

- Verify date of birth before any detail. Wrong person → "Could you ask Maria to call us at
  (555) 555-0100?" and nothing more.
- Purpose lines: hygiene recall ("you're due for your cleaning and checkup"), unscheduled
  treatment ("Dr. Patel recommended a follow-up visit, and it hasn't been scheduled yet"),
  lapsed patient ("it's been a while since we've seen you").
- Any "stop calling" → confirm removal, `record_opt_out`, end the call.
- Book with the same tools as inbound; offer a text with the office number if they're busy.

Voicemail (≈20 seconds): "Hi, this is Ava, an AI assistant from Maple Grove Family Dental, calling
for Maria. Please give us a call back at (555) 555-0100 when you have a moment. If you'd prefer not
to get these calls, call that number and say stop. Thank you!"

## SMS templates (≤160 characters with typical names)

- Recall 1: "Maple Grove Family Dental: Hi Maria, you're due for your cleaning and checkup. Book: svr.co/b/x7K2 or call (555) 555-0100. Reply STOP to opt out"
- Recall 2 (7+ days later): "…Maria, we still have openings this month for your checkup. svr.co/b/x7K2 Reply STOP to opt out"
- Unscheduled treatment: "…Hi Maria, your dentist recommended a follow-up visit. Call (555) 555-0100 or book: … Reply STOP to opt out"
- Lapsed: "…Hi Maria, it's been a while! Ready for a checkup? … Reply STOP to opt out"

Suggested cadence per patient: SMS day 0 → AI call day 3 (if no reply) → SMS day 10 → stop.
Never more than 1 touch per day or 3 per week.

Also needed before texting at volume: A2P 10DLC brand + campaign registration (or toll-free
verification) for the sending number, with these templates as samples.
