/**
 * AWS Lambda handler (API Gateway HTTP API v2 or Lambda Function URL).
 * Production: create the pg pool outside the handler and pass phiQuery.
 *   const { Pool } = require('pg');            // the one dependency to approve
 *   const pool = new Pool({ ssl: { rejectUnauthorized: true } });
 *   const app = createApp(process.env, { phiQuery: (t, p) => pool.query(t, p) });
 */
const { createApp } = require('./app');

let app;
exports.handler = async (event) => {
  app = app || createApp(process.env, globalThis.__svaraaOverrides || {});
  const rawBody = event.isBase64Encoded ? Buffer.from(event.body || '', 'base64').toString('utf8') : (event.body || '');
  const out = await app.route({
    method: event.requestContext?.http?.method || event.httpMethod,
    path: event.rawPath || event.path,
    headers: event.headers || {},
    rawBody
  });
  return { statusCode: out.status, headers: out.headers, body: out.body };
};
