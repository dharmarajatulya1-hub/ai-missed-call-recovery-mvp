const test = require('node:test');
const assert = require('node:assert');
const { verifyRetellSignature, sign } = require('../src/retell/verify');

test('accepts a valid signature', () => {
  const body = '{"event":"call_started"}';
  assert.ok(verifyRetellSignature(body, 'k', sign(body, 'k', Date.now())));
});
test('rejects tampered body, wrong key, stale timestamp, garbage', () => {
  const now = Date.now();
  const sig = sign('{"a":1}', 'k', now);
  assert.equal(verifyRetellSignature('{"a":2}', 'k', sig), false);
  assert.equal(verifyRetellSignature('{"a":1}', 'other', sig), false);
  assert.equal(verifyRetellSignature('{"a":1}', 'k', sign('{"a":1}', 'k', now - 6 * 60 * 1000)), false);
  assert.equal(verifyRetellSignature('{"a":1}', 'k', 'nope'), false);
  assert.equal(verifyRetellSignature('{"a":1}', 'k', undefined), false);
});
