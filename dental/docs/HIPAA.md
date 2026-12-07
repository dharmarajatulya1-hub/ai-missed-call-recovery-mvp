# HIPAA runbook (Svaraa Dental)

The compliance checklist (BAA tracker, risk assessment, policies, breach procedure) is kept as a
shared doc; this file covers the technical side only.

## Deploy and verify

```bash
cd dental
bash deploy/aws-deploy.sh     # app + PHI resources (customer KMS key, tables, bucket, Lambda, Cognito, Retell)
bash deploy/hipaa-harden.sh   # account-level: CloudTrail, AWS Backup, Access Analyzer, password policy, S3 BPA
bash deploy/hipaa-check.sh    # read-only PASS/FAIL report; run any time
```

All three are idempotent. Nothing here deletes data.

## Where data lives

| Data | Where | Protection |
| --- | --- | --- |
| Calls, transcripts, callers, notes | DynamoDB `svaraa-dental-calls` / `-items` | KMS key `alias/svaraa-dental-phi`, PITR 35 d, deletion protection, AWS Backup |
| Recordings | S3 `svaraa-dental-recordings-<acct>/recordings/` | Same key (enforced by bucket policy), TLS 1.2+, versioned, private |
| Office settings, phone → office | DynamoDB `-items` (`OFFICE#<id>`, `PHONE#<e164>`) | Same as calls |
| Access log (who viewed / exported / played what) | DynamoDB `-items` `ACCESS#<day>` | No TTL (6 y), Lambda role cannot update or delete it |
| AWS API + recording access log | CloudTrail `svaraa-dental-audit` → S3 `svaraa-dental-audit-<acct>` | Log-file validation, 6 y, deletes denied |
| App logs | CloudWatch `/aws/lambda/svaraa-dental-api` | No PHI (allowlist), KMS, 1 y |
| Retell's copy | Retell | 7 days, signed URLs expiring in 1 h (BAA required) |

Supabase is not used by the dental product at runtime. Never put patient data in it.

## Restore

- Table, any second in the last 35 days: `aws dynamodb restore-table-to-point-in-time --source-table-name svaraa-dental-calls --target-table-name svaraa-dental-calls-restored --use-latest-restorable-time` (then compare and copy back).
- Older: AWS Backup vault `svaraa-dental-vault` (daily 35 d, monthly 1 y).
- A recording: previous object versions are kept 35 days.

Test a restore once a quarter and note it in the compliance doc.

## Offboarding a staff member

`aws cognito-idp admin-user-global-sign-out` then `admin-disable-user` on the same day, and set
their `STAFF#<sub>` rows to `active=false`.
