# "Pause the AI": what it would take (not built yet)

The new dashboard has no Pause button. It stays hidden until the routing change below exists and has passed the
test plan on a test number. A button that says "paused" while calls still reach the AI is worse than no button.

## How calls are routed today

```
Caller → office's Twilio number → Elastic SIP trunk (svaraa-dental-…) → Retell agent → our Lambda (webhooks/tools)
```

Set up by `scripts/twilio-sip-setup.js`: the number is attached to the SIP trunk (its `TrunkSid`), and the trunk's
origination URI points at Retell. Our Lambda never sees the call until Retell sends it.

## The change

Pausing means the number stops going to the trunk and rings people instead. Two ways, preferred first:

1. **Our own voice webhook in front (recommended).** Detach the number from the trunk once, and set its
   `VoiceUrl` to a new signed endpoint, e.g. `POST /twilio/voice` on the Lambda. That endpoint reads
   `ai_config.dental.ai_paused` for the office that owns the called number and returns TwiML:
   - not paused: `<Dial><Sip>sip:{number}@{retell sip domain}</Sip></Dial>` (same Retell agent as today);
   - paused: `<Dial timeout="25">{staff_transfer.number}</Dial>`, falling back to `<Say>` plus `<Record>` voicemail
     if nobody answers.

   The Pause button then only flips a setting (owner/admin, audited like other settings saves), so it takes effect
   on the next call with no Twilio API call from the dashboard. The endpoint must check Twilio's
   `X-Twilio-Signature` (we already check signatures for Retell and NexHealth) and fail **open to the front desk**,
   never to silence, if the office lookup fails.
2. **Flip Twilio directly.** The button calls the Twilio API to swap the number between `TrunkSid` (AI) and a
   `VoiceUrl` / TwiML Bin that dials the front desk. It needs no new endpoint, but it puts Twilio credentials behind
   a dashboard action and can leave the number half-switched if a call fails. Not recommended.

Cost of option 1: a few milliseconds of Lambda per call, and Twilio bills the `<Dial><Sip>` leg the same way as
trunk origination. Retell still receives the caller's number, so caller ID behaviour is unchanged. Recordings stay
with Retell, as today.

## Testing it safely

Use only a spare test number that no patient has, never an office's real number.

1. Unit tests for `/twilio/voice`: bad signature gives 403; unknown number gives the front-desk fallback;
   paused gives `<Dial>` to the front desk; not paused gives `<Dial><Sip>` to Retell; a missing `staff_transfer.number`
   while paused gives voicemail, never an empty response.
2. Point the **test number only** at the new endpoint (`VoiceUrl`), with the test office's front desk set to a
   team member's own phone.
3. Call it with the switch off: Retell answers as today. Turn the switch on in the dashboard, call again: the team
   phone rings. Let it ring out: you hear the voicemail prompt. Turn it off again: Retell answers again.
4. Check that the dashboard shows "AI paused" everywhere (sidebar, Today), and that an audit row exists for each flip.
5. Only then move real office numbers, one at a time, during open hours, with the office told in advance. Roll back
   by re-attaching the number to the trunk (`TrunkSid`), which `twilio-sip-setup.js` already does idempotently.

Nothing in this file has been run. No Twilio setting was changed.
