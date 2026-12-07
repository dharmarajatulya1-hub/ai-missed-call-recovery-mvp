const test = require('node:test');
const assert = require('node:assert');
const { presignS3Get } = require('../src/lib/s3-presign');

test('presign matches the AWS documentation example signature', () => {
  const url = presignS3Get({
    bucket: 'examplebucket', key: 'test.txt', region: 'us-east-1', host: 'examplebucket.s3.amazonaws.com',
    accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
    expiresIn: 86400, now: new Date('2013-05-24T00:00:00Z')
  });
  assert.match(url, /X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404$/);
});

test('presign shape: scope, signed headers, session token, 64-hex signature', () => {
  const u = new URL(presignS3Get({
    bucket: 'b', key: 'recordings/o 1/c.wav', region: 'us-west-2', accessKeyId: 'AK', secretAccessKey: 'SK', sessionToken: 'tok/+=',
    now: new Date('2027-01-12T15:00:00Z')
  }));
  assert.equal(u.host, 'b.s3.us-west-2.amazonaws.com');
  assert.equal(u.pathname, '/recordings/o%201/c.wav');
  const p = u.searchParams;
  assert.equal(p.get('X-Amz-Algorithm'), 'AWS4-HMAC-SHA256');
  assert.equal(p.get('X-Amz-Credential'), 'AK/20270112/us-west-2/s3/aws4_request');
  assert.equal(p.get('X-Amz-Date'), '20270112T150000Z');
  assert.equal(p.get('X-Amz-Expires'), '300');
  assert.equal(p.get('X-Amz-SignedHeaders'), 'host');
  assert.equal(p.get('X-Amz-Security-Token'), 'tok/+=');
  assert.match(p.get('X-Amz-Signature'), /^[0-9a-f]{64}$/);
});
