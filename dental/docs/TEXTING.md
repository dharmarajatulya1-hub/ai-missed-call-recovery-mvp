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
  - Any other reply: lands on the caller's call in the dashboard as needing follow-up. There is never an automatic reply.

Every text has the office name and "Reply STOP". It goes out only from 8 AM to 9 PM office time, at most once a day per
number for text-backs, and never to an opted-out number.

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
3. **Per office** (Svaraa admin, classic view → Settings): "Missed-call text-back" and/or "Reminders".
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

Roll back at any point by removing `SMS_SENDING` (sending stops at once). Incoming STOPs are still recorded.

## Not built yet
- Sending text replies from the dashboard (the team calls back).
- One sending number per office for several offices (`SMS_FROM` is a single number today).
