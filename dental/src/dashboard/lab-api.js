/**
 * The Lab tab: cases sent to an outside dental lab, with files and messages.
 *
 * Office side. Signed-in staff whose role has "Manage lab cases and patient files" (rbac.js manage_lab):
 *   GET  /api/lab/summary?office_id=        { unread, overdue } counts for the menu (no patient details)
 *   GET  /api/lab/cases?office_id=          the case list
 *   POST /api/lab/cases                     { office_id, sample, ...fields }  open a case
 *   GET  /api/lab/cases/:office/:id         one case with files, messages and the state of its link
 *   GET  .../version                        { updated_at }, so an open page can tell when to reload
 *   PUT  /api/lab/cases/:office/:id         change the fields; a different lab name turns the link off
 *   POST .../status                         { status }
 *   POST .../files                          { name, data: base64 }  PDF, JPG or PNG up to 4 MB
 *   GET  .../files/:file                    { url } works for 5 minutes
 *   POST .../files/:file/remove
 *   POST .../messages                       { text }
 *   POST .../share                          makes a new link + access code (each shown once); any older link stops working
 *   POST .../share/stop                     turns the link off
 *
 * Lab side. No account: the link plus the 6-digit code the office gives them. One link opens one case, nothing else.
 *   POST /api/lab-share/open                { token, code } -> { session }  5 wrong codes in a row lock the link
 *   GET  /api/lab-share/case, /version, /files/:file     POST /api/lab-share/messages, /status
 *   (Authorization: Bearer <session>, good for 8 hours or until the office turns the link off)
 *
 * Svaraa never contacts the lab. The office sends the link itself and gives the code separately.
 * Until LAB_REAL_PATIENTS=1 (after the privacy agreements are signed) every case must be marked as a sample patient.
 * Every read and change on both sides goes to the access log.
 */
const crypto = require('node:crypto');
const { localDate } = require('../lib/time');
const { expireLabFile } = require('../store/lab-files');
const log = require('../lib/log');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STATUSES = ['to_send', 'sent', 'in_progress', 'shipped', 'received', 'done', 'cancelled'];
const CLOSED = ['done', 'cancelled'];
const AT_LAB = ['to_send', 'sent', 'in_progress']; // late when the due date passes in one of these
const LAB_CAN_SET = ['in_progress', 'shipped'];
const LAB_CAN_SET_FROM = ['to_send', 'sent', 'in_progress', 'shipped'];
const FIELDS = { patient_name: 80, lab_name: 80, lab_email: 120, lab_phone: 30, item: 60, teeth: 60, shade: 30, instructions: 2000 };
const REQUIRED = { patient_name: 'Patient name', lab_name: 'Lab name', item: 'What to make' };
const FILE_MAX = 4 * 1024 * 1024; // the Lambda takes 6 MB per request and base64 adds a third
const FILES_PER_CASE = 20;
const MESSAGES_PER_CASE = 500;
const MESSAGE_MAX = 2000;
const LINK_DAYS = 30;
const SESSION_HOURS = 8;
const MAX_TRIES = 5;

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const hmac = (key, s) => crypto.createHmac('sha256', key).update(s).digest('hex');
const same = (a, b) => { const x = Buffer.from(String(a)); const y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };

/** What the bytes really are, not what the name says. Anything a browser could run (SVG, HTML) is refused. */
function fileType(buf) {
  if (buf.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  return null;
}

function realDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

function validateCase(body) {
  const value = {}; const errors = [];
  for (const [k, max] of Object.entries(FIELDS)) {
    if (body[k] != null && typeof body[k] !== 'string') { errors.push(`${k} must be text`); continue; }
    value[k] = (body[k] || '').trim();
    if (value[k].length > max) errors.push(`${REQUIRED[k] || k.replace(/_/g, ' ')} is too long (up to ${max} characters)`);
    if (REQUIRED[k] && !value[k]) errors.push(`${REQUIRED[k]} is required`);
  }
  if (value.lab_email && !/^[^\s@,;?&]{1,64}@[^\s@,;?&]{1,190}\.[a-z]{2,}$/i.test(value.lab_email)) errors.push('Enter a valid lab email, or leave it empty');
  value.due_date = body.due_date || '';
  if (typeof value.due_date !== 'string' || (value.due_date && !realDate(value.due_date))) errors.push('Pick a valid due date');
  return errors.length ? { ok: false, errors } : { ok: true, value };
}

const fileView = (f) => ({ id: f.id, name: f.name, type: f.type, size: f.size, at: f.at, by: f.by });

function createLabApi(deps) {
  const { env, phi, officeStore, labStore: store, labFiles } = deps;
  const now = () => (deps.now ? deps.now() : new Date());
  const iso = () => now().toISOString();
  const samplesOnly = env.LAB_REAL_PATIENTS !== '1';
  const isUnread = (c) => !!c.lab_message_at && c.lab_message_at > (c.office_seen_at || '');
  const isLate = (c, today) => !!c.due_date && c.due_date < today && AT_LAB.includes(c.status);
  // Finishing a case or changing its lab clears share_id, so an old link never comes back to life.
  const linkOn = (c) => !!c.share_id && c.share_expires_at > iso() && !CLOSED.includes(c.status);

  async function todayAt(officeId) {
    return localDate(now(), (await officeStore.getById(officeId))?.timezone || 'America/New_York');
  }
  /** The case as the office sees it. The link's id stays on the server. */
  function caseView(c, today) {
    const { share_id: _s, share_expires_at, share_created_at, share_created_by, share_locked_at, lab_opened_at, office_seen_at: _o, ...rest } = c;
    return { ...rest, unread: isUnread(c), late: isLate(c, today),
      share: { on: linkOn(c), locked: linkOn(c) && !!share_locked_at, made: !!share_created_at, expires_at: share_expires_at || null, created_at: share_created_at || null, created_by: share_created_by || null, opened_at: lab_opened_at || null } };
  }
  function readBody(req) {
    try { const b = JSON.parse(req.rawBody || '{}'); return b && typeof b === 'object' && !Array.isArray(b) ? b : null; } catch { return null; }
  }
  const cleanText = (t) => { const s = typeof t === 'string' ? t.trim() : ''; return s && s.length <= MESSAGE_MAX ? s : null; };

  // ---------- Office side ----------
  async function office(req, path, user, { json, audit, parseQuery, can }) {
    if (!store) return json(501, { error: 'not_supported' });
    const denied = () => json(403, { error: 'forbidden', reason: 'role' });
    const q = parseQuery(req.path);

    if (req.method === 'GET' && (path === '/api/lab/summary' || path === '/api/lab/cases')) {
      const officeId = q.office_id || user.memberships[0]?.office_id;
      if (!officeId || !can(user, officeId, 'manage_lab')) return denied();
      const [cases, today] = [await store.listCases(officeId), await todayAt(officeId)];
      const open = cases.filter((c) => !CLOSED.includes(c.status));
      if (path === '/api/lab/summary') return json(200, { unread: cases.filter(isUnread).length, overdue: open.filter((c) => isLate(c, today)).length });
      await audit(user, 'list_lab_cases', 'office', officeId, req, officeId);
      return json(200, { samples_only: samplesOnly, cases: cases.map((c) => caseView(c, today)) });
    }

    if (req.method === 'POST' && path === '/api/lab/cases') {
      const b = readBody(req); if (!b) return json(400, { error: 'bad_json' });
      if (typeof b.office_id !== 'string' || !can(user, b.office_id, 'manage_lab')) return denied();
      if (samplesOnly && b.sample !== true) return json(400, { error: 'sample_only' });
      const v = validateCase(b);
      if (!v.ok) return json(400, { error: 'invalid', errors: v.errors });
      const c = await store.createCase(b.office_id, { ...v.value, status: 'to_send', sample: b.sample === true }, { by: user.email, at: iso() });
      await audit(user, 'create_lab_case', 'lab_case', c.id, req, b.office_id);
      return json(200, { case: caseView(c, await todayAt(b.office_id)) });
    }

    const m = /^\/api\/lab\/cases\/([^/]+)\/([^/]+)(?:\/(version|status|messages|share|files)(?:\/([^/]+)(?:\/(remove))?)?)?$/.exec(path);
    if (!m) return json(404, { error: 'not_found' });
    const [, officeId, id, sub, arg, remove] = m;
    if (!can(user, officeId, 'manage_lab')) return denied();
    const c = UUID.test(id) ? await store.getCase(officeId, id) : null;
    if (!c) return json(404, { error: 'not_found' });
    const record = (action, fileId) => audit(user, action, 'lab_case', fileId ? `${id}/${fileId}` : id, req, officeId);
    const patch = async (p) => caseView(await store.patchCase(officeId, id, { ...p, updated_at: iso() }), await todayAt(officeId));

    if (req.method === 'GET' && sub === 'version' && !arg) return json(200, { updated_at: c.updated_at });

    if (req.method === 'GET' && !sub) {
      const [files, messages] = [await store.listFiles(id), await store.listMessages(id)];
      // "Seen" up to the newest message returned here, so one that lands meanwhile stays unread.
      const newest = messages.filter((x) => x.from === 'lab').at(-1)?.at;
      if (newest && newest > (c.office_seen_at || '')) { c.office_seen_at = newest; await store.patchCase(officeId, id, { office_seen_at: newest }); }
      await record('view_lab_case');
      return json(200, { case: caseView(c, await todayAt(officeId)), files: files.map(fileView), messages, samples_only: samplesOnly });
    }

    if (req.method === 'GET' && sub === 'files' && arg && !remove) {
      const f = UUID.test(arg) ? await store.getFile(id, arg) : null;
      if (!f) return json(404, { error: 'not_found' });
      const url = labFiles?.url(f.key, now());
      if (!url) return json(503, { error: 'files_unavailable' });
      await record('view_lab_file', arg);
      return json(200, { url });
    }

    if (req.method === 'PUT' && !sub) {
      const b = readBody(req); if (!b) return json(400, { error: 'bad_json' });
      const v = validateCase(b);
      if (!v.ok) return json(400, { error: 'invalid', errors: v.errors });
      if (samplesOnly && v.value.patient_name !== c.patient_name && b.sample !== true) return json(400, { error: 'sample_only' });
      const ended = v.value.lab_name !== c.lab_name && !!c.share_id;
      const view = await patch({ ...v.value, ...(ended ? { share_id: null } : {}) });
      await record('update_lab_case');
      if (ended) await record('stop_lab_share');
      return json(200, { case: view, link_ended: ended });
    }
    if (req.method !== 'POST' || !sub) return json(405, { error: 'method_not_allowed' });

    if (sub === 'files' && arg && remove) {
      const f = UUID.test(arg) ? await store.getFile(id, arg) : null;
      if (!f) return json(404, { error: 'not_found' });
      await store.removeFile(id, arg, { by: user.email, at: iso() });
      await store.queueExpire(f.key, iso());
      if (labFiles) await expireLabFile({ labStore: store, labFiles }, f.key, now());
      await patch({});
      await record('remove_lab_file', arg);
      return json(200, { ok: true });
    }

    if (sub === 'share' && arg === 'stop' && !remove) {
      const view = await patch({ share_id: null });
      await record('stop_lab_share');
      return json(200, { case: view });
    }
    if (arg) return json(404, { error: 'not_found' });

    if (sub === 'share') {
      if (CLOSED.includes(c.status)) return json(409, { error: 'case_closed' });
      const token = crypto.randomBytes(32).toString('base64url');
      const code = String(crypto.randomInt(0, 1e6)).padStart(6, '0');
      const secret = crypto.randomBytes(32).toString('hex');
      const hash = sha(token);
      const expires = new Date(now().getTime() + LINK_DAYS * 86400000);
      await store.createShare(hash, { office_id: officeId, case_id: id, secret, code_hash: hmac(secret, `code:${code}`), created_at: iso(),
        expires_at: expires.toISOString(), ttl: Math.floor(expires.getTime() / 1000) + 30 * 86400 });
      const view = await patch({ share_id: hash, share_expires_at: expires.toISOString(), share_created_at: iso(), share_created_by: user.email, share_locked_at: null, lab_opened_at: null,
        ...(c.status === 'to_send' ? { status: 'sent' } : {}) });
      await record('share_lab_case');
      return json(200, { case: view, token, code });
    }

    const b = readBody(req); if (!b) return json(400, { error: 'bad_json' });

    if (sub === 'status') {
      if (!STATUSES.includes(b.status)) return json(400, { error: 'bad_status' });
      const view = await patch({ status: b.status, status_by: 'office', ...(CLOSED.includes(b.status) ? { share_id: null } : {}) });
      await record(`lab_status:${b.status}`);
      return json(200, { case: view });
    }

    if (sub === 'messages') {
      const text = cleanText(b.text);
      if (!text) return json(400, { error: 'bad_text' });
      if ((await store.listMessages(id)).length >= MESSAGES_PER_CASE) return json(409, { error: 'too_many_messages' });
      const message = await store.addMessage(id, { from: 'office', by: user.email, text, at: iso() });
      await patch({});
      await record('send_lab_message');
      return json(200, { message });
    }

    if (sub === 'files') {
      if (!labFiles) return json(503, { error: 'files_unavailable' });
      const name = String(b.name || '').replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069/\\]/g, ' ').trim().slice(-120);
      if (!name || typeof b.data !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(b.data)) return json(400, { error: 'bad_file' });
      const body = Buffer.from(b.data, 'base64');
      if (body.length > FILE_MAX) return json(413, { error: 'file_too_big' });
      const type = fileType(body);
      if (!type) return json(400, { error: 'bad_file_type' });
      if ((await store.listFiles(id)).length >= FILES_PER_CASE) return json(409, { error: 'too_many_files' });
      const fileId = crypto.randomUUID();
      let key;
      try { key = await labFiles.save({ officeId, caseId: id, fileId, body, type }); }
      catch (e) { log.error('lab file not saved', { office_id: officeId, error_code: e.code || e.name }); return json(502, { error: 'file_not_saved' }); }
      const f = await store.addFile(id, { id: fileId, name, type, size: body.length, key, by: user.email, at: iso() });
      await patch({});
      await record('add_lab_file', fileId);
      return json(200, { file: fileView(f) });
    }
    return json(404, { error: 'not_found' });
  }

  // ---------- Lab side (no account) ----------
  /** The case behind a link, or null when the link is unknown, replaced, turned off, expired, or the case is closed. */
  async function behindLink(hash) {
    const share = await store.getShare(hash);
    if (!share) return null;
    const c = await store.getCase(share.office_id, share.case_id);
    return c && c.share_id === hash && share.expires_at > iso() && linkOn(c) ? { share, c } : null;
  }

  async function guest(req, path, { json, header }) {
    if (!store) return json(501, { error: 'not_supported' });
    const closed = () => json(410, { error: 'link_closed' });
    const record = (hash, c, action, fileId) => phi.logAccess({ actor: `lab:${hash.slice(0, 12)}`, action, target_type: 'lab_case', target_id: fileId ? `${c.id}/${fileId}` : c.id, office_id: c.office_id,
      ip: header(req.headers, 'x-forwarded-for')?.split(',')[0] });

    if (path === '/api/lab-share/open') {
      if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' });
      const b = readBody(req);
      if (!b || typeof b.token !== 'string' || b.token.length > 100 || typeof b.code !== 'string' || !/^\d{6}$/.test(b.code)) return json(400, { error: 'bad_code' });
      const hash = sha(b.token);
      const got = await behindLink(hash);
      if (!got) return closed();
      if (got.share.tries >= MAX_TRIES) return json(423, { error: 'locked' });
      if (!(await store.claimTry(hash, got.share.tries))) return json(429, { error: 'try_again' });
      if (!same(got.share.code_hash, hmac(got.share.secret, `code:${b.code}`))) {
        const left = MAX_TRIES - got.share.tries - 1;
        if (!left) await store.patchCaseIf(got.c.office_id, got.c.id, ['share_id', hash], { share_locked_at: iso(), updated_at: iso() });
        await record(hash, got.c, 'lab_wrong_code');
        return json(left ? 401 : 423, { error: left ? 'wrong_code' : 'locked', left });
      }
      await store.clearTries(hash);
      const exp = now().getTime() + SESSION_HOURS * 3600000;
      await store.patchCaseIf(got.c.office_id, got.c.id, ['share_id', hash], { lab_opened_at: iso() });
      await record(hash, got.c, 'lab_opened_case');
      return json(200, { session: `${hash}.${exp}.${hmac(got.share.secret, `session:${hash}.${exp}`)}` });
    }

    const s = /^Bearer ([0-9a-f]{64})\.(\d{1,16})\.([0-9a-f]{64})$/.exec(header(req.headers, 'authorization') || '');
    if (!s) return json(401, { error: 'unauthorized' });
    const [, hash, exp, sig] = s;
    const got = await behindLink(hash);
    if (!got) return closed();
    if (!same(sig, hmac(got.share.secret, `session:${hash}.${exp}`)) || Number(exp) <= now().getTime()) return json(401, { error: 'unauthorized' });
    const { c } = got;
    const patch = (p) => store.patchCase(c.office_id, c.id, { ...p, updated_at: iso() });

    if (req.method === 'GET' && path === '/api/lab-share/version') return json(200, { updated_at: c.updated_at });

    if (req.method === 'GET' && path === '/api/lab-share/case') {
      const [files, messages, o] = [await store.listFiles(c.id), await store.listMessages(c.id), await officeStore.getById(c.office_id)];
      await record(hash, c, 'lab_viewed_case');
      // Only what the lab needs for the work. Staff emails stay in the office.
      return json(200, {
        office: { name: o?.name || 'Dental office' },
        case: { patient_name: c.patient_name, lab_name: c.lab_name, item: c.item, teeth: c.teeth, shade: c.shade, instructions: c.instructions, due_date: c.due_date,
          status: c.status, sample: !!c.sample, updated_at: c.updated_at },
        files: files.map(({ id, name, type, size, at }) => ({ id, name, type, size, at })),
        messages: messages.map(({ id, from, by, text, at }) => ({ id, from, text, at, ...(from === 'lab' ? { by } : {}) })), // by: the lab's name at the time
        can_set: LAB_CAN_SET_FROM.includes(c.status) ? LAB_CAN_SET.filter((x) => x !== c.status) : []
      });
    }

    const fm = /^\/api\/lab-share\/files\/([^/]+)$/.exec(path);
    if (req.method === 'GET' && fm) {
      const f = UUID.test(fm[1]) ? await store.getFile(c.id, fm[1]) : null;
      if (!f) return json(404, { error: 'not_found' });
      const url = labFiles?.url(f.key, now());
      if (!url) return json(503, { error: 'files_unavailable' });
      await record(hash, c, 'lab_viewed_file', f.id);
      return json(200, { url });
    }

    if (req.method === 'POST' && path === '/api/lab-share/messages') {
      const text = cleanText(readBody(req)?.text);
      if (!text) return json(400, { error: 'bad_text' });
      if ((await store.listMessages(c.id)).length >= MESSAGES_PER_CASE) return json(409, { error: 'too_many_messages' });
      const { id, from, at } = await store.addMessage(c.id, { from: 'lab', by: c.lab_name, text, at: iso() });
      await patch({ lab_message_at: at });
      await record(hash, c, 'lab_sent_message');
      return json(200, { message: { id, from, text, at } });
    }

    if (req.method === 'POST' && path === '/api/lab-share/status') {
      const status = readBody(req)?.status;
      if (!LAB_CAN_SET.includes(status)) return json(400, { error: 'bad_status' });
      if (!LAB_CAN_SET_FROM.includes(c.status)) return json(409, { error: 'already_back' });
      // Only if the office has not changed it since: a late click here must not undo "Finished".
      if (!(await store.patchCaseIf(c.office_id, c.id, ['status', c.status], { status, status_by: 'lab', updated_at: iso() }))) return json(409, { error: 'changed' });
      await record(hash, c, `lab_set_status:${status}`);
      return json(200, { status });
    }
    return json(404, { error: 'not_found' });
  }

  return { office, guest };
}

module.exports = { createLabApi, fileType, validateCase, FILE_MAX };
