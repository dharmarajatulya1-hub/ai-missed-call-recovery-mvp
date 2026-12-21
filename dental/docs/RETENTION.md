# How long recordings and transcripts are kept

An owner picks a period in **Settings > Security** (30 days to 10 years; 90 is our suggestion). Not picked: kept, as before.

Once a day, for calls older than the period:

- the recording is tagged `expire=yes`, and the bucket's own rule deletes it and its old versions, usually within 2 to 3 days
- the transcript is removed from the call

The call, its summary, notes, requests, messages and history stay. A new or changed period waits a day before its first cleanup.

## Copies that last longer

| Copy | Kept |
|---|---|
| Retell's own copy | 7 days (`RETELL_RETENTION_DAYS`) |
| Database point-in-time recovery | 35 days |
| Daily AWS backups | 35 days |
| Monthly AWS backups | 1 year, unless set lower with `MONTHLY_BACKUP_DAYS` |

So today a recording an office asked us to delete after 90 days can sit in a monthly backup for up to a year more. Lowering
`MONTHLY_BACKUP_DAYS` changes new backups only. After restoring a backup, set the office's `watermark` in the `RETENTION` item back to
empty so cleanup goes over the old calls again.

## Turning it on

An AWS admin runs `deploy/safety-setup.sh` (preview), then `deploy/safety-setup.sh --apply`. Until then the setting shows as not set up
and nothing can be deleted. Afterwards an owner still has to pick a period.
