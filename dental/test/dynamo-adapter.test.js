const test = require('node:test');
const assert = require('node:assert');
const { createDynamoKv } = require('../src/store/kv');

// Checks the DynamoDB command shapes without AWS: a fake client records each command.
function fakeSdk() {
  const sent = [];
  const mk = (name) => class { constructor(input) { this.name = name; this.input = input; } };
  const lib = { GetCommand: mk('Get'), PutCommand: mk('Put'), UpdateCommand: mk('Update'), QueryCommand: mk('Query') };
  const client = { async send(cmd) { sent.push(cmd); if (cmd.name === 'Update' && cmd.input.ConditionExpression && sent.length > 1) { const e = new Error('x'); e.name = 'ConditionalCheckFailedException'; throw e; } return { Attributes: { ok: 1 }, Items: [], Item: null }; } };
  return { sent, lib, client };
}

test('dynamo adapter builds update/query expressions correctly', async () => {
  const Module = require('node:module');
  const { sent, lib, client } = fakeSdk();
  const orig = Module._load;
  Module._load = function (req, ...rest) {
    if (req === '@aws-sdk/lib-dynamodb') return lib;
    if (req === '@aws-sdk/client-dynamodb') return { DynamoDBClient: class {} };
    return orig.call(this, req, ...rest);
  };
  try {
    const kv = createDynamoKv({ region: 'us-east-1', client });
    await kv.update('t', { retell_call_id: 'c1' }, { set: { a: 1, b: undefined }, setIfMissing: { a: 9, id: 'x' }, condition: { notExists: 'alert_sent_at' } });
    const u = sent[0].input;
    assert.equal(u.UpdateExpression, 'SET #a0 = :v0, #a1 = if_not_exists(#a1, :v1)');
    assert.deepEqual(u.ExpressionAttributeNames, { '#a0': 'a', '#a1': 'id', '#c0': 'alert_sent_at', '#k0': 'retell_call_id' });
    assert.equal(u.ConditionExpression, 'attribute_exists(#k0) AND attribute_not_exists(#c0)');
    assert.equal(await kv.update('t', { retell_call_id: 'c1' }, { set: { a: 2 }, condition: { notExists: 'z' } }), null, 'condition failure -> null');
    await kv.query('t', { index: 'by_office', pk: ['office_id', 'o1'], sk: ['started_at', '<', '2027'], desc: true, limit: 5, filter: ['follow_up_status', 'open'] });
    const q = sent[2].input;
    assert.equal(q.KeyConditionExpression, '#pk = :pk AND #sk < :sk');
    assert.equal(q.FilterExpression, '#f = :f');
    assert.equal(q.ScanIndexForward, false);
    await kv.query('t', { pk: ['pk', 'CALL#1'], sk: ['sk', 'begins_with', 'MSG#'] });
    assert.equal(sent[3].input.KeyConditionExpression, '#pk = :pk AND begins_with(#sk, :sk)');
    assert.equal('ConsistentRead' in sent[3].input, false);
    await kv.query('t', { pk: ['pk', 'CALL#1'], consistent: true });
    assert.equal(sent[4].input.ConsistentRead, true);
  } finally {
    Module._load = orig;
  }
});
