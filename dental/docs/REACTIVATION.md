# Reactivation calls and texts: scripts and consent rules

Engineering guardrails, not legal advice. Have a TCPA/HIPAA attorney review before the first send.
Code: `src/prompts/reactivation.js` (scripts) and `src/outbound/eligibility.js` (the gate).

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

Greeting: "Hi, this is Ava, an AI assistant calling from Maple Grove Family Dental. This call may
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
- Spanish recall: "…Hola Maria, le toca su limpieza y revisión. Reserve: … o llame … Responda STOP para no recibir más"

Suggested cadence per patient: SMS day 0 → AI call day 3 (if no reply) → SMS day 10 → stop.
Never more than 1 touch per day or 3 per week.

Also needed before texting at volume: A2P 10DLC brand + campaign registration (or toll-free
verification) for the sending number, with these templates as samples.
