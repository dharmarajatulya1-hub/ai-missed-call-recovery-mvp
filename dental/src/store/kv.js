/**
 * Tiny key-value interface over DynamoDB so the PHI store logic is testable
 * without AWS. Two implementations:
 *   createDynamoKv({ region })  production; uses the AWS SDK v3 that ships inside
 *                               the AWS Lambda Node.js runtime (no npm dependency)
 *   createMemoryKv(schema)      tests and local runs
 *
 * Operations
 *   get(table, key)                                  -> item | null
 *   put(table, item)
 *   get(table, key, { consistent })                  -> same, but never an older copy
 *   update(table, key, { set, setIfMissing, condition }) -> item | null (null when the condition fails)
 *       condition: { notExists: attr } on an existing row | { before: [attr, v] } attr missing or < v | { equals: [attr, v] }
 *   query(table, { index, pk: [attr, val], sk: [attr, op, val], desc, limit, filter: [attr, val], startKey, consistent })
 *                                                    -> { items, lastKey }
 *       op is one of '=', '<', '>=', 'begins_with'. consistent: never an older copy (not possible with an index)
 *   scan(table, { attrs, since: [attr, isoValue], startKey }) -> { items, lastKey }
 *       full-table read limited to `attrs` (projection), rows with attr >= isoValue.
 *       Admin analytics only; fine at pilot volume, add a GSI before it isn't.
 */

// ---------- Production: DynamoDB ----------
function createDynamoKv({ region, client } = {}) {
  let doc = client;
  let cmds;
  function sdk() {
    if (!cmds) {
      // Bundled with the Lambda runtime (nodejs18.x and later).
      const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
      const lib = require('@aws-sdk/lib-dynamodb');
      doc = doc || lib.DynamoDBDocumentClient.from(new DynamoDBClient({ region }), {
        marshallOptions: { removeUndefinedValues: true, convertClassInstanceToMap: true }
      });
      cmds = lib;
    }
    return cmds;
  }
  return {
    async get(table, key, { consistent } = {}) {
      const { GetCommand } = sdk();
      return (await doc.send(new GetCommand({ TableName: table, Key: key, ...(consistent ? { ConsistentRead: true } : {}) }))).Item || null;
    },
    async put(table, item) {
      const { PutCommand } = sdk();
      await doc.send(new PutCommand({ TableName: table, Item: item }));
    },
    async update(table, key, { set = {}, setIfMissing = {}, condition } = {}) {
      const { UpdateCommand } = sdk();
      const names = {}; const values = {}; const parts = []; let i = 0;
      for (const [k, v] of Object.entries(set)) {
        if (v === undefined) continue;
        names[`#a${i}`] = k; values[`:v${i}`] = v; parts.push(`#a${i} = :v${i}`); i++;
      }
      for (const [k, v] of Object.entries(setIfMissing)) {
        if (v === undefined || k in set) continue;
        names[`#a${i}`] = k; values[`:v${i}`] = v; parts.push(`#a${i} = if_not_exists(#a${i}, :v${i})`); i++;
      }
      const params = { TableName: table, Key: key, ReturnValues: 'ALL_NEW', UpdateExpression: `SET ${parts.join(', ')}`,
        ExpressionAttributeNames: names, ExpressionAttributeValues: values };
      if (condition?.notExists) { names['#c0'] = condition.notExists; params.ConditionExpression = 'attribute_exists(#k0) AND attribute_not_exists(#c0)'; names['#k0'] = Object.keys(key)[0]; }
      if (condition?.before) { names['#c1'] = condition.before[0]; values[':c1'] = condition.before[1]; params.ConditionExpression = 'attribute_not_exists(#c1) OR #c1 < :c1'; }
      if (condition?.equals) { names['#c2'] = condition.equals[0]; values[':c2'] = condition.equals[1]; params.ConditionExpression = '#c2 = :c2'; }
      try {
        return (await doc.send(new UpdateCommand(params))).Attributes || null;
      } catch (e) {
        if (e.name === 'ConditionalCheckFailedException') return null;
        throw e;
      }
    },
    async query(table, { index, pk, sk, desc, limit, filter, startKey, consistent }) {
      const { QueryCommand } = sdk();
      const names = { '#pk': pk[0] }; const values = { ':pk': pk[1] };
      let kc = '#pk = :pk';
      if (sk) {
        names['#sk'] = sk[0]; values[':sk'] = sk[2];
        kc += sk[1] === 'begins_with' ? ' AND begins_with(#sk, :sk)' : ` AND #sk ${sk[1]} :sk`;
      }
      const params = { TableName: table, IndexName: index, KeyConditionExpression: kc, ExpressionAttributeNames: names,
        ExpressionAttributeValues: values, ScanIndexForward: !desc, Limit: limit, ExclusiveStartKey: startKey };
      if (filter) { names['#f'] = filter[0]; values[':f'] = filter[1]; params.FilterExpression = '#f = :f'; }
      if (consistent && !index) params.ConsistentRead = true;
      const out = await doc.send(new QueryCommand(params));
      return { items: out.Items || [], lastKey: out.LastEvaluatedKey };
    },
    async scan(table, { attrs, since, startKey } = {}) {
      const { ScanCommand } = sdk();
      const names = {}; const values = {}; const params = { TableName: table, ExclusiveStartKey: startKey };
      if (attrs?.length) { attrs.forEach((a, i) => { names[`#p${i}`] = a; }); params.ProjectionExpression = attrs.map((_, i) => `#p${i}`).join(', '); }
      if (since) { names['#s'] = since[0]; values[':s'] = since[1]; params.FilterExpression = '#s >= :s'; params.ExpressionAttributeValues = values; }
      if (Object.keys(names).length) params.ExpressionAttributeNames = names;
      const out = await doc.send(new ScanCommand(params));
      return { items: out.Items || [], lastKey: out.LastEvaluatedKey };
    }
  };
}

// ---------- Tests: in memory ----------
/** schema: { [table]: { key: [pk, sk?], indexes: { [name]: [pk, sk?] } } } */
function createMemoryKv(schema) {
  const tables = Object.fromEntries(Object.keys(schema).map((t) => [t, new Map()]));
  const id = (t, key) => schema[t].key.map((k) => String(key[k])).join('\u0000');
  const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  const clone = (x) => (x ? JSON.parse(JSON.stringify(x)) : null);
  return {
    _tables: tables,
    async get(t, key) { return clone(tables[t].get(id(t, key))); },
    async put(t, item) { tables[t].set(id(t, item), clone(item)); },
    async update(t, key, { set = {}, setIfMissing = {}, condition } = {}) {
      const k = id(t, key);
      const cur = tables[t].get(k);
      if (condition?.notExists && (!cur || cur[condition.notExists] !== undefined)) return null;
      if (condition?.before && cur?.[condition.before[0]] !== undefined && !(cur[condition.before[0]] < condition.before[1])) return null;
      if (condition?.equals && cur?.[condition.equals[0]] !== condition.equals[1]) return null;
      const next = { ...(cur || key) };
      for (const [a, v] of Object.entries(setIfMissing)) if (v !== undefined && next[a] === undefined && !(a in set)) next[a] = v;
      for (const [a, v] of Object.entries(set)) if (v !== undefined) next[a] = v;
      tables[t].set(k, clone(next));
      return clone(next);
    },
    async query(t, { index, pk, sk, desc, limit, filter, startKey }) {
      const keyAttrs = index ? schema[t].indexes[index] : schema[t].key;
      let rows = [...tables[t].values()].filter((r) => r[pk[0]] === pk[1] && (keyAttrs[1] ? r[keyAttrs[1]] !== undefined : true));
      if (sk) {
        const [a, op, v] = sk;
        rows = rows.filter((r) => (op === 'begins_with' ? String(r[a]).startsWith(v) : op === '<' ? r[a] < v : op === '>=' ? r[a] >= v : r[a] === v));
      }
      const sortAttr = keyAttrs[1];
      if (sortAttr) rows.sort((x, y) => cmp(x[sortAttr], y[sortAttr]) * (desc ? -1 : 1));
      const start = startKey ? startKey.offset : 0;
      const page = rows.slice(start, limit ? start + limit : undefined);
      const lastKey = limit && start + limit < rows.length ? { offset: start + limit } : undefined;
      return { items: clone(page).filter((r) => !filter || r[filter[0]] === filter[1]), lastKey };
    },
    async scan(t, { attrs, since } = {}) {
      const rows = [...tables[t].values()].filter((r) => !since || (r[since[0]] != null && r[since[0]] >= since[1]));
      return { items: clone(rows).map((r) => (attrs?.length ? Object.fromEntries(attrs.filter((a) => a in r).map((a) => [a, r[a]])) : r)), lastKey: undefined };
    }
  };
}

module.exports = { createDynamoKv, createMemoryKv };
