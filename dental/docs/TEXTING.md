# Texting: how it works, and how to turn it on

Texting is **off**. A2P 10DLC is approved (2026-12-10), but nothing sends until every step below is done.
Turning it on is a separate decision for Phani; this file is the checklist.

## What is built
- **Missed-call text-back** (`src/sms/texting.js`): one text after an abandoned inbound call.
- **Day-before reminders** (`{"job":"reminders"}` Lambda event, no schedule yet): only to numbers that said yes on a call.
- **Incoming texts** (`POST /twilio/sms`, `src/sms/inbound.js`):
  - Twilio-signed requests only.
  - STOP: blocks texts, reminders and outreach calls in our own records.
  - START: allows texts again. Calls stay blocked and no consent is recreated.
  - HELP: recorded, and Twilio answers it.
  - Any other reply: lands on the caller's call in the dashboard as needing follow-up. Emergency words flag it
    urgent (same tiers as the phone flow), whatever the settings.
- **Replies from the dashboard** (`POST /api/calls/:id/text`, `src/sms/conversation.js`): the call's "Texts" section shows
  patient, staff and automated texts, each labelled with who sent it and when, and a reply box (320 characters, counter).
  - Staff of that office only. Sent exactly as typed, from the office's number. Stored encrypted like transcripts.
    Audited as `send_text` (or `send_text_refused_*` / `send_text_failed`).
  - Instead of the box, the page says why when texting is off, the number opted out, or it is outside 8 AM to 9 PM.
  - A failed send shows "Not delivered" on the message.
  - A sent text counts as a call-back try with channel Text, and pauses auto mode in that conversation.
- **Auto mode** (`src/sms/auto-reply.js`): a per-office switch, **off by default**, Svaraa admins only, separate from
  text-back and reminders. Rule-based: no language model is involved (see "Plugging in a model" below).
  - Answers only from the office's settings: hours, open now, address, parking, "will someone get back to me", and a
    request to book, move or cancel (acknowledged with "nothing is booked/changed yet", and it leaves the same
    follow-up the phone flow leaves: a booking request, or a call-back message).
  - Hands to the team, with one short "the team will get back to you" text per conversation: anything about pain,
    symptoms, teeth or treatment, medication, costs, insurance, billing, complaints, anything unclear or long, and every
    text after 2 automatic answers.
  - Emergency words (trouble breathing or swallowing, swelling to the eye or neck, bleeding that won't stop, and so on):
    the phone flow's urgent flag and wording ("call 911, or go to the nearest emergency room"), and the on-call page.
  - Never: advice, health details, replies to STOP/START/HELP, replies to an opted-out number, texts outside 8 AM to
    9 PM, or anything once staff have texted in that conversation. Each automated text starts with
    "<office name> (automated):" and is labelled "Automated reply" in the dashboard.
- **Dashboard**: badges on calls ("Texted back", "Text sent", "Auto reply", "Called back"), a "Texts" tab, and a
  "Texts today" line on Today. Texts are never counted as calls, revenue or usage minutes.

Text-backs and reminders carry the office name and "Reply STOP". Every text goes out only from 8 AM to 9 PM office time, at most once a day per
number for text-backs, and never to an opted-out number. Staff replies go exactly as typed.

## Turning it on (in this order)
1. **Twilio Messaging Service** (the one linked to the approved A2P campaign):
   - The office's number must be in its sender pool, so replies arrive "To" the office number. Replies are matched
     to an office by the number texted; a shared number that belongs to no office gets its replies dropped.
   - Integration → "Send a webhook": `https://<lambda function url>/twilio/sms`, method POST.
   - Keep Twilio's default opt-out handling (or Advanced Opt-Out) on, with the campaign's HELP text. That is what
     answers STOP, START and HELP; we never reply to them ourselves.
2. **Lambda environment**:
   - `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` (also verifies incoming signatures).
   - `SMS_FROM`: the office's number, in E.164.
   - `SMS_SENDING=1`. This last one is the on switch.
   - Optional: `TWILIO_SMS_WEBHOOK_URL`, only if a custom domain or proxy sits in front of the function URL (it must
     equal the URL set in Twilio, or every incoming text is rejected with 401).
3. **Per office** (Svaraa admin, Settings → "How do we keep you posted?"): "Text back callers who hang up",
   "Day-before reminders", and "Auto replies to texts". Each is separate and off by default. Replies from the dashboard
   need no office switch: they work wherever `SMS_SENDING=1`.
   - Replies go from `dental.texting.from_number` if set (not in the settings page yet; set it directly in the office
     record), else the office number the patient called or texted, else `SMS_FROM`. That number must be on the same
     Twilio account and in the A2P campaign's sender pool.
4. **Reminders only**: an EventBridge schedule sending `{"job":"reminders"}` daily. None exists today.

## First test (own phones only, test office only)
1. With steps 1–3 done for the test office only, call the test number from one of our own phones and hang up before
   the AI helps. The text-back should arrive within a minute, with the office name and "Reply STOP".
2. Reply "Can someone call me?". The call shows "Texted back" in To do, and the text appears on the call.
3. Reply HELP: Twilio's HELP text arrives, and only one reply.
4. Reply STOP: Twilio's confirmation arrives. Call and hang up again: no text-back. The number is also blocked for
   outreach calls.
5. Reply START: Twilio's confirmation arrives. A new missed call texts again. Outreach calls stay blocked.
6. Send an unsigned POST to `/twilio/sms`: it gets a 401.
7. **Reply box**: open the call in the dashboard. Type a short reply and send it. It arrives on the phone from the
   office number, word for word. The call shows "Text sent" and "1 try · last by text".
8. **Opted out**: reply STOP again. Reload the call: the box is replaced by "This patient opted out of texts".
   Reply START to undo.
9. **Auto mode** (switch it on for the test office only): from a second own phone with no earlier call, text
   "What are your hours?". One reply arrives, starting "<office> (automated):", with the hours from Settings.
   - Text "Where do I park?": the parking note. Text "Is the office open now?": the third text gets only "The team will
     get back to you" (2-answer cap). Text again: nothing.
   - New thread (third own phone): "Can I take ibuprofen?" gets only the handoff text. "My face is swelling to my eye":
     the 911 text, and the call shows Urgent · tier 1.
   - Reply from the dashboard in a thread, then text "What are your hours?": no automatic reply.
   - After 9 PM office time: text "What are your hours?". No reply; the text is still on the call.
10. Switch auto mode off again unless Phani decides to keep it on.

Roll back at any point by removing `SMS_SENDING` (sending stops at once). Incoming STOPs are still recorded.

Auto mode alone: switch it off in Settings (takes effect on the next text).

## Plugging in a model (not done; Phani's call)
There is no text-capable language model in this codebase: the voice AI's model runs inside Retell. `respond()` in
`src/sms/auto-reply.js` is the seam. A model would draft only the "answer" case, and the rule gates around it would stay
(handoff topics, emergency, window, opt-out, the 2-answer cap, the pause after a staff reply). Options, each needing a
signed BAA before any patient text reaches it:
- **Amazon Bedrock** (Claude models) in the same AWS account: covered by the existing AWS BAA, with no new vendor and
  no key (IAM role). It needs a Bedrock model-access request and an IAM permission on the Lambda role.
- **Retell's chat agents**: the same vendor as the phone agent, if Retell's BAA covers SMS chat.
- **Anthropic API directly**: needs a new BAA, and an API key stored as a secret.

## Not built yet
- A settings field for `dental.texting.from_number`.
- MMS: pictures from patients show as "[N attachments not shown]".

## After-call texts to office staff (separate switch)
`src/sms/staff-alerts.js` texts the office's own people (owner, front desk) after each handled inbound call: caller
name and number, result, summary and a dashboard link. It never texts patients and does not need `SMS_SENDING`.
- Lambda env: `STAFF_ALERT_LINK` (https://app.svaraa.co/app), `STAFF_TEXT_ALERTS=1`, `STAFF_ALERT_FROM` (our A2P-registered number), `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`.
- Per office (set in the office record by a Svaraa admin; not in the settings page yet):
  `ai_config.dental.staff_text_alerts = { "enabled": true, "to": ["+1..."] }`.
- Once per call (claimed on the call row), skipped for hang-ups and outreach calls.
- The text carries PHI, so only list numbers of staff who asked for it.
