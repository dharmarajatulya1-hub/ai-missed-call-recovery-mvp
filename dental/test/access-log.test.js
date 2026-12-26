const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

test('the stored access log is read past one page, and filtered while reading', async () => {
  const { createMemoryKv } = require('../src/store/kv'); const { createDynamoPhiStore, DYNAMO_SCHEMA } = require('../src/store/dynamo-phi-store');
  const phi = createDynamoPhiStore({ kv: createMemoryKv(DYNAMO_SCHEMA('svaraa-dental')) });
  await phi.logAccess({ actor: 'a', action: 'update_roles', target_type: 'office', target_id: 'A', office_id: 'A' });
  await new Promise((r) => setTimeout(r, 5));
  for (let i = 0; i < 2300; i++) await phi.logAccess({ actor: 'b', action: 'list_calls', target_type: 'office', target_id: 'B', office_id: 'B' });
  const rows = await phi.listAccess({ days: 2, limit: 300, keep: (r) => r.office_id === 'A' });
  assert.deepEqual(rows.map((r) => r.action), ['update_roles']);
  assert.equal((await phi.listAccess({ days: 2, limit: 1500 })).length, 1500);
});

test('the call log and the overview use the same office days, clock changes included', () => {
  const ts = fs.readFileSync(path.join(__dirname, '../web/src/lib/calls.ts'), 'utf8');
  const code = ts.slice(ts.indexOf('/** Midnight at the office'), ts.indexOf('export const inRange')).replace(/export /g, '')
    .replace('range: RangeKey, timeZone?: string', 'range, timeZone').replace('now: Date, back: number, timeZone?: string', 'now, back, timeZone')
    .replace('): [number, number] {', ') {').replace(/\(t: number\)/g, '(t)');
  const rangeWindow = new Function(`${code}; return rangeWindow;`)();
  const { windows } = require('../src/dashboard/overview');
  for (const tz of ['America/New_York', 'America/Los_Angeles']) for (const at of ['2026-12-26T04:30:00Z', '2026-03-10T12:00:00Z', '2026-11-03T12:00:00Z', '2026-11-01T18:00:00Z'])
    for (const r of ['7d', '30d']) assert.equal(rangeWindow(r, tz, new Date(at))[0], new Date(windows(r, new Date(at), tz).start).getTime(), `${tz} ${at} ${r}`);
});
