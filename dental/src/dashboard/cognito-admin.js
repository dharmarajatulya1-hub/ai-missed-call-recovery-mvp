/**
 * Invite staff into the Cognito user pool (invite-only: self sign-up stays off, MFA stays required pool-wide).
 * Cognito emails the invite with a temporary password; the person sets a password and an authenticator
 * app (MFA) at first sign-in. Uses the AWS SDK bundled in the Lambda runtime (no npm dependency).
 *
 * IAM: cognito-idp:AdminGetUser and cognito-idp:AdminCreateUser on this pool only (deploy/aws-deploy.sh).
 * Turning a person off happens per office in our own staff table (Settings > Users), not in Cognito,
 * because one person can work at more than one office.
 */
function attrs(list) { return Object.fromEntries((list || []).map((a) => [a.Name, a.Value])); }

function createCognitoAdmin({ region, userPoolId, client }) {
  let c = client; let lib;
  const sdk = () => {
    if (!lib) {
      lib = require('@aws-sdk/client-cognito-identity-provider');
      c = c || new lib.CognitoIdentityProviderClient({ region });
    }
    return lib;
  };
  return {
    /** Returns { sub, created } — created=false when the person already had a sign-in (e.g. another office). */
    async invite({ email }) {
      const { AdminGetUserCommand, AdminCreateUserCommand } = sdk();
      try {
        const u = await c.send(new AdminGetUserCommand({ UserPoolId: userPoolId, Username: email }));
        return { sub: attrs(u.UserAttributes).sub, created: false, status: u.UserStatus };
      } catch (e) {
        if (e.name !== 'UserNotFoundException') throw e;
      }
      const out = await c.send(new AdminCreateUserCommand({
        UserPoolId: userPoolId, Username: email, DesiredDeliveryMediums: ['EMAIL'],
        UserAttributes: [{ Name: 'email', Value: email }, { Name: 'email_verified', Value: 'true' }]
      }));
      return { sub: attrs(out.User?.Attributes).sub, created: true, status: out.User?.UserStatus };
    }
  };
}

/** Local and tests: fake subs, records who was invited. */
function createMemoryCognitoAdmin() {
  const users = new Map();
  return {
    invited: [],
    async invite({ email }) {
      const key = email.toLowerCase();
      if (users.has(key)) return { sub: users.get(key), created: false, status: 'CONFIRMED' };
      const sub = require('node:crypto').randomUUID();
      users.set(key, sub); this.invited.push(email);
      return { sub, created: true, status: 'FORCE_CHANGE_PASSWORD' };
    }
  };
}

module.exports = { createCognitoAdmin, createMemoryCognitoAdmin };
