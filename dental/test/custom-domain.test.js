// app.svaraa.co: CloudFront sits in front of the Lambda URL and adds X-Svaraa-Public-Host. Sign-in returns to
// the custom domain, Twilio's signature is checked over the custom-domain URL, and a spoofed host is ignored.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const DIST = fs.mkdtempSync(path.join(os.tmpdir(), 'svaraa-web-cd-'));
fs.mkdirSync(path.join(DIST, 'assets'));
fs.writeFileSync(path.join(DIST, 'index.html'),
  '<!doctype html><html><head><meta name="svaraa-config" content="{}"></head><body><div id="root"></div></body></html>');
process.env.SVARAA_WEB_DIST = DIST;

const test = require('node:test');
const assert = require('node:assert');
const { makeApp } = require('./helpers');
const { twilioSignature } = require('../src/sms/inbound');
const { publicHost, forwardedPublicHost } = require('../src/lib/public-host');

const LAMBDA_HOST = 'abc123.lambda-url.us-east-1.on.aws';
const ENV = { COGNITO_DOMAIN: 'https://auth.example.com', COGNITO_CLIENT_ID: 'abc', DASHBOARD_URL: `https://${LAMBDA_HOST}`, TWILIO_AUTH_TOKEN: 'tw_test_token' };

const cfgOf = (body) => {
  const m = /<meta name="svaraa-config" content="([^"]+)">/.exec(body) || /"redirectUri":"([^"]+)"/.exec(body);
  return m[0].startsWith('<meta') ? JSON.parse(m[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&')).redirectUri : m[1];
};
const page = (route, p, headers) => route({ method: 'GET', path: p, headers: { host: LAMBDA_HOST, ...headers }, rawBody: '' });

test('public host: only allowlisted X-Svaraa-Public-Host values are believed', () => {
  assert.equal(publicHost({ host: LAMBDA_HOST }, {}), LAMBDA_HOST);
  assert.equal(publicHost({ host: LAMBDA_HOST, 'X-Svaraa-Public-Host': 'app.svaraa.co' }, {}), 'app.svaraa.co');
  assert.equal(publicHost({ host: LAMBDA_HOST, 'x-svaraa-public-host': 'APP.SVARAA.CO' }, {}), 'app.svaraa.co');
  assert.equal(publicHost({ host: LAMBDA_HOST, 'x-svaraa-public-host': 'evil.example.com' }, {}), LAMBDA_HOST);
  assert.equal(forwardedPublicHost({ 'x-svaraa-public-host': 'staging.svaraa.co' }, {}), '');
  assert.equal(forwardedPublicHost({ 'x-svaraa-public-host': 'staging.svaraa.co' }, { PUBLIC_HOSTS: 'staging.svaraa.co, x.test' }), 'staging.svaraa.co');
});

test('sign-in returns to app.svaraa.co via CloudFront, to DASHBOARD_URL directly, never to a spoofed host', async () => {
  const { route } = makeApp({ env: ENV });
  for (const p of ['/app', '/app/classic']) {
    assert.equal(cfgOf((await page(route, p, { 'x-svaraa-public-host': 'app.svaraa.co' })).body), 'https://app.svaraa.co/app', p);
    assert.equal(cfgOf((await page(route, p, {})).body), `https://${LAMBDA_HOST}/app`, p);
    assert.equal(cfgOf((await page(route, p, { 'x-svaraa-public-host': 'evil.example.com' })).body), `https://${LAMBDA_HOST}/app`, p);
  }
});

test('Twilio signature: checked over the URL Twilio posted to (custom domain or function URL), not the other', async () => {
  const { route } = makeApp({ env: ENV });
  const params = { MessageSid: 'SM1', AccountSid: 'AC1', From: '+15555550123', To: '+15555550100', NumMedia: '0', Body: 'hi' };
  const raw = new URLSearchParams(params).toString();
  const post = (headers) => route({ method: 'POST', path: '/twilio/sms', headers: { host: LAMBDA_HOST, 'content-type': 'application/x-www-form-urlencoded', ...headers }, rawBody: raw });
  const sigCustom = twilioSignature('https://app.svaraa.co/twilio/sms', params, ENV.TWILIO_AUTH_TOKEN);
  const sigLambda = twilioSignature(`https://${LAMBDA_HOST}/twilio/sms`, params, ENV.TWILIO_AUTH_TOKEN);
  assert.equal((await post({ 'x-svaraa-public-host': 'app.svaraa.co', 'X-Twilio-Signature': sigCustom })).status, 200, 'via CloudFront');
  assert.equal((await post({ 'X-Twilio-Signature': sigLambda })).status, 200, 'direct to function URL still works');
  assert.equal((await post({ 'X-Twilio-Signature': sigCustom })).status, 401, 'custom-domain signature without the CloudFront header');
  assert.equal((await post({ 'x-svaraa-public-host': 'app.svaraa.co', 'X-Twilio-Signature': sigLambda })).status, 401);
  assert.equal((await post({ 'x-svaraa-public-host': 'app.svaraa.co' })).status, 401, 'unsigned');
});
