/**
 * Files attached to lab cases. They live in the call-recordings bucket, so they get exactly what recordings get:
 * our own KMS key (the bucket refuses any other), TLS only, no public access, old versions kept 35 days, and access
 * only through links that stop working after 5 minutes.
 *
 * The key starts with recordings/ because that is the only prefix the Lambda role may read or write.
 */
const { presignS3Get } = require('../lib/s3-presign');

const URL_SECONDS = 300;
const labKey = ({ officeId, caseId, fileId }) => `recordings/${officeId}/lab/${caseId}/${fileId}`;

function createLabFiles(env, { send } = {}) {
  if (!env.RECORDINGS_BUCKET) return null;
  const region = env.AWS_REGION || 'us-east-1';
  let client;
  const run = send || (async (name, input) => {
    const s3 = require('@aws-sdk/client-s3');
    client = client || new s3.S3Client({ region });
    return client.send(new s3[name](input));
  });
  return {
    async save({ officeId, caseId, fileId, body, type }) {
      const key = labKey({ officeId, caseId, fileId });
      await run('PutObjectCommand', { Bucket: env.RECORDINGS_BUCKET, Key: key, Body: body, ContentType: type, ContentDisposition: 'inline', CacheControl: 'no-store',
        ServerSideEncryption: 'aws:kms', ...(env.PHI_KMS_KEY_ARN ? { SSEKMSKeyId: env.PHI_KMS_KEY_ARN } : {}) });
      return key;
    },
    /** Short link to one file, or null when this server has no AWS credentials. */
    url(key, now = new Date()) {
      if (!env.AWS_ACCESS_KEY_ID || !env.AWS_SECRET_ACCESS_KEY) return null;
      return presignS3Get({ bucket: env.RECORDINGS_BUCKET, key, region, accessKeyId: env.AWS_ACCESS_KEY_ID, secretAccessKey: env.AWS_SECRET_ACCESS_KEY,
        sessionToken: env.AWS_SESSION_TOKEN, expiresIn: URL_SECONDS, now });
    },
    /** Marks the file for deletion; the bucket rule from deploy/safety-setup.sh removes it (docs/RETENTION.md). */
    async expire(key) {
      await run('PutObjectTaggingCommand', { Bucket: env.RECORDINGS_BUCKET, Key: key, Tagging: { TagSet: [{ Key: 'expire', Value: 'yes' }] } });
    }
  };
}

/** Local preview and tests: kept in memory. scripts/demo-dashboard.js serves /demo-files/. */
function createMemoryLabFiles() {
  const objects = new Map(); const expired = [];
  return {
    objects, expired,
    async save({ body, type, ...ids }) { const key = labKey(ids); objects.set(key, { body, type }); return key; },
    url: (key) => `/demo-files/${key}`,
    async expire(key) { expired.push(key); }
  };
}

module.exports = { createLabFiles, createMemoryLabFiles };
