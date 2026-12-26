/**
 * The new dashboard (React + shadcn/ui, built from dental/web into ./web-dist by `npm run build:web`).
 *
 *   GET /app                 index.html with the sign-in config and a per-response style nonce
 *   GET /app/assets/<file>   hashed JS/CSS bundles, cached for a year
 *
 * No PHI in any of it: data still comes from /api/* after Cognito sign-in.
 * CSP: scripts and styles load only from this origin. The one exception is a per-response nonce for
 * the <style> tags Radix needs for its scroll lock (no 'unsafe-inline' anywhere, unlike the classic page).
 * If the bundle was not built, hasBuild() is false and /app serves the classic page instead.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const DIST = process.env.SVARAA_WEB_DIST || path.join(__dirname, 'web-dist'); // override: tests only
const TYPES = { '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.png': 'image/png' };
// Fonts and images are read as bytes (a Buffer body); the Lambda handler sends those as base64.
const BINARY = new Set(['.woff2', '.png']);
const SAFE_ASSET = /^[A-Za-z0-9._-]{1,128}$/;

let indexCache = null;
const assetCache = new Map();

function readIndex() {
  if (indexCache === null) {
    try { indexCache = fs.readFileSync(path.join(DIST, 'index.html'), 'utf8'); } catch { indexCache = ''; }
  }
  return indexCache;
}

const hasBuild = () => readIndex().length > 0;

const attr = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function securityHeaders(extra) {
  return {
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'strict-transport-security': 'max-age=31536000; includeSubDomains',
    'permissions-policy': 'camera=(), microphone=(), geolocation=()',
    ...extra
  };
}

/** The page. cfg = { cognitoDomain, clientId, redirectUri }; mediaSrc = recordings bucket origin or ''. */
function nextPage(cfg, { cognitoDomain = '', mediaSrc = '' } = {}) {
  const nonce = crypto.randomBytes(16).toString('base64');
  const config = attr(JSON.stringify({ ...cfg, nonce }));
  const body = readIndex()
    .replace('<meta name="svaraa-config" content="{}">', `<meta name="svaraa-config" content="${config}">`);
  const csp = [
    "default-src 'self'", "script-src 'self'", `style-src 'self' 'nonce-${nonce}'`, "img-src 'self'", "font-src 'self'",
    `connect-src 'self'${cognitoDomain ? ' ' + cognitoDomain : ''}`, `media-src 'self'${mediaSrc}`,
    "object-src 'none'", "frame-ancestors 'none'", "base-uri 'none'", "form-action 'none'"
  ].join('; ');
  return {
    status: 200,
    headers: securityHeaders({ 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': csp }),
    body
  };
}

/** /app/assets/<name>, or null when there is no such file. */
function nextAsset(name) {
  if (!SAFE_ASSET.test(name) || name.startsWith('.')) return null;
  const type = TYPES[path.extname(name)];
  if (!type) return null;
  if (!assetCache.has(name)) {
    try { assetCache.set(name, fs.readFileSync(path.join(DIST, 'assets', name), BINARY.has(path.extname(name)) ? null : 'utf8')); } catch { return null; }
  }
  return {
    status: 200,
    headers: securityHeaders({ 'content-type': type, 'cache-control': 'public, max-age=31536000, immutable' }),
    body: assetCache.get(name)
  };
}

const _resetCache = () => { indexCache = null; assetCache.clear(); };

module.exports = { nextPage, nextAsset, hasBuild, DIST, _resetCache };
