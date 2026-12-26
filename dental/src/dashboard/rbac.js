/**
 * Roles and permissions for the dashboard. Enforced on the server (dashboard/api.js, team-api.js,
 * outreach-api.js); the web app only hides what the server would refuse anyway.
 *
 * Roles live on each staff membership (STAFF#<sub> / OFFICE#<id>, field `role`). Older rows say
 * 'owner' or 'front_desk'; those read as Practice Owner and Receptionist.
 * Svaraa Super Admin = Cognito group "svaraa-admins" (or SVARAA_ADMIN_SUBS): every permission, always.
 *
 * Each office may change what a role can do (Settings > Roles). Stored in the office record at
 * ai_config.dental.roles = { matrix: { <role>: [<permission>, ...] } }. Missing roles use DEFAULTS.
 * A Practice Owner always keeps "manage users and security", so an office can't lock itself out.
 */
const ROLES = ['practice_owner', 'office_manager', 'receptionist', 'dentist', 'billing_staff'];
const ROLE_LABEL = {
  super_admin: 'Super Admin', practice_owner: 'Practice Owner', office_manager: 'Office Manager',
  receptionist: 'Receptionist', dentist: 'Dentist', billing_staff: 'Billing Staff'
};
const LEGACY = { owner: 'practice_owner', front_desk: 'receptionist', staff: 'receptionist' };

const PERMS = ['view_calls', 'play_recordings', 'manage_appointments', 'view_insights', 'manage_lab', 'change_ai', 'launch_campaigns', 'view_billing', 'manage_users', 'view_activity'];
// Permissions that existed before an office first saved its matrix. A permission added later (view_insights, manage_lab and view_activity, Dec 2026)
// takes the role's default until the office saves the Roles tab again (saves record `known`).
const ORIGINAL = ['view_calls', 'play_recordings', 'manage_appointments', 'change_ai', 'launch_campaigns', 'view_billing', 'manage_users'];
const PERM_LABEL = {
  view_calls: 'See calls, texts and transcripts',
  play_recordings: 'Play recordings',
  manage_appointments: 'Call back, text and close conversations',
  view_insights: 'See reports and office numbers',
  manage_lab: 'Manage lab cases and files',
  change_ai: 'Change what the assistant says and does',
  launch_campaigns: 'Launch campaigns',
  view_billing: 'See billing and insurance conversations only',
  manage_users: 'Manage people, roles and alerts',
  view_activity: 'See the activity log'
};
const ALL = [...PERMS];
const DEFAULTS = {
  practice_owner: ALL,
  office_manager: ALL,
  receptionist: ['view_calls', 'manage_appointments'],
  dentist: ['view_calls', 'view_insights', 'manage_lab', 'manage_users', 'view_activity'],
  billing_staff: ['view_billing']
};
// Since Dec 25, 2026 office managers and dentists manage people, roles and alerts by default. A matrix saved before that (its `known`
// has no view_activity) could only hold the old default, so they get it there too until the office saves the Roles tab again.
const NOW_MANAGE_USERS = ['office_manager', 'dentist'];
const LOCKED = { practice_owner: ['manage_users'] }; // can't be unticked

function normRole(r) {
  const x = LEGACY[r] || r;
  return ROLES.includes(x) ? x : 'receptionist';
}

/** The office's matrix: { role: [perms] } for every role (defaults filled in). */
function roleMatrix(office) {
  const saved = office?.dental?.roles?.matrix || {};
  const known = Array.isArray(office?.dental?.roles?.known) ? office.dental.roles.known : ORIGINAL;
  const out = {};
  for (const role of ROLES) {
    const list = Array.isArray(saved[role])
      ? [...saved[role].filter((p) => PERMS.includes(p)), ...DEFAULTS[role].filter((p) => !known.includes(p)),
        ...(!known.includes('view_activity') && NOW_MANAGE_USERS.includes(role) ? ['manage_users'] : [])]
      : DEFAULTS[role];
    out[role] = [...new Set([...list, ...(LOCKED[role] || [])])].sort((a, b) => PERMS.indexOf(a) - PERMS.indexOf(b));
  }
  return out;
}

/** Validate a matrix sent by the Roles tab. Returns { ok, value | errors }. */
function validateMatrix(body) {
  const m = body?.matrix;
  if (!m || typeof m !== 'object' || Array.isArray(m)) return { ok: false, errors: ['matrix is required'] };
  const value = {};
  for (const [role, list] of Object.entries(m)) {
    if (!ROLES.includes(role)) return { ok: false, errors: [`unknown role ${role}`] };
    if (!Array.isArray(list) || list.some((p) => !PERMS.includes(p))) return { ok: false, errors: [`bad permissions for ${role}`] };
    value[role] = [...new Set([...list, ...(LOCKED[role] || [])])];
  }
  return { ok: true, value };
}

/** Permissions a membership has in its office. */
function permsFor(role, office) {
  return new Set(roleMatrix(office)[normRole(role)] || []);
}

// Calls a billing-only person may open: billing and insurance questions.
const BILLING_INTENTS = new Set(['billing', 'insurance']);
const BILLING_REASON = /\b(bill|billing|balance|payment|invoice|insurance|copay|co-pay|claim)\b/i;
const isBillingCall = (c) => !!c && (BILLING_INTENTS.has(c.intent) || BILLING_REASON.test(c.reason || ''));

module.exports = { ROLES, ROLE_LABEL, PERMS, PERM_LABEL, DEFAULTS, LOCKED, normRole, roleMatrix, validateMatrix, permsFor, isBillingCall };
