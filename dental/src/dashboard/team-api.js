/**
 * Settings > People, Roles and Alerts need "Manage people, roles and alerts" in that office (owners, office managers and
 * dentists by default); the Activity log needs "See the activity log" (same roles). Svaraa Super Admins may do all of it.
 *
 *   GET  /api/offices/:id/team                 users, roles, permission matrix, what the caller may change
 *   POST /api/offices/:id/users                { name, email, role, phone? }  invite (Cognito, invite-only) and add to the office
 *   POST /api/offices/:id/users/:sub           { role?, active?, name?, phone? }  change role, turn access off/on, edit
 *   PUT  /api/offices/:id/roles                { matrix: { role: [permission] } }
 *   GET  /api/offices/:id/notifications        preferences (defaults filled in)
 *   PUT  /api/offices/:id/notifications        { roles, numbers }
 *   GET  /api/offices/:id/audit?days=7         access log for this office's people and records
 *
 * Guardrails (server-side): only a Practice Owner or Super Admin may give or take the Practice Owner role;
 * only they may edit an owner at all; nobody changes their own role or access, and nobody but an owner changes what
 * their own role or the owner role can do; an office always keeps one active Practice Owner.
 */
const { ROLES, ROLE_LABEL, PERMS, PERM_LABEL, normRole, roleMatrix, validateMatrix } = require('./rbac');
const { EVENTS, EVENT_LABEL, CHANNELS, notificationPrefs, validatePrefs } = require('../notify/prefs');
const { toE164 } = require('../lib/phone');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SUB = /^[\w-]{1,64}$/;
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,}$/i;

/** Opening or playing something, as opposed to changing it. */
const LOOKED = /^(view_|list_|play_recording|admin_usage|text_counts|lab_viewed|lab_opened)/;

function userView(s) {
  return { sub: s.cognito_sub, name: s.name || '', email: s.email || '', role: normRole(s.role), active: s.active !== false,
    phone: s.phone || '', invited_at: s.created_at || null, invited_by: s.invited_by || null };
}

function createTeamApi(deps) {
  const { phi, officeStore } = deps;

  return async function team(req, path, user, { json, audit, parseQuery, canManageUsers, canSeeActivity }) {
    const m = /^\/api\/offices\/([^/]+)\/(team|users|roles|notifications|audit)(?:\/([^/]+))?$/.exec(path);
    if (!m) return null;
    const [, officeId, what, sub] = m;
    if (!UUID.test(officeId)) return json(404, { error: 'not_found' });
    const office = await officeStore.getById(officeId);
    if (!office) return json(404, { error: 'not_found' });
    if (!(what === 'audit' ? canSeeActivity(officeId) : await canManageUsers(officeId))) return json(403, { error: 'forbidden' });
    if (!phi.listStaff) return json(501, { error: 'not_supported' });

    const myRole = normRole(user.memberships.find((x) => x.office_id === officeId)?.role);
    const iAmOwner = user.isAdmin || myRole === 'practice_owner';
    const body = () => { try { return JSON.parse(req.rawBody || '{}'); } catch { return null; } };

    if (what === 'team' && req.method === 'GET' && !sub) {
      const staff = await phi.listStaff(officeId);
      await audit(user, 'view_users', 'office', officeId, req, officeId);
      return json(200, {
        users: staff.map(userView).sort((a, b) => Number(b.active) - Number(a.active) || a.email.localeCompare(b.email)),
        roles: ROLES.map((r) => ({ key: r, label: ROLE_LABEL[r] })), super_admin_label: ROLE_LABEL.super_admin,
        permissions: PERMS.map((p) => ({ key: p, label: PERM_LABEL[p] })), matrix: roleMatrix(office),
        me: user.sub, can_assign_owner: iAmOwner, locked_roles: iAmOwner ? [] : ['practice_owner', myRole], invites_on: !!deps.cognitoAdmin
      });
    }

    if (what === 'users' && req.method === 'POST' && !sub) {
      const b = body(); if (!b) return json(400, { error: 'bad_json' });
      const email = String(b.email || '').trim().toLowerCase();
      const name = String(b.name || '').trim().slice(0, 80);
      const role = b.role;
      const phone = b.phone ? toE164(b.phone) : '';
      const errors = [];
      if (!name) errors.push('Name is required');
      if (!EMAIL.test(email)) errors.push('Enter a valid email');
      if (!ROLES.includes(role)) errors.push('Pick a role');
      if (b.phone && !/^\+1\d{10}$/.test(phone || '')) errors.push('Mobile must be a US number');
      if (errors.length) return json(400, { error: 'invalid', errors });
      if (role === 'practice_owner' && !iAmOwner) return json(403, { error: 'owner_only' });
      if (!deps.cognitoAdmin) return json(503, { error: 'invites_not_configured' });
      const staff = await phi.listStaff(officeId);
      if (staff.some((s) => (s.email || '').toLowerCase() === email)) return json(409, { error: 'already_on_team' });
      let inv;
      try { inv = await deps.cognitoAdmin.invite({ email }); }
      catch (e) { console.warn(JSON.stringify({ msg: 'invite failed', office_id: officeId, error_code: e.name || e.code })); return json(502, { error: 'invite_failed' }); }
      if (!inv?.sub) return json(502, { error: 'invite_failed' });
      if (staff.some((s) => s.cognito_sub === inv.sub)) return json(409, { error: 'already_on_team' });
      await phi.addStaff({ id: inv.sub, cognito_sub: inv.sub, email, name, office_id: officeId, role, phone: phone || '', active: true, invited_by: user.email });
      await audit(user, `invite_user:${role}`, 'user', inv.sub, req, officeId);
      return json(200, { user: userView({ cognito_sub: inv.sub, email, name, role, phone, active: true, created_at: new Date().toISOString(), invited_by: user.email }),
        email_sent: inv.created });
    }

    if (what === 'users' && req.method === 'POST' && sub) {
      if (!SUB.test(sub)) return json(404, { error: 'not_found' });
      const b = body(); if (!b) return json(400, { error: 'bad_json' });
      const cur = await phi.getStaff(sub, officeId);
      if (!cur) return json(404, { error: 'not_found' });
      const patch = {};
      if (b.role !== undefined) { if (!ROLES.includes(b.role)) return json(400, { error: 'bad_role' }); patch.role = b.role; }
      if (b.active !== undefined) { if (typeof b.active !== 'boolean') return json(400, { error: 'bad_active' }); patch.active = b.active; }
      if (b.name !== undefined) { const n = String(b.name).trim().slice(0, 80); if (!n) return json(400, { error: 'bad_name' }); patch.name = n; }
      if (b.phone !== undefined) {
        const p = b.phone ? toE164(b.phone) : '';
        if (b.phone && !/^\+1\d{10}$/.test(p || '')) return json(400, { error: 'bad_phone' });
        patch.phone = p || '';
      }
      const touchesAccess = patch.role !== undefined || patch.active !== undefined;
      if (touchesAccess && sub === user.sub && !user.isAdmin) return json(403, { error: 'not_yourself' });
      const wasOwner = normRole(cur.role) === 'practice_owner';
      const willBeOwner = normRole(patch.role ?? cur.role) === 'practice_owner';
      if ((wasOwner || willBeOwner) && !iAmOwner) return json(403, { error: 'owner_only' });
      const losesOwner = wasOwner && cur.active !== false && (!willBeOwner || patch.active === false);
      if (losesOwner) {
        const owners = (await phi.listStaff(officeId)).filter((s) => s.active !== false && normRole(s.role) === 'practice_owner');
        if (owners.length <= 1) return json(409, { error: 'last_owner' });
      }
      const next = await phi.updateStaff(sub, officeId, { ...patch, updated_by: user.email });
      const actions = [];
      if (patch.role !== undefined && normRole(cur.role) !== patch.role) actions.push(`change_role:${patch.role}`);
      if (patch.active === false && cur.active !== false) actions.push('disable_user');
      if (patch.active === true && cur.active === false) actions.push('enable_user');
      if (patch.name !== undefined || patch.phone !== undefined) actions.push('edit_user');
      for (const a of actions) await audit(user, a, 'user', sub, req, officeId);
      return json(200, { user: userView(next) });
    }

    if (what === 'roles' && req.method === 'PUT' && !sub) {
      const b = body(); if (!b) return json(400, { error: 'bad_json' });
      const v = validateMatrix(b);
      if (!v.ok) return json(400, { error: 'invalid', errors: v.errors });
      // Someone else changed one of these roles after this page was opened: don't put the old choices back.
      const seen = b.seen && typeof b.seen === 'object' ? b.seen : {}; const flatRole = (l) => (Array.isArray(l) ? [...l].sort().join() : '');
      if (Object.keys(v.value).some((r) => seen[r] && flatRole(seen[r]) !== flatRole(roleMatrix(office)[r]))) return json(409, { error: 'changed_elsewhere' });
      // An office manager or dentist can't raise their own access or touch the owner's.
      const now = roleMatrix(office); const same = (r) => [...now[r]].sort().join() === [...(v.value[r] || now[r])].sort().join();
      if (!iAmOwner && !['practice_owner', myRole].every(same)) return json(403, { error: 'own_role' });
      const saved = await officeStore.updateSettings(officeId, { dental: { roles: { matrix: { ...roleMatrix(office), ...v.value }, known: PERMS, updated_by: user.email, updated_at: new Date().toISOString() } } });
      await audit(user, 'update_roles', 'office', officeId, req, officeId);
      return json(200, { matrix: roleMatrix(saved) });
    }

    if (what === 'notifications' && !sub) {
      if (req.method === 'GET') {
        return json(200, { ...notificationPrefs(office), events: EVENTS.map((e) => ({ key: e, label: EVENT_LABEL[e] })), channels: CHANNELS,
          roles_list: ROLES.map((r) => ({ key: r, label: ROLE_LABEL[r] })),
          texts_on: deps.env?.STAFF_TEXT_ALERTS === '1' && !!deps.staffSms, emails_on: !!deps.alerter?.callAlert });
      }
      if (req.method === 'PUT') {
        const b = body(); if (!b) return json(400, { error: 'bad_json' });
        const v = validatePrefs(b);
        if (!v.ok) return json(400, { error: 'invalid', errors: v.errors });
        const cur = notificationPrefs(office).roles; const flat = (x) => JSON.stringify(EVENTS.map((e) => [...(x?.[e] || [])].sort()));
        if (!iAmOwner && v.value.roles?.practice_owner && flat(v.value.roles.practice_owner) !== flat(cur.practice_owner)) return json(403, { error: 'owner_alerts' });
        const merged = { roles: { ...cur, ...v.value.roles }, numbers: Array.isArray(b.numbers) ? v.value.numbers : notificationPrefs(office).numbers,
          updated_by: user.email, updated_at: new Date().toISOString() };
        const saved = await officeStore.updateSettings(officeId, { dental: { notifications: merged } });
        await audit(user, 'update_notifications', 'office', officeId, req, officeId);
        return json(200, notificationPrefs(saved));
      }
      return json(405, { error: 'method_not_allowed' });
    }

    if (what === 'audit' && req.method === 'GET' && !sub) {
      const days = Math.min(Math.max(Number(parseQuery(req.path).days) || 7, 1), 30);
      const staff = await phi.listStaff(officeId);
      const who = new Map();
      for (const s of staff) { who.set(s.cognito_sub, s.name || s.email); if (s.id) who.set(s.id, s.name || s.email); }
      const kind = parseQuery(req.path).kind; const polled = new Set();
      const rows = await phi.listAccess({ days, limit: 300, keep: (r) => { // the log is stamped with the real clock
        // What someone did in another office stays in that office's log. Older rows carry no office, so they need it in the target.
        if (r.office_id ? r.office_id !== officeId : !String(r.target_id || '').includes(officeId)) return false;
        if ((kind === 'changes' && LOOKED.test(r.action)) || (kind === 'views' && !LOOKED.test(r.action))) return false;
        if (r.action !== 'list_calls') return true;
        const hour = `${r.actor} ${String(r.created_at).slice(0, 13)}`; // an open tab reloads its calls every minute: show it once an hour
        return !polled.has(hour) && !!polled.add(hour);
      } });
      const entries = rows
        .map((r) => ({ at: r.created_at, who: who.get(r.actor) || (r.actor === 'system' ? 'Automatic' : String(r.actor).startsWith('lab:') ? 'Outside lab' : r.actor === user.sub ? user.email : 'Svaraa admin'), action: r.action,
          target_type: r.target_type, target: r.target_type === 'user' ? (who.get(r.target_id) || 'a user') : null,
          call_id: r.target_type === 'call' && r.office_id === officeId ? r.target_id : null }));
      await audit(user, 'view_audit_log', 'office', officeId, req, officeId);
      return json(200, { days, entries });
    }

    return json(405, { error: 'method_not_allowed' });
  };
}

module.exports = { createTeamApi };
