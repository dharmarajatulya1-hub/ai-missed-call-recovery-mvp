# Lab tab

The office opens a case for an outside dental lab, attaches the patient's chart or X-rays, shares it with the lab, and both sides message about it.

## How it works

1. **New case**: patient, what to make, teeth, shade, lab, due date, instructions.
2. **Attach** files: PDF, JPG or PNG, up to 4 MB each, 20 per case. The type is checked from the file's contents.
3. **Make a link**: the office gets a private link and a 6-digit code, each shown once. It sends the link itself ("Email the link" opens its own mail app) and gives the code by phone. Svaraa never contacts a lab.
4. The lab opens the link, enters the code, and sees that one case. It can open files, send messages, and mark the work started or on its way back. No account.
5. A new message from the lab shows as a number on the Lab menu item. There is no email or text alert yet, in either direction.

## Who can use it

The role permission `manage_lab` ("Manage lab cases and patient files"): Practice Owner, Office Manager and Dentist by default. Offices change it in Settings > Roles. Checked on the server for every request.

## The lab's link

- The link holds 256 random bits after a `#`, so it does not reach server logs. Only its hash is stored.
- Five wrong codes in a row lock it, and the case page tells the office. A lock stops new sign-ins; a session that is already open keeps working until the office turns the link off.
- It ends for good after 30 days, when the office turns it off, makes a new one or changes the lab, or when the case is finished or cancelled. That also ends sessions that are already open. A file link that was opened just before works for up to 5 more minutes.
- A session lasts 8 hours, ends when the tab closes, and after 15 idle minutes.
- Staff emails are never sent to the lab.

## Protection

Files are in the call-recordings bucket under `recordings/<office>/lab/`, so they get the same KMS key, TLS and public-access rules, and open only through links that last 5 minutes. (That prefix is the only one the Lambda role can use, so no AWS change is needed.) Details and messages are in the `-items` table. Every read and change by staff or a lab is in the access log, with the id of the file.

A removed file disappears at once from the case for everyone (a link to it that was just opened works for up to 5 more minutes). Its stored copy is deleted by the bucket rule that `deploy/safety-setup.sh` installs; until that has run, the copy stays in the private bucket. A removed file that could not be marked for deletion is queued, and the housekeeping job tries again until it works. The recording retention setting does not cover lab files.

## Real patients

Off. Every case, and every change of a patient's name, must be marked as a sample until `LAB_REAL_PATIENTS=1` is set on the Lambda itself. The deploy script does not read it from its settings file; it keeps whatever the Lambda has. To turn it off again, remove it from the Lambda. Set it only after the AWS agreement (BAA) is signed and the office is covered with its lab.

## Not built

3D scans (STL) and other files over 4 MB: they need direct-to-bucket uploads, which needs an AWS change. Files sent by the lab. Alerts for new messages.
