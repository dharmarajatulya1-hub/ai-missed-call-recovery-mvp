/**
 * Verify Amazon Cognito user-pool access tokens (RS256 JWTs) with node:crypto only.
 * Cognito is HIPAA-eligible under the AWS BAA. Configure the user pool with:
 *   - MFA required (TOTP), self sign-up OFF (staff are invited), advanced security on
 *   - an app client with NO secret (public SPA client), authorization code + PKCE,
 *     callback URL https://<api>/app, scopes openid email
 *
 * Env: COGNITO_REGION, COGNITO_USER_POOL_ID, COGNITO_CLIENT_ID
 */
const crypto = require('node:crypto');

const b64urlJson = (s) => JSON.parse(Buffer.from(s, 'base64url').toString('utf8'));

function createCognitoVerifier({ region, userPoolId, clientId, fetchImpl = globalThis.fetch, now = () => Date.now() }) {
  const issuer = `https://cognito-idp.${region}.amazonaws.com/${userPoolId}`;
  let keys = null; let fetchedAt = 0;

  async function keyFor(kid) {
    if (!keys || !keys[kid] && now() - fetchedAt > 60_000) {
      const res = await fetchImpl(`${issuer}/.well-known/jwks.json`);
      if (!res.ok) throw new Error(`jwks ${res.status}`);
      const { keys: list } = await res.json();
      keys = Object.fromEntries(list.map((k) => [k.kid, crypto.createPublicKey({ key: k, format: 'jwk' })]));
      fetchedAt = now();
    }
    return keys[kid] || null;
  }

  /** Returns the token's claims, or null if anything is off. Never throws on bad input. */
  return async function verify(token) {
    try {
      const parts = String(token || '').split('.');
      if (parts.length !== 3) return null;
      const header = b64urlJson(parts[0]);
      if (header.alg !== 'RS256' || !header.kid) return null;
      const key = await keyFor(header.kid);
      if (!key) return null;
      const ok = crypto.verify('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`), key, Buffer.from(parts[2], 'base64url'));
      if (!ok) return null;
      const c = b64urlJson(parts[1]);
      const t = Math.floor(now() / 1000);
      if (c.iss !== issuer || c.token_use !== 'access' || c.client_id !== clientId) return null;
      if (typeof c.exp !== 'number' || c.exp <= t || (c.nbf && c.nbf > t + 60)) return null;
      return c;
    } catch {
      return null;
    }
  };
}

module.exports = { createCognitoVerifier };
