#!/usr/bin/env bash
# Svaraa Dental pilot on AWS. Idempotent: safe to re-run (it updates what exists).
#
# Creates (all HIPAA-eligible once the AWS BAA is accepted; ~$0/month at test volume):
#   DynamoDB  <prefix>-calls, <prefix>-items   on-demand, KMS-encrypted, point-in-time recovery
#   S3        <prefix>-recordings-<account>     private, SSE-KMS
#   IAM role  <prefix>-lambda                    least privilege for the above + SES + logs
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
: "${SUPABASE_URL:?}" "${SUPABASE_SERVICE_KEY:?}" "${STAFF_EMAIL:?}" "${OFFICE_ID:?}"
RETELL_API_KEY="${RETELL_API_KEY:-}"; [ -n "$RETELL_API_KEY" ] || echo "NOTE: RETELL_API_KEY empty; AWS deploys now, Retell is skipped. Add it and re-run."

log "Account $ACCOUNT, region $REGION"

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
    --sse-specification Enabled=true,SSEType=KMS --tags Key=app,Value=svaraa-dental Key=phi,Value=true >/dev/null
fi
if ! aws dynamodb describe-table --table-name "$ITEMS" >/dev/null 2>&1; then
  log "Creating table $ITEMS"
  aws dynamodb create-table --table-name "$ITEMS" --billing-mode PAY_PER_REQUEST \
    --attribute-definitions AttributeName=pk,AttributeType=S AttributeName=sk,AttributeType=S \
                            AttributeName=gsi1pk,AttributeType=S AttributeName=gsi1sk,AttributeType=S \
    --key-schema AttributeName=pk,KeyType=HASH AttributeName=sk,KeyType=RANGE \
    --global-secondary-indexes \
      'IndexName=gsi1,KeySchema=[{AttributeName=gsi1pk,KeyType=HASH},{AttributeName=gsi1sk,KeyType=RANGE}],Projection={ProjectionType=ALL}' \
    --sse-specification Enabled=true,SSEType=KMS --tags Key=app,Value=svaraa-dental Key=phi,Value=true >/dev/null
fi
aws dynamodb wait table-exists --table-name "$CALLS"
aws dynamodb wait table-exists --table-name "$ITEMS"
aws dynamodb update-continuous-backups --table-name "$CALLS" --point-in-time-recovery-specification PointInTimeRecoveryEnabled=true >/dev/null
aws dynamodb update-continuous-backups --table-name "$ITEMS" --point-in-time-recovery-specification PointInTimeRecoveryEnabled=true >/dev/null
aws dynamodb update-time-to-live --table-name "$ITEMS" --time-to-live-specification Enabled=true,AttributeName=ttl >/dev/null 2>&1 || true

# ---------- S3 ----------
if ! aws s3api head-bucket --bucket "$BUCKET" 2>/dev/null; then
  log "Creating bucket $BUCKET"
  if [ "$REGION" = "us-east-1" ]; then aws s3api create-bucket --bucket "$BUCKET" >/dev/null
  else aws s3api create-bucket --bucket "$BUCKET" --create-bucket-configuration LocationConstraint="$REGION" >/dev/null; fi
fi
aws s3api put-public-access-block --bucket "$BUCKET" --public-access-block-configuration BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
aws s3api put-bucket-encryption --bucket "$BUCKET" --server-side-encryption-configuration '{"Rules":[{"ApplyServerSideEncryptionByDefault":{"SSEAlgorithm":"aws:kms"},"BucketKeyEnabled":true}]}'
aws s3api put-bucket-policy --bucket "$BUCKET" --policy "{\"Version\":\"2012-10-17\",\"Statement\":[{\"Sid\":\"TLSOnly\",\"Effect\":\"Deny\",\"Principal\":\"*\",\"Action\":\"s3:*\",\"Resource\":[\"arn:aws:s3:::$BUCKET\",\"arn:aws:s3:::$BUCKET/*\"],\"Condition\":{\"Bool\":{\"aws:SecureTransport\":\"false\"}}}]}"

# ---------- IAM ----------
if ! aws iam get-role --role-name "$ROLE" >/dev/null 2>&1; then
  log "Creating role $ROLE"
  aws iam create-role --role-name "$ROLE" --assume-role-policy-document \
    '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"lambda.amazonaws.com"},"Action":"sts:AssumeRole"}]}' >/dev/null
  aws iam attach-role-policy --role-name "$ROLE" --policy-arn arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole
  sleep 10 # IAM propagation
fi
T="arn:aws:dynamodb:$REGION:$ACCOUNT:table"
aws iam put-role-policy --role-name "$ROLE" --policy-name "$PREFIX-data" --policy-document "{
  \"Version\":\"2012-10-17\",\"Statement\":[
   {\"Effect\":\"Allow\",\"Action\":[\"dynamodb:GetItem\",\"dynamodb:PutItem\",\"dynamodb:UpdateItem\",\"dynamodb:Query\",\"dynamodb:Scan\"],
    \"Resource\":[\"$T/$CALLS\",\"$T/$CALLS/index/*\",\"$T/$ITEMS\",\"$T/$ITEMS/index/*\"]},
   {\"Effect\":\"Allow\",\"Action\":[\"s3:PutObject\",\"s3:GetObject\"],\"Resource\":\"arn:aws:s3:::$BUCKET/recordings/*\"},
   {\"Effect\":\"Allow\",\"Action\":[\"ses:SendEmail\"],\"Resource\":\"*\"}]}"

# ---------- Lambda ----------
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
aws logs put-retention-policy --log-group-name "/aws/lambda/$FN" --retention-in-days 30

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
CLIENT_ID=$(aws cognito-idp list-user-pool-clients --user-pool-id "$POOL_ID" --query "UserPoolClients[?ClientName=='dashboard'].ClientId | [0]" --output text)
CLIENT_ARGS=(--allowed-o-auth-flows code --allowed-o-auth-scopes openid email --allowed-o-auth-flows-user-pool-client
  --callback-urls "$URL/app" --logout-urls "$URL/app" --supported-identity-providers COGNITO
  --explicit-auth-flows ALLOW_REFRESH_TOKEN_AUTH ALLOW_USER_SRP_AUTH
  --access-token-validity 60 --id-token-validity 60 --refresh-token-validity 12
  --token-validity-units AccessToken=minutes,IdToken=minutes,RefreshToken=hours --prevent-user-existence-errors ENABLED)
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
ENVJSON=$(mktemp)
export PREFIX BUCKET REGION POOL_ID CLIENT_ID COGNITO_DOMAIN URL ADMIN_SUBS
node -e '
const e = process.env; const v = {
  NODE_ENV: "production", PHI_BACKEND: "dynamodb", DDB_PREFIX: e.PREFIX, RECORDINGS_BUCKET: e.BUCKET,
  RETELL_API_KEY: e.RETELL_API_KEY, SUPABASE_URL: e.SUPABASE_URL, SUPABASE_SERVICE_KEY: e.SUPABASE_SERVICE_KEY,
  COGNITO_REGION: e.REGION, COGNITO_USER_POOL_ID: e.POOL_ID, COGNITO_CLIENT_ID: e.CLIENT_ID, COGNITO_DOMAIN: e.COGNITO_DOMAIN, SVARAA_ADMIN_SUBS: e.ADMIN_SUBS || "",
  DASHBOARD_URL: e.URL, ALERT_FROM: e.ALERT_FROM || "", RESEND_API_KEY: e.RESEND_API_KEY || "", EMAIL_FROM: e.EMAIL_FROM || "",
  NEXHEALTH_API_KEY: e.NEXHEALTH_API_KEY || "", NEXHEALTH_WEBHOOK_TOKEN: e.NEXHEALTH_WEBHOOK_TOKEN || require("crypto").randomBytes(24).toString("hex") };
for (const k of Object.keys(v)) if (!v[k]) delete v[k];
require("fs").writeFileSync(process.argv[1], JSON.stringify({ Variables: v }));' "$ENVJSON"
aws lambda update-function-configuration --function-name "$FN" --environment "file://$ENVJSON" >/dev/null
aws lambda wait function-updated-v2 --function-name "$FN"
rm -f "$ENVJSON"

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

log "Health check"
curl -fsS "$URL/healthz" && echo
curl -s -o /dev/null -w "unsigned webhook -> %{http_code} (expect 401)\n" -X POST "$URL/retell/events" -d '{}'
curl -s -o /dev/null -w "dashboard API without login -> %{http_code} (expect 401)\n" "$URL/api/calls"

# ---------- Retell ----------
if [ -n "$RETELL_API_KEY" ]; then
  log "Configuring Retell"
  PUBLIC_BASE_URL="$URL" node scripts/retell-setup.js | tee deploy/.retell-output.txt
fi
PHONE=$(node -e 'try{console.log(require("./.retell-state.json").phone_number||"")}catch{console.log("")}')

cat > "$OUT" <<JSON
{ "api_url": "$URL", "dashboard": "$URL/app", "user_pool_id": "$POOL_ID", "client_id": "$CLIENT_ID",
  "cognito_domain": "$COGNITO_DOMAIN", "recordings_bucket": "$BUCKET", "staff_email": "$STAFF_EMAIL",
  "retell_phone_number": "$PHONE" }
JSON
log "Done"; cat "$OUT"
