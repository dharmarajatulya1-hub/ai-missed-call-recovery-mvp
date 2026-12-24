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

### Code-only deploys (deploy key on Phani's Mac)

Day-to-day code deploys use a dedicated IAM user, `svaraa-dental-deploy`, so they don't depend on the
admin login staying fresh. Its access key is stored only on Phani's Mac, in the `svaraa-deploy` profile
of `~/.aws/credentials` (file mode 600). It is never in the repo, `.env*` files, CI, chat or logs.

```bash
cd dental && npm run build:web && zip -qr /tmp/svaraa-api.zip src package.json -x '*.test.js'
aws lambda update-function-code --profile svaraa-deploy --function-name svaraa-dental-api --zip-file fileb:///tmp/svaraa-api.zip
```

What the key can do (inline policy `svaraa-dental-api-code-deploy`, on the `svaraa-dental-api`
function ARN only): `lambda:UpdateFunctionCode`, `lambda:GetFunction`,
`lambda:GetFunctionConfiguration`, `lambda:PublishVersion`.

What it can't do: change environment variables or any other function setting
(no `UpdateFunctionConfiguration`), touch any other function, or read or write DynamoDB, S3, KMS, logs
or IAM. It has no console password. If the Mac is lost or compromised, delete the key at once (below);
the worst it could have done is replace the code of that one function, which CloudTrail records.

Rotate it (run with the admin login; then put the new key in the `svaraa-deploy` profile and delete the old one):

```bash
aws iam create-access-key --user-name svaraa-dental-deploy
aws iam delete-access-key --user-name svaraa-dental-deploy --access-key-id <OLD_KEY_ID>
```

Delete it entirely:

```bash
aws iam delete-access-key --user-name svaraa-dental-deploy --access-key-id "$(aws iam list-access-keys --user-name svaraa-dental-deploy --query 'AccessKeyMetadata[0].AccessKeyId' --output text)"
aws iam delete-user-policy --user-name svaraa-dental-deploy --policy-name svaraa-dental-api-code-deploy && aws iam delete-user --user-name svaraa-dental-deploy
# then remove the [svaraa-deploy] section from ~/.aws/credentials and ~/.aws/config
```

Infrastructure changes (`deploy/aws-deploy.sh`, `hipaa-harden.sh`) still need the admin login.

## Where data lives

| Data | Where | Protection |
| --- | --- | --- |
| Calls, transcripts, callers, notes | DynamoDB `svaraa-dental-calls` / `-items` | KMS key `alias/svaraa-dental-phi`, PITR 35 d, deletion protection, AWS Backup |
| Recordings | S3 `svaraa-dental-recordings-<acct>/recordings/` | Same key (enforced by bucket policy), TLS 1.2+, versioned, private |
| Lab case files (charts, X-rays) | S3 `svaraa-dental-recordings-<acct>/recordings/<office>/lab/` | Same as recordings (docs/LAB.md) |
| Lab cases and messages | DynamoDB `-items` (`LABCASE#`, `LABFILE#`, `LABMSG#`) | Same as calls |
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
