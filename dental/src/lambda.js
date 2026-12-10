/**
 * AWS Lambda handler (Lambda Function URL or API Gateway HTTP API v2).
 * Pilot: PHI_BACKEND=dynamodb (DynamoDB + S3 + SES via the runtime's AWS SDK).
 * deploy/aws-deploy.sh creates the function, tables, bucket, Cognito pool and URL.
 */
const { createApp } = require('./app');
const { sendDigests } = require('./notify/digest');
const { sendWeeklySummaries } = require('./notify/weekly');
const { runVerification } = require('./eligibility/job');
const { runOutreach } = require('./outbound/runner');
const { runReminders } = require('./sms/texting');

let app;
exports.handler = async (event) => {
  app = app || createApp(process.env, globalThis.__svaraaOverrides || {});
  // EventBridge schedule with constant input {"job":"verify"} (deploy/aws-deploy.sh, ENABLE_VERIFY=1): nightly insurance checks.
  if (event && event.job === 'verify') {
    return runVerification({ deps: app.deps, now: event.time ? new Date(event.time) : new Date(), officeId: event.office_id, force: !!event.force });
  }
  // EventBridge every 5 min with constant input {"job":"outreach"} (ENABLE_OUTREACH=1): reactivation dialer.
  if (event && event.job === 'outreach') return runOutreach({ deps: app.deps, now: new Date() });
  // Day-before text reminders, {"job":"reminders"}. No schedule is created for it yet, and it sends nothing unless SMS_SENDING=1.
  if (event && event.job === 'reminders') return runReminders({ deps: app.deps, now: new Date() });
  // Weekly summary email, {"job":"weekly_summary"}. No schedule is created for it, and it sends nothing unless
  // ENABLE_WEEKLY_SUMMARY=1 AND the office turned on "Weekly summary email" in Settings.
  if (event && event.job === 'weekly_summary') return sendWeeklySummaries({ deps: app.deps, now: event.time ? new Date(event.time) : new Date() });
  // EventBridge schedule (deploy/aws-deploy.sh, ENABLE_DIGEST=1): daily follow-up digest, not HTTP.
  if (event && (event.source === 'aws.events' || event['detail-type'] === 'Scheduled Event')) {
    return sendDigests({ deps: app.deps, now: event.time ? new Date(event.time) : new Date() });
  }
  const rawBody = event.isBase64Encoded ? Buffer.from(event.body || '', 'base64').toString('utf8') : (event.body || '');
  const out = await app.route({
    method: event.requestContext?.http?.method || event.httpMethod,
    path: (event.rawPath || event.path || '/') + (event.rawQueryString ? `?${event.rawQueryString}` : ''),
    headers: event.headers || {},
    rawBody
  });
  return { statusCode: out.status, headers: out.headers, body: out.body || '' };
};
