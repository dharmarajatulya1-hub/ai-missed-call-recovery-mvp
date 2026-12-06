const test = require('node:test');
const assert = require('node:assert');

test('logger drops unknown fields and masks phones', () => {
  const lines = []; const orig = console.log; console.log = (l) => lines.push(l);
  const prev = process.env.DENTAL_SILENT; delete process.env.DENTAL_SILENT;
  try {
    require('../src/lib/log').info('x', { call_id: 'c1', from_phone: '+15555550123', transcript: 'my tooth hurts', dob: '1990-01-01' });
  } finally { console.log = orig; process.env.DENTAL_SILENT = prev; }
  const out = lines.join('');
  assert.match(out, /c1/);
  assert.match(out, /\*\*\*0123/);
  assert.doesNotMatch(out, /tooth|1990|5555550123/);
});
