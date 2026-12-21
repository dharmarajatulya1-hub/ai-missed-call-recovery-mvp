#!/usr/bin/env bash
# Account-level HIPAA safeguards for Svaraa Dental. Idempotent; run after deploy/aws-deploy.sh.
#
#   CloudTrail   <prefix>-audit: all regions, log-file validation, + S3 data events on the recordings
#                bucket (who read/wrote which recording). Logs kept 6 years (Glacier after 90 days).
#   AWS Backup   <prefix>-vault (PHI key), daily backups kept 35 days + monthly kept 1 year,
#                for everything tagged phi=true (DynamoDB tables, recordings bucket).
#   IAM          Access Analyzer (free), account password policy (14+ chars, 90-day rotation, no reuse).
#   S3           account-wide Block Public Access, only if no bucket in the account is public today.
#   Cognito      deletion protection on the staff pool.
# Then runs deploy/hipaa-check.sh.
#
# Cost at pilot volume: well under $1/month (first CloudTrail trail is free; S3 data events
# $0.10 per 100k; backup storage $0.10/GB-month on a few MB). Nothing here is a paid subscription.
# NOT turned on (paid, ask first): GuardDuty, AWS Config, Security Hub, Macie.
set -euo pipefail
cd "$(dirname "$0")/.."
ENV_FILE="${ENV_FILE:-deploy/.env.deploy}"
[ -f "$ENV_FILE" ] && { set -a; source "$ENV_FILE"; set +a; }
REGION="${AWS_REGION:-us-east-1}"; export AWS_REGION="$REGION" AWS_DEFAULT_REGION="$REGION" AWS_PAGER=""
PREFIX="${PREFIX:-svaraa-dental}"
ACCOUNT=$(aws sts get-caller-identity --query Account --output text)
BUCKET="$PREFIX-recordings-$ACCOUNT"; TRAIL_BUCKET="$PREFIX-audit-$ACCOUNT"; TRAIL="$PREFIX-audit"
KMS_ARN=$(aws kms describe-key --key-id "alias/$PREFIX-phi" --query KeyMetadata.Arn --output text)
log() { printf '\n== %s\n' "$*"; }

# ---------- CloudTrail ----------
log "CloudTrail"
if ! aws s3api head-bucket --bucket "$TRAIL_BUCKET" 2>/dev/null; then
  if [ "$REGION" = "us-east-1" ]; then aws s3api create-bucket --bucket "$TRAIL_BUCKET" >/dev/null
  else aws s3api create-bucket --bucket "$TRAIL_BUCKET" --create-bucket-configuration LocationConstraint="$REGION" >/dev/null; fi
fi
aws s3api put-public-access-block --bucket "$TRAIL_BUCKET" --public-access-block-configuration BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
aws s3api put-bucket-ownership-controls --bucket "$TRAIL_BUCKET" --ownership-controls 'Rules=[{ObjectOwnership=BucketOwnerEnforced}]'
# Trail logs hold API metadata and object keys (office/call ids), not PHI: SSE-S3 is enough and avoids a KMS dependency.
aws s3api put-bucket-encryption --bucket "$TRAIL_BUCKET" --server-side-encryption-configuration '{"Rules":[{"ApplyServerSideEncryptionByDefault":{"SSEAlgorithm":"AES256"}}]}'
aws s3api put-bucket-versioning --bucket "$TRAIL_BUCKET" --versioning-configuration Status=Enabled
aws s3api put-bucket-lifecycle-configuration --bucket "$TRAIL_BUCKET" --lifecycle-configuration '{"Rules":[{"ID":"retain-6-years","Status":"Enabled","Filter":{},
  "Transitions":[{"Days":90,"StorageClass":"GLACIER_IR"}],"Expiration":{"Days":2200},"NoncurrentVersionExpiration":{"NoncurrentDays":30}}]}'
aws s3api put-bucket-tagging --bucket "$TRAIL_BUCKET" --tagging 'TagSet=[{Key=app,Value=svaraa-dental},{Key=audit,Value=true}]'
TRAIL_ARN="arn:aws:cloudtrail:$REGION:$ACCOUNT:trail/$TRAIL"
aws s3api put-bucket-policy --bucket "$TRAIL_BUCKET" --policy "{\"Version\":\"2012-10-17\",\"Statement\":[
 {\"Sid\":\"AclCheck\",\"Effect\":\"Allow\",\"Principal\":{\"Service\":\"cloudtrail.amazonaws.com\"},\"Action\":\"s3:GetBucketAcl\",\"Resource\":\"arn:aws:s3:::$TRAIL_BUCKET\",\"Condition\":{\"StringEquals\":{\"aws:SourceArn\":\"$TRAIL_ARN\"}}},
 {\"Sid\":\"Write\",\"Effect\":\"Allow\",\"Principal\":{\"Service\":\"cloudtrail.amazonaws.com\"},\"Action\":\"s3:PutObject\",\"Resource\":\"arn:aws:s3:::$TRAIL_BUCKET/AWSLogs/$ACCOUNT/*\",\"Condition\":{\"StringEquals\":{\"aws:SourceArn\":\"$TRAIL_ARN\"}}},
 {\"Sid\":\"TLSOnly\",\"Effect\":\"Deny\",\"Principal\":\"*\",\"Action\":\"s3:*\",\"Resource\":[\"arn:aws:s3:::$TRAIL_BUCKET\",\"arn:aws:s3:::$TRAIL_BUCKET/*\"],\"Condition\":{\"Bool\":{\"aws:SecureTransport\":\"false\"}}},
 {\"Sid\":\"NoDeletes\",\"Effect\":\"Deny\",\"Principal\":\"*\",\"Action\":[\"s3:DeleteObject\",\"s3:DeleteObjectVersion\"],\"Resource\":[\"arn:aws:s3:::$TRAIL_BUCKET\",\"arn:aws:s3:::$TRAIL_BUCKET/*\"],\"Condition\":{\"StringNotLike\":{\"aws:PrincipalArn\":\"arn:aws:iam::$ACCOUNT:root\"}}}]}"

# If another trail already records management events, ours records only data events (a second copy of
# management events is billed). Otherwise ours records both.
OTHER_MGMT=$(aws cloudtrail describe-trails --query "trailList[?Name!='$TRAIL' && IsMultiRegionTrail].Name" --output text)
MGMT=true; [ -n "$OTHER_MGMT" ] && [ "$OTHER_MGMT" != "None" ] && MGMT=false
if ! aws cloudtrail get-trail --name "$TRAIL" >/dev/null 2>&1; then
  aws cloudtrail create-trail --name "$TRAIL" --s3-bucket-name "$TRAIL_BUCKET" --is-multi-region-trail \
    --enable-log-file-validation --include-global-service-events --tags-list Key=app,Value=svaraa-dental >/dev/null
else
  aws cloudtrail update-trail --name "$TRAIL" --s3-bucket-name "$TRAIL_BUCKET" --is-multi-region-trail \
    --enable-log-file-validation --include-global-service-events >/dev/null
fi
aws cloudtrail put-event-selectors --trail-name "$TRAIL" --advanced-event-selectors "[
  $( [ "$MGMT" = true ] && echo '{"Name":"Management events","FieldSelectors":[{"Field":"eventCategory","Equals":["Management"]}]},' )
  {\"Name\":\"Recordings bucket reads and writes\",\"FieldSelectors\":[{\"Field\":\"eventCategory\",\"Equals\":[\"Data\"]},
   {\"Field\":\"resources.type\",\"Equals\":[\"AWS::S3::Object\"]},{\"Field\":\"resources.ARN\",\"StartsWith\":[\"arn:aws:s3:::$BUCKET/\"]}]}]" >/dev/null
aws cloudtrail start-logging --name "$TRAIL"
echo "trail $TRAIL -> s3://$TRAIL_BUCKET (management events here: $MGMT)"

# ---------- AWS Backup ----------
log "AWS Backup"
VAULT="$PREFIX-vault"; BROLE="$PREFIX-backup"
aws backup describe-backup-vault --backup-vault-name "$VAULT" >/dev/null 2>&1 || \
  aws backup create-backup-vault --backup-vault-name "$VAULT" --encryption-key-arn "$KMS_ARN" --backup-vault-tags app=svaraa-dental >/dev/null
if ! aws iam get-role --role-name "$BROLE" >/dev/null 2>&1; then
  aws iam create-role --role-name "$BROLE" --assume-role-policy-document \
    '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"backup.amazonaws.com"},"Action":"sts:AssumeRole"}]}' >/dev/null
  for P in AWSBackupServiceRolePolicyForBackup AWSBackupServiceRolePolicyForRestores; do
    aws iam attach-role-policy --role-name "$BROLE" --policy-arn "arn:aws:iam::aws:policy/service-role/$P"
  done
  for P in AWSBackupServiceRolePolicyForS3Backup AWSBackupServiceRolePolicyForS3Restore; do
    aws iam attach-role-policy --role-name "$BROLE" --policy-arn "arn:aws:iam::aws:policy/$P"
  done
  aws iam put-role-policy --role-name "$BROLE" --policy-name phi-key --policy-document "{\"Version\":\"2012-10-17\",\"Statement\":[
    {\"Effect\":\"Allow\",\"Action\":[\"kms:Decrypt\",\"kms:Encrypt\",\"kms:GenerateDataKey*\",\"kms:ReEncrypt*\",\"kms:DescribeKey\",\"kms:CreateGrant\"],\"Resource\":\"$KMS_ARN\"}]}"
  sleep 10
fi
PLAN_ID=$(aws backup list-backup-plans --query "BackupPlansList[?BackupPlanName=='$PREFIX-plan'].BackupPlanId | [0]" --output text)
PLAN="{\"BackupPlanName\":\"$PREFIX-plan\",\"Rules\":[
  {\"RuleName\":\"daily\",\"TargetBackupVaultName\":\"$VAULT\",\"ScheduleExpression\":\"cron(0 9 * * ? *)\",\"StartWindowMinutes\":60,\"CompletionWindowMinutes\":480,\"Lifecycle\":{\"DeleteAfterDays\":35}},
  {\"RuleName\":\"monthly\",\"TargetBackupVaultName\":\"$VAULT\",\"ScheduleExpression\":\"cron(0 10 1 * ? *)\",\"StartWindowMinutes\":60,\"CompletionWindowMinutes\":720,\"Lifecycle\":{\"DeleteAfterDays\":${MONTHLY_BACKUP_DAYS:-365}}}]}"
if [ "$PLAN_ID" = "None" ] || [ -z "$PLAN_ID" ]; then
  PLAN_ID=$(aws backup create-backup-plan --backup-plan "$PLAN" --query BackupPlanId --output text)
else
  aws backup update-backup-plan --backup-plan-id "$PLAN_ID" --backup-plan "$PLAN" >/dev/null
fi
if [ "$(aws backup list-backup-selections --backup-plan-id "$PLAN_ID" --query 'length(BackupSelectionsList)' --output text)" = "0" ]; then
  aws backup create-backup-selection --backup-plan-id "$PLAN_ID" --backup-selection "{\"SelectionName\":\"phi-tagged\",
    \"IamRoleArn\":\"arn:aws:iam::$ACCOUNT:role/$BROLE\",\"ListOfTags\":[{\"ConditionType\":\"STRINGEQUALS\",\"ConditionKey\":\"phi\",\"ConditionValue\":\"true\"}]}" >/dev/null
fi
# DynamoDB advanced backup features are needed for vault encryption with our key.
aws backup update-region-settings --resource-type-opt-in-preference DynamoDB=true,S3=true >/dev/null
aws dynamodb describe-continuous-backups --table-name "$PREFIX-calls" >/dev/null # sanity
echo "plan $PREFIX-plan: daily (35 d) + monthly (1 y) for resources tagged phi=true"

# ---------- IAM ----------
log "IAM"
aws accessanalyzer list-analyzers --type ACCOUNT --query 'analyzers[0].name' --output text 2>/dev/null | grep -qv None || \
  aws accessanalyzer create-analyzer --analyzer-name "$PREFIX-access" --type ACCOUNT >/dev/null
aws iam update-account-password-policy --minimum-password-length 14 --require-symbols --require-numbers \
  --require-uppercase-characters --require-lowercase-characters --allow-users-to-change-password \
  --max-password-age 90 --password-reuse-prevention 12
echo "Access Analyzer on; IAM password policy set (applies at each user's next password change)"

# ---------- S3 account-wide Block Public Access ----------
log "S3 account Block Public Access"
PUBLIC=""
for B in $(aws s3api list-buckets --query 'Buckets[].Name' --output text); do
  if [ "$(aws s3api get-bucket-policy-status --bucket "$B" --query PolicyStatus.IsPublic --output text 2>/dev/null)" = "True" ]; then PUBLIC="$PUBLIC $B"; fi
done
if [ -z "$PUBLIC" ]; then
  aws s3control put-public-access-block --account-id "$ACCOUNT" --public-access-block-configuration \
    BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
  echo "on for the whole account"
else
  echo "SKIPPED: these buckets are public today and would break:$PUBLIC (the PHI buckets are blocked individually)"
fi

# ---------- Cognito ----------
log "Cognito"
POOL_ID=$(aws cognito-idp list-user-pools --max-results 60 --query "UserPools[?Name=='$PREFIX-staff'].Id | [0]" --output text)
[ "$POOL_ID" != "None" ] && node scripts/cognito-protect.js "$POOL_ID"

bash deploy/hipaa-check.sh
