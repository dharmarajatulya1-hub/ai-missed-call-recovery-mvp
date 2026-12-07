/**
 * AWS Signature V4 query-string presigning for S3 GET, by hand (node:crypto only,
 * no @aws-sdk/s3-request-presigner). Only `host` is signed, so a browser <audio>
 * element can load the URL with no extra headers.
 */
const crypto = require('node:crypto');

const hmac = (key, data) => crypto.createHmac('sha256', key).update(data, 'utf8').digest();
const sha256hex = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');
// RFC 3986 encoding as SigV4 requires (encodeURIComponent leaves !'()* alone).
const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());

/**
 * presignS3Get({ bucket, key, region, accessKeyId, secretAccessKey, sessionToken?, expiresIn = 300, now = new Date(), host? })
 * Returns the full https URL. `host` overrides the virtual-hosted default (tests only).
 */
function presignS3Get({ bucket, key, region, accessKeyId, secretAccessKey, sessionToken, expiresIn = 300, now = new Date(), host }) {
  const h = host || `${bucket}.s3.${region}.amazonaws.com`;
  const amzDate = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, ''); // 20130524T000000Z
  const date = amzDate.slice(0, 8);
  const scope = `${date}/${region}/s3/aws4_request`;
  const path = '/' + String(key).split('/').map(enc).join('/');

  const q = {
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${accessKeyId}/${scope}`,
    'X-Amz-Date': amzDate,
    'X-Amz-Expires': String(expiresIn),
    'X-Amz-SignedHeaders': 'host'
  };
  if (sessionToken) q['X-Amz-Security-Token'] = sessionToken;
  const query = Object.keys(q).sort().map((k) => `${enc(k)}=${enc(q[k])}`).join('&');

  const canonical = ['GET', path, query, `host:${h}\n`, 'host', 'UNSIGNED-PAYLOAD'].join('\n');
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256hex(canonical)].join('\n');
  const kSigning = hmac(hmac(hmac(hmac('AWS4' + secretAccessKey, date), region), 's3'), 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(toSign, 'utf8').digest('hex');
  return `https://${h}${path}?${query}&X-Amz-Signature=${signature}`;
}

module.exports = { presignS3Get };
