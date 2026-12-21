#!/usr/bin/env bash
# One-time AWS setup for recording cleanup and the safety jobs. Needs an admin login, not the svaraa-deploy profile.
# Safe to run again. Never touches the Lambda's code or settings, Retell or Twilio, and deletes nothing itself.
#
#   deploy/safety-setup.sh            show what it would do
#   deploy/safety-setup.sh --apply    do it
#
# 1. Bucket rule: recordings tagged expire=yes are deleted, old versions too (deploy/bucket-lifecycle.json)
# 2. Lets the Lambda put that tag on recordings
# 3. Runs the housekeeping job every 5 minutes, even when outreach is off
# 4. Emails OPS_ALERT_EMAIL when the Lambda itself crashes or is throttled (AWS asks you to confirm by email once)
# 5. Marks cleanup "ready", so owners can pick how long to keep recordings. Until one does, nothing is deleted.
#
# Optional: MONTHLY_BACKUP_DAYS=95 shortens how long NEW monthly backups are kept (today 365). Existing ones keep their date.
set -euo pipefail
cd "$(dirname "$0")/.."
APPLY=0; [ "${1:-}" = "--apply" ] && APPLY=1
REGION="${AWS_REGION:-us-east-1}"; export AWS_REGION="$REGION" AWS_DEFAULT_REGION="$REGION" AWS_PAGER=""
PREFIX="${PREFIX:-svaraa-dental}"; FN="${FN:-$PREFIX-api}"; ROLE="${ROLE:-$PREFIX-lambda}"
ACCOUNT=$(aws sts get-caller-identity --query Account --output text)
BUCKET="$PREFIX-recordings-$ACCOUNT"; ITEMS="$PREFIX-items"; RULE="$PREFIX-housekeeping"
FN_ARN=$(aws lambda get-function-configuration --function-name "$FN" --query FunctionArn --output text)
ROLE=$(aws lambda get-function-configuration --function-name "$FN" --query Role --output text | sed 's#.*/##')
run() { if [ "$APPLY" = 1 ]; then "$@" >/dev/null; echo "  done"; else echo "  would run: ${*:1:4} ..."; fi; }

echo "Account $ACCOUNT, function $FN, role $ROLE, bucket $BUCKET"
[ "$APPLY" = 1 ] || echo "Preview only. Add --apply to make these changes."

echo "1. Bucket rule for tagged recordings"
run aws s3api put-bucket-lifecycle-configuration --bucket "$BUCKET" --lifecycle-configuration file://deploy/bucket-lifecycle.json

echo "2. Permission to tag recordings"
run aws iam put-role-policy --role-name "$ROLE" --policy-name "$PREFIX-cleanup" --policy-document \
  "{\"Version\":\"2012-10-17\",\"Statement\":[{\"Sid\":\"TagForDeletion\",\"Effect\":\"Allow\",\"Action\":\"s3:PutObjectTagging\",\"Resource\":\"arn:aws:s3:::$BUCKET/recordings/*\"}]}"

echo "3. Housekeeping every 5 minutes"
run aws events put-rule --name "$RULE" --schedule-expression 'rate(5 minutes)' --state ENABLED --description "Svaraa Dental: stuck bookings, pause timers, cleanup, alerts"
if ! aws lambda get-policy --function-name "$FN" --query Policy --output text 2>/dev/null | grep -q housekeeping-schedule; then
  run aws lambda add-permission --function-name "$FN" --statement-id housekeeping-schedule --action lambda:InvokeFunction \
    --principal events.amazonaws.com --source-arn "arn:aws:events:$REGION:$ACCOUNT:rule/$RULE"
fi
run aws events put-targets --rule "$RULE" --targets "[{\"Id\":\"housekeeping-lambda\",\"Arn\":\"$FN_ARN\",\"Input\":\"{\\\"job\\\":\\\"housekeeping\\\"}\"}]"

echo "4. Crash alarms"
if [ -n "${OPS_ALERT_EMAIL:-}" ]; then
  TOPIC="arn:aws:sns:$REGION:$ACCOUNT:$PREFIX-ops"
  run aws sns create-topic --name "$PREFIX-ops"
  HAVE=$(aws sns list-subscriptions-by-topic --topic-arn "$TOPIC" --query 'Subscriptions[].Endpoint' --output text 2>/dev/null || true)
  for TO in ${OPS_ALERT_EMAIL//,/ }; do
    printf '%s\n' $HAVE | grep -qxF "$TO" || run aws sns subscribe --topic-arn "$TOPIC" --protocol email --notification-endpoint "$TO"
  done
  for M in Errors Throttles; do
    run aws cloudwatch put-metric-alarm --alarm-name "$FN-$M" --namespace AWS/Lambda --metric-name "$M" --dimensions "Name=FunctionName,Value=$FN" \
      --statistic Sum --period 300 --evaluation-periods 1 --threshold 1 --comparison-operator GreaterThanOrEqualToThreshold \
      --treat-missing-data notBreaching --alarm-actions "$TOPIC"
  done
else echo "  skipped: set OPS_ALERT_EMAIL to turn these on"; fi

if [ -n "${MONTHLY_BACKUP_DAYS:-}" ]; then
  echo "   Monthly backups kept $MONTHLY_BACKUP_DAYS days (new ones only)"
  case "$MONTHLY_BACKUP_DAYS" in *[!0-9]*) echo "MONTHLY_BACKUP_DAYS must be a number"; exit 1;; esac
  PLAN_ID=$(aws backup list-backup-plans --query "BackupPlansList[?BackupPlanName=='$PREFIX-plan'].BackupPlanId | [0]" --output text)
  PLAN=$(aws backup get-backup-plan --backup-plan-id "$PLAN_ID" --query BackupPlan --output json | DAYS="$MONTHLY_BACKUP_DAYS" node -e '
    const p = JSON.parse(require("fs").readFileSync(0, "utf8"));
    const m = p.Rules.find((r) => r.RuleName === "monthly"); if (!m) { console.error("no monthly rule"); process.exit(1); }
    m.Lifecycle = { ...m.Lifecycle, DeleteAfterDays: Number(process.env.DAYS) };
    for (const r of p.Rules) delete r.RuleId;
    console.log(JSON.stringify(p));')
  run aws backup update-backup-plan --backup-plan-id "$PLAN_ID" --backup-plan "$PLAN"
fi

echo "5. Mark cleanup ready"
run aws dynamodb update-item --table-name "$ITEMS" --key '{"pk":{"S":"OPSCONFIG"},"sk":{"S":"retention"}}' \
  --update-expression 'SET #r = :t, #a = :n' --expression-attribute-names '{"#r":"ready","#a":"at"}' \
  --expression-attribute-values "{\":t\":{\"BOOL\":true},\":n\":{\"S\":\"$(date -u +%Y-%m-%dT%H:%M:%SZ)\"}}"
