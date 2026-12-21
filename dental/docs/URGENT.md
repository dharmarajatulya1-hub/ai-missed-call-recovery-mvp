# Reaching a person

## Urgent calls
What Ava does when a caller needs a dentist today (tier 2):

| | What happens |
|---|---|
| Open, front desk transfer on | Connects the caller to the front desk. If it does not connect, the on-call phone is texted. |
| Open, transfer off | Texts the on-call phone. |
| Closed, on-call set to "Text" | Texts the on-call phone. Ava promises a call back only if the text was accepted by Twilio. |
| Closed, on-call set to "Connect" | Connects the caller to the on-call phone. If it does not connect, texts it. |
| On-call switched off | Texts the phones that get "Emergency call or text" (Settings > Notifications). |

A caller sent to 911 or the ER (tier 1) is paged as well, so someone can check on them.

If nobody replies "1" to the text or picks the call up in the dashboard: after 5 minutes we text again and ring the on-call
phone; after 15 minutes once more, and the Svaraa team gets an alert email. The 5-minute job does this, so allow up to 5 minutes more.
Nobody to text, or a text that fails, is an alert email at once (`page_failed`).

The text carries the number to call back and no name, reason or message. A phone number tied to a dental emergency is still
patient information, so before real patients: sign Twilio's BAA, and only use phones the office has agreed to.

## Patient texts
- "Patient sent a text" in Settings > Notifications: in-app, text and email for Office Manager and Receptionist unless changed.
- One alert per thread, then 15 quiet minutes. If more came in and nobody looked, one more alert.
- Between 9 PM and 8 AM (office time) staff phones are not texted for an ordinary text: they hear at 8 AM. Email goes at once.
- An urgent text pages the on-call phone day or night, at most once an hour per patient. "Emergency call or text" people hear too.
- Texts and emails carry no patient details, only a link that needs a sign-in.

## Needs
- `STAFF_TEXT_ALERTS=1`, `STAFF_ALERT_FROM` (a Twilio number that can text and call), `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`.
- `STAFF_ALERT_FROM` must send incoming texts to `/twilio/sms`, or replying "1" does nothing (the dashboard still works).
- The 5-minute job (outreach tick or `deploy/safety-setup.sh`).
- No change on Retell: Ava follows what the tool returns.

## Test it on a demo line
1. Set your own cell as the on-call number. After hours, call and describe a severe toothache. The text should arrive while you are on the line.
2. Do not reply. Your phone should get a second text and ring within 10 minutes. Reply 1: it stops.
3. Text the line "is parking free?" from another phone. The front desk phone should get one alert.
