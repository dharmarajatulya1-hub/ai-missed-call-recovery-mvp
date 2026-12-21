# Pause Ava

Staff can send an office's calls to a real phone and bring Ava back, from **AI voice agent > Pause Ava**.
Off for every office until a Svaraa admin turns it on.

```
Normal   caller -> Twilio number -> SIP trunk -> Ava
Paused   caller -> Twilio number -> POST /twilio/voice -> the office's phone
```

We did not use the "our webhook always in front" design from the first draft of this page: Retell's plain "dial to SIP
URI" setup cannot transfer calls, so Ava would lose her front-desk transfer. The number stays on the trunk while she is on.

## What happens

- **Pause** (1 hour, rest of today, or until turned back on): we test our own endpoint, set the number's voice URL, take
  the number off the trunk, and read it back from Twilio. If any step fails it is undone, the dashboard says so, and we get an email.
- **A paused call** rings the office's phone for 25 seconds. Nobody answers: the caller hears that the team will call back,
  and to call 911 in an emergency. The call waits in Calls as a call-back. There is no recording or transcript.
- **Coming back**: by button, or by itself when the time is up (checked every 5 minutes, retried until it works).
- One change at a time: a second click while one is running is told to wait.
- Every 5 minutes we compare each line with Twilio. If they disagree we get an email, and the dashboard follows what is true. If our own
  pause left Ava off the line, we put her back. If someone moved the line by hand in Twilio, we leave it and show "we can't confirm who is
  answering"; "Turn Ava back on" puts her back.

Limits: an office voicemail that picks up counts as "answered", because the phone company cannot tell us the difference.
Outreach calls, texts and campaigns are not paused. Missed calls show in the dashboard and the daily digest; there is no separate email for each.
Three or more callers can ring at once, but someone who calls again within 35 seconds hears the message instead of ringing twice.

Who can: people with "Book and change appointments" can pause to the saved front desk number and resume. Only people with
"Change the AI agent" can send calls to a different number. Every change is in the audit log.

## Turning it on for an office

0. Once per AWS account: run `deploy/safety-setup.sh --apply` (admin login). Its 5-minute job is what ends a timed pause and checks the lines.
   Without it (or the outreach tick) only "until we turn it back on" can be picked, and the dashboard says so.
1. Settings > "Who picks up when a caller needs a person?": fill in the front desk number. It must be a phone someone answers,
   and not one that always forwards to Ava's line.
2. Same place, Svaraa admins only: "Let this office pause the AI" and the AI line's number.
3. The Lambda needs `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, and `TWILIO_SMS_WEBHOOK_URL` or `DASHBOARD_URL` (or
   `TWILIO_VOICE_WEBHOOK_URL`) for the endpoint's address.
4. Recommended: make a TwiML Bin in Twilio with a short "please call back later" message and set its URL as `TWILIO_VOICE_FALLBACK_URL`.
   Twilio plays it if our server does not answer at all while Ava is paused.

## Test on a line first (not done yet)

1. Pause for 1 hour. Call the line: the front desk phone rings, showing your number.
2. Call again and let it ring out: you hear the message, and the call is waiting in Calls.
3. Turn Ava back on. Call: she answers, and can still transfer to the front desk.
4. Pause for 1 hour and leave it: she is back within 5 minutes of the hour.

By hand, if everything else fails: Twilio console > Elastic SIP Trunking > the trunk > Numbers > add the number.
`scripts/twilio-sip-setup.js` refuses to re-attach a number that looks paused unless you pass `--force`.
