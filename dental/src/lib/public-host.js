/**
 * The public host a request arrived on.
 *
 * Behind CloudFront (app.svaraa.co) the Lambda function URL only sees its own host in `Host`, so the
 * distribution adds `X-Svaraa-Public-Host: <its domain>` as an origin header. Anyone can send that header
 * straight to the function URL, so only hosts on an allowlist are believed: the built-in svaraa.co
 * dashboard host plus any in env PUBLIC_HOSTS (comma-separated). Anything else falls back to `Host`.
 *
 * Used for (1) the URL Twilio signed (it signs the exact URL it posted to) and (2) the sign-in return URL,
 * which Cognito only honours if it is registered on the app client, so a spoofed allowed host gains nothing.
 */
const KNOWN_PUBLIC_HOSTS = ['app.svaraa.co'];

function header(headers, name) {
  const k = Object.keys(headers || {}).find((h) => h.toLowerCase() === name);
  return k ? headers[k] : undefined;
}

function allowedHosts(env = {}) {
  const extra = String(env.PUBLIC_HOSTS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  return new Set([...KNOWN_PUBLIC_HOSTS, ...extra]);
}

/** The allowlisted public host from X-Svaraa-Public-Host, or '' if absent or not allowed. */
function forwardedPublicHost(headers, env) {
  const h = String(header(headers, 'x-svaraa-public-host') || '').trim().toLowerCase();
  return h && allowedHosts(env).has(h) ? h : '';
}

/** The host to treat as this request's public host. */
function publicHost(headers, env) {
  return forwardedPublicHost(headers, env) || String(header(headers, 'host') || '');
}

module.exports = { publicHost, forwardedPublicHost, allowedHosts, KNOWN_PUBLIC_HOSTS };
