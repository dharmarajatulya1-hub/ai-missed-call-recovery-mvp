#!/usr/bin/env bash
# Read-only HIPAA technical-safeguard check for the Svaraa Dental AWS stack. Changes nothing.
# Prints PASS / FAIL / WARN per control and exits 1 if any FAIL.  Usage: bash deploy/hipaa-check.sh
set -uo pipefail
cd "$(dirname "$0")/.."
[ -f deploy/.env.deploy ] && { set -a; source deploy/.env.deploy; set +a; }
REGION="${AWS_REGION:-us-east-1}"; export AWS_REGION="$REGION" AWS_DEFAULT_REGION="$REGION" AWS_PAGER=""
PREFIX="${PREFIX:-svaraa-dental}"
ACCOUNT=$(aws sts get-caller-identity --query Account --output text)
CALLER=$(aws sts get-caller-identity --query Arn --output text)
FN="$PREFIX-api"; BUCKET="$PREFIX-recordings-$ACCOUNT"; ROLE="$PREFIX-lambda"
FAILS=0
pass() { printf 'PASS  %s\n' "$*"; }
fail() { printf 'FAIL  %s\n' "$*"; FAILS=$((FAILS+1)); }
warn() { printf 'WARN  %s\n' "$*"; }
chk() { if [ "$2" = "$3" ]; then pass "$1"; else fail "$1 (is: $2)"; fi; }
q() { "$@" 2>/dev/null || echo "ERR"; }

KMS_ARN=$(q aws kms describe-key --key-id "alias/$PREFIX-phi" --query KeyMetadata.Arn --output text)
[ "$KMS_ARN" != "ERR" ] && pass "KMS customer key alias/$PREFIX-phi exists" || fail "KMS customer key alias/$PREFIX-phi missing"
chk "KMS key rotation on" "$(q aws kms get-key-rotation-status --key-id "$KMS_ARN" --query KeyRotationEnabled --output text)" "True"

for T in "$PREFIX-calls" "$PREFIX-items"; do
  chk "DynamoDB $T encrypted with PHI key" "$(q aws dynamodb describe-table --table-name "$T" --query Table.SSEDescription.KMSMasterKeyArn --output text)" "$KMS_ARN"
  chk "DynamoDB $T point-in-time recovery" "$(q aws dynamodb describe-continuous-backups --table-name "$T" --query ContinuousBackupsDescription.PointInTimeRecoveryDescription.PointInTimeRecoveryStatus --output text)" "ENABLED"
  chk "DynamoDB $T deletion protection" "$(q aws dynamodb describe-table --table-name "$T" --query Table.DeletionProtectionEnabled --output text)" "True"
done

chk "S3 recordings: all public access blocked" "$(q aws s3api get-public-access-block --bucket "$BUCKET" --query 'PublicAccessBlockConfiguration.[BlockPublicAcls,IgnorePublicAcls,BlockPublicPolicy,RestrictPublicBuckets]' --output text | tr '\t' ,)" "True,True,True,True"
chk "S3 recordings: default encryption uses PHI key" "$(q aws s3api get-bucket-encryption --bucket "$BUCKET" --query 'ServerSideEncryptionConfiguration.Rules[0].ApplyServerSideEncryptionByDefault.KMSMasterKeyID' --output text)" "$KMS_ARN"
POL=$(q aws s3api get-bucket-policy --bucket "$BUCKET" --query Policy --output text)
echo "$POL" | grep -q '"aws:SecureTransport":"false"' && pass "S3 recordings: TLS-only policy" || fail "S3 recordings: TLS-only policy missing"
echo "$POL" | grep -q 'OnlyPhiKey' && pass "S3 recordings: uploads must use PHI key" || fail "S3 recordings: key-enforcement policy missing"
chk "S3 recordings: versioning" "$(q aws s3api get-bucket-versioning --bucket "$BUCKET" --query Status --output text)" "Enabled"
BAD=0
for K in $(q aws s3api list-objects-v2 --bucket "$BUCKET" --prefix recordings/ --query 'Contents[].Key' --output text); do
  [ "$K" = "None" ] || [ "$K" = "ERR" ] && continue
  [ "$(q aws s3api head-object --bucket "$BUCKET" --key "$K" --query SSEKMSKeyId --output text)" = "$KMS_ARN" ] || BAD=$((BAD+1))
done
chk "S3 recordings: every stored recording on PHI key (wrong: $BAD)" "$BAD" "0"
[ "$(q aws s3control get-public-access-block --account-id "$ACCOUNT" --query 'PublicAccessBlockConfiguration.RestrictPublicBuckets' --output text)" = "True" ] \
  && pass "S3 account-wide Block Public Access" || warn "S3 account-wide Block Public Access off (another bucket in the account is public; PHI buckets are blocked individually)"

chk "Lambda environment secrets encrypted with PHI key" "$(q aws lambda get-function-configuration --function-name "$FN" --query KMSKeyArn --output text)" "$KMS_ARN"
chk "Lambda NODE_ENV=production (signature bypass impossible)" "$(q aws lambda get-function-configuration --function-name "$FN" --query Environment.Variables.NODE_ENV --output text)" "production"
chk "Lambda log group encrypted with PHI key" "$(q aws logs describe-log-groups --log-group-name-prefix "/aws/lambda/$FN" --query 'logGroups[0].kmsKeyId' --output text)" "$KMS_ARN"
RET=$(q aws logs describe-log-groups --log-group-name-prefix "/aws/lambda/$FN" --query 'logGroups[0].retentionInDays' --output text)
[ "$RET" != "None" ] && [ "$RET" != "ERR" ] && pass "Lambda log retention set ($RET days)" || fail "Lambda log retention not set (logs kept forever)"
ENVKEYS=$(q aws lambda get-function-configuration --function-name "$FN" --query 'keys(Environment.Variables)' --output text)
echo "$ENVKEYS" | grep -q SUPABASE && fail "Lambda still holds a Supabase key (office settings should be in DynamoDB)" || pass "No Supabase credential in the Lambda (office settings in DynamoDB)"
ATT=$(q aws iam list-attached-role-policies --role-name "$ROLE" --query 'AttachedPolicies[].PolicyName' --output text)
[ -z "$ATT" ] || [ "$ATT" = "None" ] && pass "Lambda role: no broad AWS-managed policies" || fail "Lambda role has managed policies attached: $ATT"
q aws iam get-role-policy --role-name "$ROLE" --policy-name "$PREFIX-data" --query PolicyDocument --output json | grep -q AuditLogAppendOnly \
  && pass "Lambda role: audit log is append-only" || fail "Lambda role: audit-log protection missing"
URLAUTH=$(q aws lambda get-function-url-config --function-name "$FN" --query AuthType --output text)
[ "$URLAUTH" = "NONE" ] && warn "Function URL is public by design: Retell requests are HMAC-signed, dashboard API needs a Cognito token (checked below)"

URL=$(q aws lambda get-function-url-config --function-name "$FN" --query FunctionUrl --output text); URL="${URL%/}"
if [ "$URL" != "ERR" ]; then
  chk "Unsigned Retell webhook rejected" "$(curl -s -o /dev/null -w '%{http_code}' -X POST "$URL/retell/events" -d '{}')" "401"
  chk "Dashboard API without login rejected" "$(curl -s -o /dev/null -w '%{http_code}' "$URL/api/calls")" "401"
  H=$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 "http://${URL#https://}/healthz")
  [ "$H" != "200" ] && pass "Plain HTTP does not serve the API (got $H)" || fail "API answers over plain HTTP"
  curl -s -o /dev/null -D - "$URL/app" | grep -qi '^strict-transport-security' && pass "Dashboard sends HSTS" || fail "Dashboard missing HSTS header (deploy latest code)"
fi

POOL_ID=$(q aws cognito-idp list-user-pools --max-results 60 --query "UserPools[?Name=='$PREFIX-staff'].Id | [0]" --output text)
chk "Cognito MFA required" "$(q aws cognito-idp describe-user-pool --user-pool-id "$POOL_ID" --query UserPool.MfaConfiguration --output text)" "ON"
chk "Cognito invite-only (no self sign-up)" "$(q aws cognito-idp describe-user-pool --user-pool-id "$POOL_ID" --query UserPool.AdminCreateUserConfig.AllowAdminCreateUserOnly --output text)" "True"
chk "Cognito deletion protection" "$(q aws cognito-idp describe-user-pool --user-pool-id "$POOL_ID" --query UserPool.DeletionProtection --output text)" "ACTIVE"
CID=$(q aws cognito-idp list-user-pool-clients --user-pool-id "$POOL_ID" --query "UserPoolClients[?ClientName=='dashboard'].ClientId | [0]" --output text)
chk "Cognito refresh tokens expire within 12 h" "$(q aws cognito-idp describe-user-pool-client --user-pool-id "$POOL_ID" --client-id "$CID" --query 'UserPoolClient.[RefreshTokenValidity,TokenValidityUnits.RefreshToken]' --output text | tr '\t' ' ')" "12 hours"
chk "Cognito token revocation on" "$(q aws cognito-idp describe-user-pool-client --user-pool-id "$POOL_ID" --client-id "$CID" --query UserPoolClient.EnableTokenRevocation --output text)" "True"

TRAIL=$(q aws cloudtrail get-trail-status --name "$PREFIX-audit" --query IsLogging --output text)
chk "CloudTrail $PREFIX-audit logging" "$TRAIL" "True"
chk "CloudTrail log-file validation" "$(q aws cloudtrail get-trail --name "$PREFIX-audit" --query Trail.LogFileValidationEnabled --output text)" "True"
q aws cloudtrail get-event-selectors --trail-name "$PREFIX-audit" --output json | grep -q "$BUCKET" && pass "CloudTrail records recording-bucket access" || fail "CloudTrail data events for recordings missing"
PLAN=$(q aws backup list-backup-plans --query "BackupPlansList[?BackupPlanName=='$PREFIX-plan'].BackupPlanId | [0]" --output text)
[ "$PLAN" != "None" ] && [ "$PLAN" != "ERR" ] && pass "AWS Backup plan $PREFIX-plan" || fail "AWS Backup plan missing"
chk "IAM Access Analyzer" "$(q aws accessanalyzer list-analyzers --type ACCOUNT --query 'length(analyzers)' --output text | sed 's/^[1-9][0-9]*$/on/')" "on"

SUM=$(q aws iam get-account-summary --query 'SummaryMap.[AccountMFAEnabled,AccountAccessKeysPresent]' --output text | tr '\t' ,)
chk "Root user has MFA" "${SUM%%,*}" "1"
chk "Root user has no access keys" "${SUM##*,}" "0"
case "$CALLER" in *:root) fail "This CLI is signed in as the root user; use an IAM user/role with MFA" ;; *) pass "CLI is not the root user ($CALLER)" ;; esac
[ "$(q aws guardduty list-detectors --query 'length(DetectorIds)' --output text)" = "0" ] && warn "GuardDuty off (paid, optional; recommended before many offices)"

echo; [ "$FAILS" = 0 ] && echo "All technical checks passed." || echo "$FAILS check(s) failed."
exit $([ "$FAILS" = 0 ] && echo 0 || echo 1)
