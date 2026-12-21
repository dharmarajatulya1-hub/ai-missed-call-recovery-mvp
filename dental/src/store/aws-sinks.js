/**
 * Production sinks on AWS (HIPAA-eligible services, SDK bundled in the Lambda runtime):
 *   recordings -> S3 (SSE-KMS)                         env RECORDINGS_BUCKET
 *   alerter    -> Amazon SES "New call, view in Svaraa" env ALERT_FROM (verified in SES), DASHBOARD_URL
 *                 (falls back to Resend when RESEND_API_KEY is set and ALERT_FROM is not)
 */
const { alertEmail, createResendAlerter } = require('../notify/email');
const log = require('../lib/log');

function createAwsSinks(env, { fetchImpl = globalThis.fetch } = {}) {
  const region = env.AWS_REGION || 'us-east-1';
  const out = {};

  if (env.RECORDINGS_BUCKET) {
    out.recordings = {
      async save({ officeId, callId, url }) {
        const key = `recordings/${officeId}/${callId}.wav`;
        try {
          const res = await fetchImpl(url);
          if (!res.ok) throw new Error(`recording fetch ${res.status}`);
          const body = Buffer.from(await res.arrayBuffer());
          const { S3Client, PutObjectCommand } = require('@aws-sdk/client-s3');
          await new S3Client({ region }).send(new PutObjectCommand({
            Bucket: env.RECORDINGS_BUCKET, Key: key, Body: body, ContentType: res.headers.get('content-type') || 'audio/wav',
            // Customer-managed PHI key when deployed (bucket policy rejects any other key).
            ServerSideEncryption: 'aws:kms', ...(env.PHI_KMS_KEY_ARN ? { SSEKMSKeyId: env.PHI_KMS_KEY_ARN } : {})
          }));
          return key;
        } catch (e) {
          log.warn('recording copy failed', { call_id: callId, error_code: e.code || e.name });
          return null;
        }
      },
      /** Mark a recording for deletion. The bucket's lifecycle rule (deploy/safety-setup.sh) removes it and its old versions. */
      async expire({ key }) {
        const { S3Client, PutObjectTaggingCommand } = require('@aws-sdk/client-s3');
        try {
          await new S3Client({ region }).send(new PutObjectTaggingCommand({ Bucket: env.RECORDINGS_BUCKET, Key: key, Tagging: { TagSet: [{ Key: 'expire', Value: 'yes' }] } }));
        } catch (e) { if (!['NoSuchKey', 'MethodNotAllowed'].includes(e.name)) throw e; } // already gone (MethodNotAllowed = only its delete marker is left)
      }
    };
  }

  if (env.ALERT_FROM && env.DASHBOARD_URL) {
    out.alerter = {
      async callAlert(office, evt) {
        const to = evt?.to || office.alert_email; // evt.to: a user picked in Settings > Notifications
        if (!to) return false;
        const { subject, text, html } = alertEmail(office, evt, env.DASHBOARD_URL);
        const { SESv2Client, SendEmailCommand } = require('@aws-sdk/client-sesv2');
        await new SESv2Client({ region }).send(new SendEmailCommand({
          FromEmailAddress: env.ALERT_FROM,
          Destination: { ToAddresses: [to] },
          Content: { Simple: { Subject: { Data: subject }, Body: { Text: { Data: text }, Html: { Data: html } } } }
        }));
        return true;
      },
      async sendDigest(office, { subject, text, html }) {
        if (!office.alert_email) return false;
        const { SESv2Client, SendEmailCommand } = require('@aws-sdk/client-sesv2');
        await new SESv2Client({ region }).send(new SendEmailCommand({
          FromEmailAddress: env.ALERT_FROM,
          Destination: { ToAddresses: [office.alert_email] },
          Content: { Simple: { Subject: { Data: subject }, Body: { Text: { Data: text }, Html: { Data: html } } } }
        }));
        return true;
      }
    };
  } else if (env.RESEND_API_KEY && env.EMAIL_FROM && env.DASHBOARD_URL) {
    out.alerter = createResendAlerter({ apiKey: env.RESEND_API_KEY, from: env.EMAIL_FROM, appUrl: env.DASHBOARD_URL, fetchImpl });
  }
  return out;
}

module.exports = { createAwsSinks };
