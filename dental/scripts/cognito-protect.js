#!/usr/bin/env node
/**
 * Turn on deletion protection for the staff Cognito user pool without changing anything else.
 *
 * Why a script: `aws cognito-idp update-user-pool` resets every setting it is not given
 * to the default (MFA, password policy, invite-only sign-up...). So we read the pool,
 * copy every updatable setting across, add DeletionProtection=ACTIVE, write it back,
 * and then check that the security settings came through unchanged.
 *
 * Usage: node scripts/cognito-protect.js <user-pool-id>     (needs the aws CLI signed in)
 */
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const poolId = process.argv[2];
if (!poolId) { console.error('usage: cognito-protect.js <user-pool-id>'); process.exit(2); }
const aws = (...args) => JSON.parse(execFileSync('aws', [...args, '--output', 'json'], { encoding: 'utf8' }) || '{}');

const before = aws('cognito-idp', 'describe-user-pool', '--user-pool-id', poolId).UserPool;
if (before.DeletionProtection === 'ACTIVE') { console.log('Cognito deletion protection: already on'); process.exit(0); }

// Fields UpdateUserPool accepts, copied from the current pool.
const COPY = ['Policies', 'LambdaConfig', 'AutoVerifiedAttributes', 'SmsVerificationMessage', 'EmailVerificationMessage',
  'EmailVerificationSubject', 'VerificationMessageTemplate', 'SmsAuthenticationMessage', 'UserAttributeUpdateSettings',
  'MfaConfiguration', 'DeviceConfiguration', 'EmailConfiguration', 'SmsConfiguration', 'UserPoolTags', 'AdminCreateUserConfig',
  'UserPoolAddOns', 'AccountRecoverySetting', 'UserPoolTier'];
const input = { UserPoolId: poolId, DeletionProtection: 'ACTIVE' };
for (const k of COPY) if (before[k] !== undefined && before[k] !== null) input[k] = before[k];
if (input.AdminCreateUserConfig) delete input.AdminCreateUserConfig.UnusedAccountValidityDays; // deprecated, rejected when set alongside the policy value
if (input.LambdaConfig && !Object.keys(input.LambdaConfig).length) delete input.LambdaConfig;
if (input.UserPoolAddOns && input.UserPoolAddOns.AdvancedSecurityMode === 'OFF' && before.UserPoolTier === 'ESSENTIALS') delete input.UserPoolAddOns;

const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cog-')), 'in.json');
fs.writeFileSync(file, JSON.stringify(input));
execFileSync('aws', ['cognito-idp', 'update-user-pool', '--cli-input-json', `file://${file}`], { stdio: ['ignore', 'ignore', 'inherit'] });
fs.rmSync(path.dirname(file), { recursive: true, force: true });

const after = aws('cognito-idp', 'describe-user-pool', '--user-pool-id', poolId).UserPool;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const checks = {
  deletion_protection: after.DeletionProtection === 'ACTIVE',
  mfa_unchanged: after.MfaConfiguration === before.MfaConfiguration,
  password_policy_unchanged: same(after.Policies?.PasswordPolicy, before.Policies?.PasswordPolicy),
  invite_only_unchanged: after.AdminCreateUserConfig?.AllowAdminCreateUserOnly === before.AdminCreateUserConfig?.AllowAdminCreateUserOnly,
  recovery_unchanged: same(after.AccountRecoverySetting, before.AccountRecoverySetting)
};
console.log('Cognito deletion protection:', JSON.stringify(checks));
if (!Object.values(checks).every(Boolean)) { console.error('Cognito settings changed unexpectedly; review the pool now.'); process.exit(1); }
