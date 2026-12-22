# Error alerts and housekeeping

`src/notify/ops.js` emails us when a call, booking, webhook, text, recording copy or scheduled job fails. An email holds the kind of
problem, the office's name, a code and the time. **Never patient details**: the email provider has no BAA. New report sites must pass only
error codes, never messages or request data. A code with spaces, an @ or a phone-length number is replaced by `unlisted_error`.

- To: `OPS_ALERT_EMAIL` (comma-separated), or else the people in `SVARAA_ADMIN_SUBS`.
- At most one email an hour for the same problem at the same office. A failed send is tried again every 5 minutes, 5 times.
- Problems during a call are emailed after it ends, so the caller never waits for an email to go out.

Every 5 minutes `src/jobs/housekeeping.js` also flags bookings and changes the practice system has not confirmed after 15 minutes, brings Ava
back when a pause is over, runs the daily recording cleanup, and notices a nightly job that did not run. It runs after the outreach tick, and
on its own rule once `deploy/safety-setup.sh` has been run. That script also adds the AWS alarms for when the Lambda itself is down, which
code inside it cannot report.

Urgent calls and patient texts that need a person at the office are a separate thing: see `URGENT.md`. `page_failed` and `page_unanswered` tell us when that did not work.
