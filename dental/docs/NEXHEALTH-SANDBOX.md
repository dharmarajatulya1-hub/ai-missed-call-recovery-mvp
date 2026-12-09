# Testing live booking against a sample Dentrix office (NexHealth sandbox)

Goal: call the AI receptionist, ask for a cleaning, and watch a real appointment appear on a
NexHealth schedule, before any of the first four (Dentrix) offices go live. Made-up patients only:
no BAA is signed with NexHealth yet.

Facts below are from docs.nexhealth.com (Sandbox and test mode, Testing writes per system,
Quickstart, Webhooks; pages updated Oct–Nov 2026) and synchronizer.nexhealth.com/pricing.

## What "a sample Dentrix office" can and can't be

| Level | What it is | Cost | Proves |
|---|---|---|---|
| **1. Demo practice** (do this now) | Every Developer Portal account gets one institution + location with sample patients. It is set up to look like a live **Dentrix** location (`insert_appt_client: true`, Dentrix `foreign_id_type`). | Free, no card | Whole call flow: lookup, real openings, booking (201), appointment readable in NexHealth. **No PMS behind it**, so `appointment_insertion` never fires and `foreign_id` stays null. |
| **2. Open Dental demo sync** (optional) | Free Open Dental demo on a Windows VM (Parallels trial on the Mac, or a Windows EC2), connected to the demo practice with "Create new sync". | Free (VM aside) | A booking actually lands in a PMS and the `appointment_insertion.complete` webhook arrives. Same pipeline Dentrix uses, different PMS. |
| **3. Real Dentrix** | NexHealth offers no Dentrix sandbox; Dentrix is licensed software (Henry Schein One). | n/a | Only possible at the first real office: ask them for an "AI TEST" operatory/provider column and a fake patient for the first test bookings. |

Dentrix specifics worth knowing before office #1:
- Dentrix takes every booking write, cancels, confirms, check-ins, reschedules and notes.
- New patients reach Dentrix **with their first appointment** (v3.0.0 `POST /patients` stays in NexHealth). Dentrix needs a real gender.
- NexHealth reads on-prem systems every 10–15 minutes, so a slot booked at the front desk minutes ago can still look open. The tool handles a rejected write ("that time was just taken").
- Openings come from **NexHealth working hours + appointment types**, which someone sets up per location. `scripts/nexhealth-sandbox.js setup` shows the shape; each real office needs the same onboarding.

## Cost

- Sandbox: **$0**.
- Production (Builder): $0.10 per API call, $0.05 per webhook. NexHealth's own calculator puts a typical location at **about $15/month**. Upgrading includes 10,000 free calls and 10,000 free webhooks.
- **BAAs are listed under the Scale (talk to sales) tier**, not Builder. Ask NexHealth in writing whether Builder can sign a BAA before the first real office.

## Steps

1. **Sign up** (needs Phani's OK): https://developers.nexhealth.com/signup → API Key page → *Create sandbox API key* (shown once; store it in 1Password, not in git).
2. **Build the sample office** on the Mac:
   ```bash
   cd dental
   export NEXHEALTH_API_KEY=<sandbox key>
   node scripts/nexhealth-sandbox.js discover     # what the demo practice has
   node scripts/nexhealth-sandbox.js setup        # visit types + Mon–Fri 8–5 hours, writes nexhealth-office.json
   node scripts/nexhealth-sandbox.js smoke        # books + cancels one fake cleaning over the API
   ```
3. **Create a separate test office** (Club Center stays in request mode) on its own Retell number:
   ```bash
   node scripts/dental-office.js add --name "Svaraa Test Dental (sandbox)" --phone +1XXXXXXXXXX \
     --email <you> --copy-from <Club Center office id>
   node scripts/dental-office.js nexhealth <new office id> --file nexhealth-office.json --live
   ```
   The phone number must also be imported into Retell and pointed at the inbound agent (same as Club Center).
4. **Deploy** (needs Phani's OK) with `NEXHEALTH_API_KEY=<sandbox key>` and `NEXHEALTH_KEY_MODE=sandbox` in `deploy/.env.deploy`, then `bash deploy/aws-deploy.sh`.
   `NEXHEALTH_KEY_MODE=sandbox` is what lets the AI say "you're booked" after the demo practice's 201. Without it, or on any office not flagged `sandbox: true`, the AI waits for the PMS write-back as in production.
5. **Call the test number.** Script: new patient "Testy Svaraa", born Jan 1 1990, wants a cleaning next Tuesday morning. Then check:
   - the appointment in the Developer Portal / `GET /appointments` for the location,
   - the call in the Svaraa dashboard with outcome *booked*.
   Repeat as an existing patient from the demo data (run `discover` for names) and ask "when is my next appointment?".
6. **(Level 2 only)** after connecting an Open Dental sync: `node scripts/nexhealth-sandbox.js webhook https://<api>/nexhealth/webhook`, put the printed `NEXHEALTH_WEBHOOK_SECRET` in `.env.deploy`, redeploy, set the office's `sandbox` to false, and confirm bookings flip to *confirmed* when the webhook lands.

## Bugs this round fixed (found by checking the real docs)

These would have broken the first live booking; the mocks had the same wrong shapes, so tests passed.
- Slots: NexHealth puts the provider on the slot group (`pid`), not on each slot, so bookings went out with no provider.
- Webhooks: NexHealth sends `event_name` and `data.appointment.id` (not `event` / `data.appointment_id`) and signs with an HMAC `signature` header; our endpoint expected a custom token header NexHealth can't send, so every confirmation would have been rejected.
- `timed_out` / `incomplete` insertions are now treated as failed (team gets a callback task).
- Patient search no longer sends the phone number (NexHealth ORs it in, so a whole household matched).
- Phones go as 10 digits; a duplicate new patient reuses the existing id; the legacy `Accept` header is gone.
