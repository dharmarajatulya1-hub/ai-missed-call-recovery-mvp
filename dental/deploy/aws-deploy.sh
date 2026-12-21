#!/usr/bin/env bash
# Svaraa Dental pilot on AWS. Idempotent: safe to re-run (it updates what exists).
#
# Creates (all HIPAA-eligible once the AWS BAA is accepted; ~$1-2/month at test volume):
#   KMS       alias/<prefix>-phi                 customer-managed key, yearly rotation ($1/month)
#   DynamoDB  <prefix>-calls, <prefix>-items   on-demand, CMK-encrypted, point-in-time recovery, deletion protection
#   S3        <prefix>-recordings-<account>     private, SSE-KMS (CMK only), TLS only, versioned
#   IAM role  <prefix>-lambda                    least privilege for the above + SES + its own log group
# Account-level controls (CloudTrail, AWS Backup, Access Analyzer): deploy/hipaa-harden.sh
#   Lambda    <prefix>-api (Node 22) + public Function URL (Retell signs every request)
#   Cognito   <prefix>-staff user pool (Essentials, free up to 10k users), MFA required, admin-invite only, hosted login
# Then configures Retell (agent + optional test number) via scripts/retell-setup.js.
#
# Usage:  cp deploy/env.example deploy/.env.deploy   # fill it in
#         bash deploy/aws-deploy.sh
# Needs:  aws CLI v2 signed in (aws sts get-caller-identity works), node 18+, zip.
set -euo pipefail
cd "$(dirname "$0")/.."
ENV_FILE="${ENV_FILE:-deploy/.env.deploy}"
[ -f "$ENV_FILE" ] || { echo "Missing $ENV_FILE (copy deploy/env.example)"; exit 1; }
set -a; source "$ENV_FILE"; set +a

REGION="${AWS_REGION:-us-east-1}"; export AWS_REGION="$REGION" AWS_DEFAULT_REGION="$REGION" AWS_PAGER=""
PREFIX="${PREFIX:-svaraa-dental}"
ACCOUNT=$(aws sts get-caller-identity --query Account --output text)
FN="$PREFIX-api"; ROLE="$PREFIX-lambda"; BUCKET="$PREFIX-recordings-$ACCOUNT"
CALLS="$PREFIX-calls"; ITEMS="$PREFIX-items"; POOL_NAME="$PREFIX-staff"
OUT=deploy/.deploy-output.json
log() { printf '\n== %s\n' "$*"; }
: "${STAFF_EMAIL:?}" "${OFFICE_ID:?}"
# Supabase is no longer used at runtime: office settings live in DynamoDB. SUPABASE_URL/KEY are only read
# (if set) to copy dental offices over once; offices already in DynamoDB are never overwritten.
RETELL_API_KEY="${RETELL_API_KEY:-}"; [ -n "$RETELL_API_KEY" ] || echo "NOTE: RETELL_API_KEY empty; AWS deploys now, Retell is skipped. Add it and re-run."

log "Account $ACCOUNT, region $REGION"

# ---------- KMS (customer-managed key for all PHI at rest) ----------
KMS_ALIAS="alias/$PREFIX-phi"
KMS_ARN=$(aws kms describe-key --key-id "$KMS_ALIAS" --query KeyMetadata.Arn --output text 2>/dev/null || true)
KEY_POLICY=$(mktemp)
cat > "$KEY_POLICY" <<JSON
{"Version":"2012-10-17","Statement":[
 {"Sid":"AccountAdmin","Effect":"Allow","Principal":{"AWS":"arn:aws:iam::$ACCOUNT:root"},"Action":"kms:*","Resource":"*"},
 {"Sid":"CloudWatchLogs","Effect":"Allow","Principal":{"Service":"logs.$REGION.amazonaws.com"},
  "Action":["kms:Encrypt*","kms:Decrypt*","kms:ReEncrypt*","kms:GenerateDataKey*","kms:Describe*"],"Resource":"*",
  "Condition":{"ArnLike":{"kms:EncryptionContext:aws:logs:arn":"arn:aws:logs:$REGION:$ACCOUNT:log-group:*"}}}]}
JSON
if [ -z "$KMS_ARN" ] || [ "$KMS_ARN" = "None" ]; then
  log "Creating KMS key $KMS_ALIAS"
  KMS_ARN=$(aws kms create-key --description "Svaraa Dental PHI at rest" --policy "file://$KEY_POLICY" \
    --tags TagKey=app,TagValue=svaraa-dental TagKey=phi,TagValue=true --query KeyMetadata.Arn --output text)
  aws kms create-alias --alias-name "$KMS_ALIAS" --target-key-id "$KMS_ARN"
else
  aws kms put-key-policy --key-id "$KMS_ARN" --policy-name default --policy "file://$KEY_POLICY"
fi
rm -f "$KEY_POLICY"
aws kms enable-key-rotation --key-id "$KMS_ARN"

# ---------- DynamoDB ----------
if ! aws dynamodb describe-table --table-name "$CALLS" >/dev/null 2>&1; then
  log "Creating table $CALLS"
  aws dynamodb create-table --table-name "$CALLS" --billing-mode PAY_PER_REQUEST \
    --attribute-definitions AttributeName=retell_call_id,AttributeType=S AttributeName=office_id,AttributeType=S \
                            AttributeName=started_at,AttributeType=S AttributeName=id,AttributeType=S \
    --key-schema AttributeName=retell_call_id,KeyType=HASH \
    --global-secondary-indexes \
      'IndexName=by_office,KeySchema=[{AttributeName=office_id,KeyType=HASH},{AttributeName=started_at,KeyType=RANGE}],Projection={ProjectionType=ALL}' \
      'IndexName=by_id,KeySchema=[{AttributeName=id,KeyType=HASH}],Projection={ProjectionType=KEYS_ONLY}' \
    --sse-specification Enabled=true,SSEType=KMS,KMSMasterKeyId="$KMS_ARN" --deletion-protection-enabled --tags Key=app,Value=svaraa-dental Key=phi,Value=true >/dev/null
fi
if ! aws dynamodb describe-table --table-name "$ITEMS" >/dev/null 2>&1; then
  log "Creating table $ITEMS"
  aws dynamodb create-table --table-name "$ITEMS" --billing-mode PAY_PER_REQUEST \
    --attribute-definitions AttributeName=pk,AttributeType=S AttributeName=sk,AttributeType=S \
                            AttributeName=gsi1pk,AttributeType=S AttributeName=gsi1sk,AttributeType=S \
    --key-schema AttributeName=pk,KeyType=HASH AttributeName=sk,KeyType=RANGE \
    --global-secondary-indexes \
      'IndexName=gsi1,KeySchema=[{AttributeName=gsi1pk,KeyType=HASH},{AttributeName=gsi1sk,KeyType=RANGE}],Projection={ProjectionType=ALL}' \
    --sse-specification Enabled=true,SSEType=KMS,KMSMasterKeyId="$KMS_ARN" --deletion-protection-enabled --tags Key=app,Value=svaraa-dental Key=phi,Value=true >/dev/null
fi
aws dynamodb wait table-exists --table-name "$CALLS"
aws dynamodb wait table-exists --table-name "$ITEMS"
aws dynamodb update-continuous-backups --table-name "$CALLS" --point-in-time-recovery-specification PointInTimeRecoveryEnabled=true >/dev/null
aws dynamodb update-continuous-backups --table-name "$ITEMS" --point-in-time-recovery-specification PointInTimeRecoveryEnabled=true >/dev/null
aws dynamodb update-time-to-live --table-name "$ITEMS" --time-to-live-specification Enabled=true,AttributeName=ttl >/dev/null 2>&1 || true
for T_ in "$CALLS" "$ITEMS"; do
  # Move tables created before the CMK existed onto it (in place, no downtime), and block accidental deletes.
  if [ "$(aws dynamodb describe-table --table-name "$T_" --query Table.SSEDescription.KMSMasterKeyArn --output text)" != "$KMS_ARN" ]; then
    log "Re-keying $T_ to $KMS_ALIAS"
    aws dynamodb update-table --table-name "$T_" --sse-specification Enabled=true,SSEType=KMS,KMSMasterKeyId="$KMS_ARN" >/dev/null
    aws dynamodb wait table-exists --table-name "$T_"
  fi
  aws dynamodb update-table --table-name "$T_" --deletion-protection-enabled >/dev/null 2>&1 || true
  aws dynamodb tag-resource --resource-arn "arn:aws:dynamodb:$REGION:$ACCOUNT:table/$T_" --tags Key=app,Value=svaraa-dental Key=phi,Value=true
done

# ---------- Office settings (DynamoDB; one-time copy from Supabase) ----------
if [ -n "${SUPABASE_URL:-}" ] && [ -n "${SUPABASE_SERVICE_KEY:-}" ]; then
  log "Copying dental offices from Supabase (skips offices already in DynamoDB)"
  PREFIX="$PREFIX" node scripts/dental-office.js migrate
fi
OFFICES=$(PREFIX="$PREFIX" node scripts/dental-office.js list)
echo "$OFFICES"
[ -n "$OFFICES" ] || { echo "No dental offices in DynamoDB. Set SUPABASE_URL/KEY to migrate, or: node scripts/dental-office.js add ..."; exit 1; }

# ---------- S3 ----------
if ! aws s3api head-bucket --bucket "$BUCKET" 2>/dev/null; then
  log "Creating bucket $BUCKET"
  if [ "$REGION" = "us-east-1" ]; then aws s3api create-bucket --bucket "$BUCKET" >/dev/null
  else aws s3api create-bucket --bucket "$BUCKET" --create-bucket-configuration LocationConstraint="$REGION" >/dev/null; fi
fi
aws s3api put-public-access-block --bucket "$BUCKET" --public-access-block-configuration BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
aws s3api put-bucket-encryption --bucket "$BUCKET" --server-side-encryption-configuration "{\"Rules\":[{\"ApplyServerSideEncryptionByDefault\":{\"SSEAlgorithm\":\"aws:kms\",\"KMSMasterKeyID\":\"$KMS_ARN\"},\"BucketKeyEnabled\":true}]}"
aws s3api put-bucket-ownership-controls --bucket "$BUCKET" --ownership-controls 'Rules=[{ObjectOwnership=BucketOwnerEnforced}]'
aws s3api put-bucket-versioning --bucket "$BUCKET" --versioning-configuration Status=Enabled
aws s3api put-bucket-lifecycle-configuration --bucket "$BUCKET" --lifecycle-configuration "file://deploy/bucket-lifecycle.json" # also deletes recordings tagged expire=yes (docs/RETENTION.md)
aws s3api put-bucket-tagging --bucket "$BUCKET" --tagging 'TagSet=[{Key=app,Value=svaraa-dental},{Key=phi,Value=true}]'
aws s3api put-bucket-policy --bucket "$BUCKET" --policy "{\"Version\":\"2012-10-17\",\"Statement\":[
 {\"Sid\":\"TLSOnly\",\"Effect\":\"Deny\",\"Principal\":\"*\",\"Action\":\"s3:*\",\"Resource\":[\"arn:aws:s3:::$BUCKET\",\"arn:aws:s3:::$BUCKET/*\"],\"Condition\":{\"Bool\":{\"aws:SecureTransport\":\"false\"}}},
 {\"Sid\":\"TLS12Plus\",\"Effect\":\"Deny\",\"Principal\":\"*\",\"Action\":\"s3:*\",\"Resource\":[\"arn:aws:s3:::$BUCKET\",\"arn:aws:s3:::$BUCKET/*\"],\"Condition\":{\"NumericLessThan\":{\"s3:TlsVersion\":\"1.2\"}}},
 {\"Sid\":\"OnlyPhiKey\",\"Effect\":\"Deny\",\"Principal\":\"*\",\"Action\":\"s3:PutObject\",\"Resource\":\"arn:aws:s3:::$BUCKET/*\",\"Condition\":{\"StringNotEqualsIfExists\":{\"s3:x-amz-server-side-encryption-aws-kms-key-id\":\"$KMS_ARN\"}}}]}"
# Recordings saved before the CMK existed: copy each onto itself under the CMK (once; skipped when already on it).
aws s3api list-objects-v2 --bucket "$BUCKET" --prefix recordings/ --query 'Contents[].Key' --output text 2>/dev/null | tr '\t' '\n' | while read -r K; do
  [ -z "$K" ] || [ "$K" = "None" ] && continue
  [ "$(aws s3api head-object --bucket "$BUCKET" --key "$K" --query SSEKMSKeyId --output text 2>/dev/null)" = "$KMS_ARN" ] && continue
  aws s3api copy-object --bucket "$BUCKET" --key "$K" --copy-source "$BUCKET/$K" --server-side-encryption aws:kms --ssekms-key-id "$KMS_ARN" --metadata-directive COPY >/dev/null && echo "re-encrypted $K"
done

# ---------- IAM (least privilege) ----------
if ! aws iam get-role --role-name "$ROLE" >/dev/null 2>&1; then
  log "Creating role $ROLE"
  aws iam create-role --role-name "$ROLE" --assume-role-policy-document \
    '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"lambda.amazonaws.com"},"Action":"sts:AssumeRole","Condition":{"StringEquals":{"aws:SourceAccount":"'"$ACCOUNT"'"}}}]}' >/dev/null
  sleep 10 # IAM propagation
fi
# The AWS-managed basic role may write to ANY log group; replace it with this function's group only.
aws iam detach-role-policy --role-name "$ROLE" --policy-arn arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole 2>/dev/null || true
T="arn:aws:dynamodb:$REGION:$ACCOUNT:table"
LG="arn:aws:logs:$REGION:$ACCOUNT:log-group:/aws/lambda/$FN"
aws iam put-role-policy --role-name "$ROLE" --policy-name "$PREFIX-data" --policy-document "{
  \"Version\":\"2012-10-17\",\"Statement\":[
   {\"Sid\":\"PhiTables\",\"Effect\":\"Allow\",\"Action\":[\"dynamodb:GetItem\",\"dynamodb:PutItem\",\"dynamodb:UpdateItem\",\"dynamodb:Query\",\"dynamodb:Scan\"],
    \"Resource\":[\"$T/$CALLS\",\"$T/$CALLS/index/*\",\"$T/$ITEMS\",\"$T/$ITEMS/index/*\"]},
   {\"Sid\":\"AuditLogAppendOnly\",\"Effect\":\"Deny\",\"Action\":[\"dynamodb:UpdateItem\",\"dynamodb:DeleteItem\",\"dynamodb:BatchWriteItem\"],
    \"Resource\":\"$T/$ITEMS\",\"Condition\":{\"ForAnyValue:StringLike\":{\"dynamodb:LeadingKeys\":[\"ACCESS#*\"]}}},
   {\"Sid\":\"Recordings\",\"Effect\":\"Allow\",\"Action\":[\"s3:PutObject\",\"s3:GetObject\",\"s3:PutObjectTagging\"],\"Resource\":\"arn:aws:s3:::$BUCKET/recordings/*\"},
   {\"Sid\":\"PhiKey\",\"Effect\":\"Allow\",\"Action\":[\"kms:Decrypt\",\"kms:Encrypt\",\"kms:GenerateDataKey\",\"kms:DescribeKey\"],\"Resource\":\"$KMS_ARN\"},
   {\"Sid\":\"PhiKeyGrantsForDynamo\",\"Effect\":\"Allow\",\"Action\":\"kms:CreateGrant\",\"Resource\":\"$KMS_ARN\",\"Condition\":{\"Bool\":{\"kms:GrantIsForAWSResource\":\"true\"}}},
   {\"Sid\":\"Alerts\",\"Effect\":\"Allow\",\"Action\":[\"ses:SendEmail\"],\"Resource\":\"arn:aws:ses:$REGION:$ACCOUNT:identity/*\"},
   {\"Sid\":\"OwnLogs\",\"Effect\":\"Allow\",\"Action\":[\"logs:CreateLogStream\",\"logs:PutLogEvents\"],\"Resource\":\"$LG:*\"}]}"
# Settings > Users: invite staff into the existing pool (invite-only; MFA stays required pool-wide). Separate policy so it can
# be added to a live role on its own. The pool id is only known after the Cognito step below, so this runs there.

# ---------- Lambda ----------
# The dashboard at /app is a built React bundle (web/ -> src/dashboard/web-dist). Build it fresh so the zip
# always carries the page that matches this code; without it /app falls back to the classic page.
log "Building the dashboard bundle"
npm run --silent build:web
ZIP=$(mktemp -d)/fn.zip
zip -qr "$ZIP" src package.json -x '*.test.js'
ROLE_ARN="arn:aws:iam::$ACCOUNT:role/$ROLE"
if ! aws lambda get-function --function-name "$FN" >/dev/null 2>&1; then
  log "Creating function $FN"
  for i in 1 2 3 4 5; do
    aws lambda create-function --function-name "$FN" --runtime nodejs22.x --handler src/lambda.handler \
      --role "$ROLE_ARN" --zip-file "fileb://$ZIP" --timeout 20 --memory-size 512 \
      --environment "Variables={PHI_BACKEND=dynamodb}" --tags app=svaraa-dental >/dev/null && break
    echo "retrying (role propagation)..."; sleep 8
  done
  aws lambda wait function-active-v2 --function-name "$FN"
else
  log "Updating code for $FN"
  aws lambda update-function-code --function-name "$FN" --zip-file "fileb://$ZIP" >/dev/null
  aws lambda wait function-updated-v2 --function-name "$FN"
fi
aws logs create-log-group --log-group-name "/aws/lambda/$FN" 2>/dev/null || true
# App logs carry no PHI (src/lib/log.js allowlist) but are still encrypted with the PHI key and kept 1 year.
aws logs associate-kms-key --log-group-name "/aws/lambda/$FN" --kms-key-id "$KMS_ARN"
aws logs put-retention-policy --log-group-name "/aws/lambda/$FN" --retention-in-days "${LOG_RETENTION_DAYS:-365}"

if ! aws lambda get-function-url-config --function-name "$FN" >/dev/null 2>&1; then
  log "Creating function URL"
  aws lambda create-function-url-config --function-name "$FN" --auth-type NONE >/dev/null
  aws lambda add-permission --function-name "$FN" --statement-id public-url --action lambda:InvokeFunctionUrl \
    --principal '*' --function-url-auth-type NONE >/dev/null
  aws lambda add-permission --function-name "$FN" --statement-id public-url-invoke --action lambda:InvokeFunction \
    --principal '*' --invoked-via-function-url >/dev/null 2>&1 || echo "(note: CLI lacks --invoked-via-function-url; if the URL returns 403, update the AWS CLI and re-run)"
fi
URL=$(aws lambda get-function-url-config --function-name "$FN" --query FunctionUrl --output text); URL="${URL%/}"
log "API: $URL"

# ---------- Cognito ----------
POOL_ID=$(aws cognito-idp list-user-pools --max-results 60 --query "UserPools[?Name=='$POOL_NAME'].Id | [0]" --output text)
if [ "$POOL_ID" = "None" ] || [ -z "$POOL_ID" ]; then
  log "Creating Cognito user pool"
  POOL_ID=$(aws cognito-idp create-user-pool --pool-name "$POOL_NAME" --user-pool-tier ESSENTIALS \
    --username-attributes email --auto-verified-attributes email \
    --admin-create-user-config AllowAdminCreateUserOnly=true \
    --policies 'PasswordPolicy={MinimumLength=12,RequireUppercase=true,RequireLowercase=true,RequireNumbers=true,RequireSymbols=false,TemporaryPasswordValidityDays=7}' \
    --account-recovery-setting 'RecoveryMechanisms=[{Priority=1,Name=verified_email}]' \
    --query UserPool.Id --output text)
fi
aws cognito-idp set-user-pool-mfa-config --user-pool-id "$POOL_ID" --software-token-mfa-configuration Enabled=true --mfa-configuration ON >/dev/null
# Note: update-user-pool resets any setting it is not given, so only deletion protection is changed here via a read-modify-write.
node scripts/cognito-protect.js "$POOL_ID" || echo "(could not turn on Cognito deletion protection; run deploy/hipaa-harden.sh)"
CLIENT_ID=$(aws cognito-idp list-user-pool-clients --user-pool-id "$POOL_ID" --query "UserPoolClients[?ClientName=='dashboard'].ClientId | [0]" --output text)
CLIENT_ARGS=(--allowed-o-auth-flows code --allowed-o-auth-scopes openid email --allowed-o-auth-flows-user-pool-client
  --callback-urls "$URL/app" --logout-urls "$URL/app" --supported-identity-providers COGNITO
  --explicit-auth-flows ALLOW_REFRESH_TOKEN_AUTH ALLOW_USER_SRP_AUTH
  --access-token-validity 60 --id-token-validity 60 --refresh-token-validity 12
  --token-validity-units AccessToken=minutes,IdToken=minutes,RefreshToken=hours --prevent-user-existence-errors ENABLED
  --enable-token-revocation --auth-session-validity 3)
if [ "$CLIENT_ID" = "None" ] || [ -z "$CLIENT_ID" ]; then
  CLIENT_ID=$(aws cognito-idp create-user-pool-client --user-pool-id "$POOL_ID" --client-name dashboard --no-generate-secret "${CLIENT_ARGS[@]}" --query UserPoolClient.ClientId --output text)
else
  aws cognito-idp update-user-pool-client --user-pool-id "$POOL_ID" --client-id "$CLIENT_ID" --client-name dashboard "${CLIENT_ARGS[@]}" >/dev/null
fi
DOMAIN_PREFIX="$PREFIX-${ACCOUNT: -6}"
if [ "$(aws cognito-idp describe-user-pool-domain --domain "$DOMAIN_PREFIX" --query DomainDescription.UserPoolId --output text 2>/dev/null)" != "$POOL_ID" ]; then
  log "Creating sign-in domain $DOMAIN_PREFIX"
  aws cognito-idp create-user-pool-domain --domain "$DOMAIN_PREFIX" --user-pool-id "$POOL_ID" --managed-login-version 2 >/dev/null
  aws cognito-idp create-managed-login-branding --user-pool-id "$POOL_ID" --client-id "$CLIENT_ID" --use-cognito-provided-values >/dev/null 2>&1 || true
fi
COGNITO_DOMAIN="https://$DOMAIN_PREFIX.auth.$REGION.amazoncognito.com"

aws iam put-role-policy --role-name "$ROLE" --policy-name "$PREFIX-invites" --policy-document "{
  \"Version\":\"2012-10-17\",\"Statement\":[{\"Sid\":\"InviteStaff\",\"Effect\":\"Allow\",\"Action\":[\"cognito-idp:AdminGetUser\",\"cognito-idp:AdminCreateUser\"],
   \"Resource\":\"arn:aws:cognito-idp:$REGION:$ACCOUNT:userpool/$POOL_ID\"}]}"

# Staff user (invite email with a temporary password comes from Cognito) + office access.
if ! aws cognito-idp admin-get-user --user-pool-id "$POOL_ID" --username "$STAFF_EMAIL" >/dev/null 2>&1; then
  log "Inviting $STAFF_EMAIL"
  aws cognito-idp admin-create-user --user-pool-id "$POOL_ID" --username "$STAFF_EMAIL" \
    --user-attributes Name=email,Value="$STAFF_EMAIL" Name=email_verified,Value=true --desired-delivery-mediums EMAIL >/dev/null
fi
# Svaraa admins see PHI-free usage & cost across all offices (/api/admin/usage).
aws cognito-idp create-group --user-pool-id "$POOL_ID" --group-name svaraa-admins \
  --description "Svaraa staff: cross-office usage and cost analytics (no PHI)" >/dev/null 2>&1 || true
for ADMIN in ${SVARAA_ADMIN_EMAILS:-$STAFF_EMAIL}; do
  aws cognito-idp admin-add-user-to-group --user-pool-id "$POOL_ID" --username "$ADMIN" --group-name svaraa-admins >/dev/null 2>&1 \
    || echo "(could not add $ADMIN to svaraa-admins; invite them first)"
done
ADMIN_SUBS=$(aws cognito-idp list-users-in-group --user-pool-id "$POOL_ID" --group-name svaraa-admins \
  --query "Users[].Attributes[?Name=='sub'].Value | []" --output text | tr '\t' ',')
SUB=$(aws cognito-idp admin-get-user --user-pool-id "$POOL_ID" --username "$STAFF_EMAIL" --query "UserAttributes[?Name=='sub'].Value | [0]" --output text)
NOW=$(date -u +%Y-%m-%dT%H:%M:%SZ)
aws dynamodb put-item --table-name "$ITEMS" --item "{
  \"pk\":{\"S\":\"STAFF#$SUB\"},\"sk\":{\"S\":\"OFFICE#$OFFICE_ID\"},\"id\":{\"S\":\"$SUB\"},\"cognito_sub\":{\"S\":\"$SUB\"},
  \"email\":{\"S\":\"$STAFF_EMAIL\"},\"office_id\":{\"S\":\"$OFFICE_ID\"},\"role\":{\"S\":\"owner\"},\"active\":{\"BOOL\":true},\"created_at\":{\"S\":\"$NOW\"}}"

# ---------- Lambda environment ----------
# Outreach (reactivation dialer) switches. Defaults dial nobody:
#   ENABLE_OUTREACH=1          turn on the 5-minute dialer schedule + OUTREACH_ENABLED in the Lambda
#   OUTREACH_TEST_NUMBERS      comma-separated E.164 numbers; until OUTREACH_LIVE=1 only these are called
#   OUTREACH_LIVE=1            call real patients (only after the AWS + Retell + carrier BAAs are signed)
#   OUTREACH_FROM_NUMBER       default caller ID (offices can set their own in Office settings)
#   OUTREACH_MAX_PER_TICK, OUTREACH_RETRY_HOURS   pacing (defaults 2 calls / 5 min / office, retry after 48 h)
# A payer can take up to 60 s to answer, so the nightly insurance run gets 600 s (webhooks still answer in well under a second).
if [ "${ENABLE_VERIFY:-0}" = "1" ]; then LAMBDA_TIMEOUT=600; else LAMBDA_TIMEOUT=60; fi
set_lambda_env() {
  ENVJSON=$(mktemp)
  # Settings this script does not know (Twilio, SMS_*, STAFF_*, OPS_ALERT_EMAIL, ...) are carried over, not erased.
  CURRENT_ENV=$(aws lambda get-function-configuration --function-name "$FN" --query 'Environment' --output json); export CURRENT_ENV
  export PREFIX BUCKET REGION POOL_ID CLIENT_ID COGNITO_DOMAIN URL ADMIN_SUBS KMS_ARN
  node -e '
const e = process.env;
let st = {}; try { st = JSON.parse(require("fs").readFileSync(".retell-state.json", "utf8")); } catch {}
const v = {
  NODE_ENV: "production", PHI_BACKEND: "dynamodb", DDB_PREFIX: e.PREFIX, RECORDINGS_BUCKET: e.BUCKET, PHI_KMS_KEY_ARN: e.KMS_ARN,
  RETELL_API_KEY: e.RETELL_API_KEY,
  // Supabase key only when explicitly falling back to it; by default the Lambda holds no Supabase credential.
  ...(e.OFFICE_BACKEND === "supabase" ? { OFFICE_BACKEND: "supabase", SUPABASE_URL: e.SUPABASE_URL, SUPABASE_SERVICE_KEY: e.SUPABASE_SERVICE_KEY } : {}),
  COGNITO_REGION: e.REGION, COGNITO_USER_POOL_ID: e.POOL_ID, COGNITO_CLIENT_ID: e.CLIENT_ID, COGNITO_DOMAIN: e.COGNITO_DOMAIN, SVARAA_ADMIN_SUBS: e.ADMIN_SUBS || "",
  DASHBOARD_URL: e.URL, ALERT_FROM: e.ALERT_FROM || "", RESEND_API_KEY: e.RESEND_API_KEY || "", EMAIL_FROM: e.EMAIL_FROM || "",
  STEDI_API_KEY: e.STEDI_API_KEY || "", STEDI_KEY_MODE: e.STEDI_API_KEY ? (e.STEDI_KEY_MODE || "") : "",
  NEXHEALTH_API_KEY: e.NEXHEALTH_API_KEY || "",
  // sandbox = the key is the Developer Portal sandbox key; offices flagged nexhealth.sandbox then count a 201 as booked.
  NEXHEALTH_KEY_MODE: e.NEXHEALTH_KEY_MODE === "sandbox" ? "sandbox" : "",
  NEXHEALTH_WEBHOOK_SECRET: e.NEXHEALTH_WEBHOOK_SECRET || "", NEXHEALTH_WEBHOOK_TOKEN: e.NEXHEALTH_WEBHOOK_TOKEN || require("crypto").randomBytes(24).toString("hex"),
  RETELL_OUTBOUND_AGENT_ID: e.RETELL_OUTBOUND_AGENT_ID || st.outbound_agent_id || "",
  OUTREACH_ENABLED: e.ENABLE_OUTREACH === "1" ? "1" : "", OUTREACH_LIVE: e.OUTREACH_LIVE === "1" ? "1" : "",
  OUTREACH_TEST_NUMBERS: e.OUTREACH_TEST_NUMBERS || "", OUTREACH_FROM_NUMBER: e.OUTREACH_FROM_NUMBER || "",
  OUTREACH_MAX_PER_TICK: e.OUTREACH_MAX_PER_TICK || "", OUTREACH_RETRY_HOURS: e.OUTREACH_RETRY_HOURS || "" };
// AWS answers with an Error instead of the settings when this login may not decrypt them. Stop then: carrying over nothing would erase them.
const curEnv = JSON.parse(e.CURRENT_ENV) || {};
if (curEnv.Error) { console.error("Cannot read the current Lambda settings:", curEnv.Error.ErrorCode); process.exit(1); }
const cur = curEnv.Variables || {};
const DROP = ["OFFICE_BACKEND", "SUPABASE_URL", "SUPABASE_SERVICE_KEY"]; // only kept while the deploy file asks for them
for (const k of Object.keys(cur)) if (!(k in v) && !DROP.includes(k)) v[k] = cur[k];
for (const k of Object.keys(v)) if (!v[k]) delete v[k];
require("fs").writeFileSync(process.argv[1], JSON.stringify({ Variables: v }));' "$ENVJSON"
  # Secrets in the environment (Retell, Supabase, Resend keys) are encrypted with the PHI key, not the default Lambda key.
  # 60 s timeout: campaign imports write up to 5,000 patients in one request.
  # 600 s when the nightly insurance check is on (a payer can take up to 60 s to answer).
  aws lambda update-function-configuration --function-name "$FN" --environment "file://$ENVJSON" --kms-key-arn "$KMS_ARN" --timeout "$LAMBDA_TIMEOUT" >/dev/null
  aws lambda wait function-updated-v2 --function-name "$FN"
  rm -f "$ENVJSON"; unset CURRENT_ENV
}
set_lambda_env

# ---------- Daily follow-up digest (OPT-IN, default OFF) ----------
# Set ENABLE_DIGEST=1 to schedule the digest email. EventBridge invokes the same Lambda
# ($FN) every day at 13:00 UTC (8am US Eastern during EST; 9am during EDT), and src/lambda.js
# routes the scheduled event to sendDigests() instead of HTTP. One email per office per local
# day (idempotent), sent to the office's alert email, only when calls are open.
# Needs the alerter configured (ALERT_FROM for SES, or RESEND_API_KEY + EMAIL_FROM) and DASHBOARD_URL.
# Re-running is safe: put-rule/put-targets upsert, add-permission is skipped when it exists.
if [ "${ENABLE_DIGEST:-0}" = "1" ]; then
  log "Enabling daily digest schedule (svaraa-dental-digest)"
  RULE="svaraa-dental-digest"
  FN_ARN=$(aws lambda get-function --function-name "$FN" --query Configuration.FunctionArn --output text)
  RULE_ARN=$(aws events put-rule --name "$RULE" --schedule-expression 'cron(0 13 * * ? *)' --state ENABLED \
    --description "Svaraa Dental daily follow-up digest" --query RuleArn --output text)
  if ! aws lambda get-policy --function-name "$FN" --query Policy --output text 2>/dev/null | grep -q "digest-schedule"; then
    aws lambda add-permission --function-name "$FN" --statement-id digest-schedule --action lambda:InvokeFunction \
      --principal events.amazonaws.com --source-arn "$RULE_ARN" >/dev/null
  fi
  aws events put-targets --rule "$RULE" --targets "Id=digest-lambda,Arn=$FN_ARN" >/dev/null
fi

# ---------- Nightly insurance verification (OPT-IN, default OFF) ----------
# Set ENABLE_VERIFY=1 (and STEDI_API_KEY, NEXHEALTH_API_KEY) to check the next days' visits every night.
# 10:00 UTC = 2-3am Pacific, before offices open anywhere in the US. The rule sends {"job":"verify"} as
# constant input, which src/lambda.js routes to runVerification(). Only offices with
# ai_config.dental.verification.enabled + npi are checked. Same upsert-safe pattern as the digest.
if [ "${ENABLE_VERIFY:-0}" = "1" ]; then
  log "Enabling nightly insurance verification (svaraa-dental-verify)"
  RULE="svaraa-dental-verify"
  FN_ARN=$(aws lambda get-function --function-name "$FN" --query Configuration.FunctionArn --output text)
  RULE_ARN=$(aws events put-rule --name "$RULE" --schedule-expression 'cron(0 10 * * ? *)' --state ENABLED \
    --description "Svaraa Dental nightly insurance verification" --query RuleArn --output text)
  if ! aws lambda get-policy --function-name "$FN" --query Policy --output text 2>/dev/null | grep -q "verify-schedule"; then
    aws lambda add-permission --function-name "$FN" --statement-id verify-schedule --action lambda:InvokeFunction \
      --principal events.amazonaws.com --source-arn "$RULE_ARN" >/dev/null
  fi
  aws events put-targets --rule "$RULE" --targets "[{\"Id\":\"verify-lambda\",\"Arn\":\"$FN_ARN\",\"Input\":\"{\\\"job\\\":\\\"verify\\\"}\"}]" >/dev/null
  # The 600 s timeout for this nightly run is set with the environment above (LAMBDA_TIMEOUT).
fi

# ---------- Outreach dialer schedule (OPT-IN, default OFF) ----------
# Every 5 minutes EventBridge invokes $FN with {"job":"outreach"}; src/outbound/runner.js places at most
# OUTREACH_MAX_PER_TICK calls per office, each through the consent / calling-hours gate.
O_RULE="svaraa-dental-outreach"
if [ "${ENABLE_OUTREACH:-0}" = "1" ]; then
  log "Enabling outreach dialer schedule ($O_RULE)"
  FN_ARN=$(aws lambda get-function --function-name "$FN" --query Configuration.FunctionArn --output text)
  O_RULE_ARN=$(aws events put-rule --name "$O_RULE" --schedule-expression 'rate(5 minutes)' --state ENABLED \
    --description "Svaraa Dental reactivation dialer" --query RuleArn --output text)
  if ! aws lambda get-policy --function-name "$FN" --query Policy --output text 2>/dev/null | grep -q "outreach-schedule"; then
    aws lambda add-permission --function-name "$FN" --statement-id outreach-schedule --action lambda:InvokeFunction \
      --principal events.amazonaws.com --source-arn "$O_RULE_ARN" >/dev/null
  fi
  O_TARGETS=$(mktemp)
  FN_ARN="$FN_ARN" node -e 'require("fs").writeFileSync(process.argv[1], JSON.stringify([{ Id: "outreach-lambda", Arn: process.env.FN_ARN, Input: JSON.stringify({ job: "outreach" }) }]))' "$O_TARGETS"
  aws events put-targets --rule "$O_RULE" --targets "file://$O_TARGETS" >/dev/null
  rm -f "$O_TARGETS"
elif aws events describe-rule --name "$O_RULE" >/dev/null 2>&1; then
  aws events disable-rule --name "$O_RULE" && echo "Outreach schedule disabled (ENABLE_OUTREACH is not 1)"
fi

log "Health check"
curl -fsS "$URL/healthz" && echo
curl -s -o /dev/null -w "unsigned webhook -> %{http_code} (expect 401)\n" -X POST "$URL/retell/events" -d '{}'
curl -s -o /dev/null -w "dashboard API without login -> %{http_code} (expect 401)\n" "$URL/api/calls"

# ---------- Retell ----------
# SKIP_RETELL=1 deploys code + config but leaves the Retell agent and numbers untouched.
if [ -n "$RETELL_API_KEY" ] && [ "${SKIP_RETELL:-0}" != "1" ]; then
  log "Configuring Retell"
  PUBLIC_BASE_URL="$URL" node scripts/retell-setup.js | tee deploy/.retell-output.txt
  # First run creates the outreach agent: put its id into the Lambda environment.
  OUT_AGENT=$(node -e 'try{console.log(require("./.retell-state.json").outbound_agent_id||"")}catch{console.log("")}')
  if [ -n "$OUT_AGENT" ] && ! aws lambda get-function-configuration --function-name "$FN" --query 'Environment.Variables.RETELL_OUTBOUND_AGENT_ID' --output text | grep -q "$OUT_AGENT"; then
    set_lambda_env
  fi
fi
PHONE=$(node -e 'try{console.log(require("./.retell-state.json").phone_number||"")}catch{console.log("")}')

cat > "$OUT" <<JSON
{ "api_url": "$URL", "dashboard": "$URL/app", "user_pool_id": "$POOL_ID", "client_id": "$CLIENT_ID",
  "cognito_domain": "$COGNITO_DOMAIN", "recordings_bucket": "$BUCKET", "staff_email": "$STAFF_EMAIL",
  "retell_phone_number": "$PHONE" }
JSON
log "Done"; cat "$OUT"
