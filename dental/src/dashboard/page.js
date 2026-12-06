/**
 * The dashboard page: one static HTML file, vanilla JS, no build step, no PHI.
 * Data arrives from /api/* only after Cognito sign-in (authorization code + PKCE).
 * Tokens live in sessionStorage (cleared when the tab closes).
 */
function dashboardPage(cfg) {
  const config = JSON.stringify(cfg).replace(/</g, '\\u003c');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Svaraa · Calls</title>
<style>
  :root { --bg:#f6f7f9; --card:#fff; --ink:#111827; --muted:#6b7280; --line:#e5e7eb; --brand:#0f766e; --brand-soft:#ccfbf1;
          --amber:#b45309; --amber-soft:#fef3c7; --red:#b91c1c; --red-soft:#fee2e2; --blue:#1d4ed8; --blue-soft:#dbeafe; --gray-soft:#f3f4f6; }
  * { box-sizing: border-box; }
  body { margin:0; font:14px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color:var(--ink); background:var(--bg); }
  header { display:flex; align-items:center; gap:16px; padding:12px 24px; background:var(--card); border-bottom:1px solid var(--line); position:sticky; top:0; z-index:5; }
  .logo { font-weight:700; font-size:16px; color:var(--brand); }
  header select { font:inherit; padding:6px 10px; border:1px solid var(--line); border-radius:8px; background:#fff; }
  header .spacer { flex:1; }
  header .who { color:var(--muted); font-size:13px; }
  button { font:inherit; cursor:pointer; border:1px solid var(--line); background:#fff; border-radius:8px; padding:6px 12px; }
  button:hover { border-color:#cbd5e1; }
  button.primary { background:var(--brand); color:#fff; border-color:var(--brand); }
  main { max-width:1200px; margin:0 auto; padding:20px 24px 48px; }
  .stats { display:grid; grid-template-columns:repeat(4, minmax(0,1fr)); gap:12px; margin-bottom:16px; }
  .stat { background:var(--card); border:1px solid var(--line); border-radius:12px; padding:14px 16px; }
  .stat .n { font-size:24px; font-weight:700; }
  .stat .l { color:var(--muted); font-size:12px; text-transform:uppercase; letter-spacing:.04em; }
  .filters { display:flex; gap:8px; margin-bottom:12px; flex-wrap:wrap; }
  .chip { border-radius:999px; padding:6px 14px; }
  .chip[aria-pressed="true"] { background:var(--ink); color:#fff; border-color:var(--ink); }
  .card { background:var(--card); border:1px solid var(--line); border-radius:12px; overflow:hidden; }
  table { width:100%; border-collapse:collapse; }
  th { text-align:left; font-size:12px; color:var(--muted); font-weight:600; padding:10px 14px; border-bottom:1px solid var(--line); background:#fafafa; }
  td { padding:12px 14px; border-bottom:1px solid var(--line); vertical-align:top; }
  tr.row { cursor:pointer; }
  tr.row:hover td { background:#fafcfc; }
  tr.row.active td { background:#f0fdfa; }
  .caller { font-weight:600; }
  .sub { color:var(--muted); font-size:12px; }
  td .sub { white-space:nowrap; }
  .loc { display:block; color:var(--muted); font-size:12px; margin-top:2px; }
  .summary { color:#374151; max-width:380px; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden; }
  .badge { display:inline-block; padding:2px 10px; border-radius:999px; font-size:12px; font-weight:600; white-space:nowrap; }
  .b-open { background:var(--amber-soft); color:var(--amber); }
  .b-booked { background:var(--brand-soft); color:var(--brand); }
  .b-called_back { background:var(--blue-soft); color:var(--blue); }
  .b-closed, .b-none { background:var(--gray-soft); color:var(--muted); }
  .b-urgent { background:var(--red-soft); color:var(--red); margin-left:6px; }
  .empty { padding:48px; text-align:center; color:var(--muted); }
  .more { padding:12px; text-align:center; }
  aside { position:fixed; top:0; right:0; bottom:0; width:min(520px, 100%); background:var(--card); border-left:1px solid var(--line);
          box-shadow:-8px 0 24px rgba(0,0,0,.06); transform:translateX(100%); transition:transform .18s ease; z-index:10; display:flex; flex-direction:column; }
  aside.open { transform:none; }
  aside .head { padding:16px 20px; border-bottom:1px solid var(--line); display:flex; gap:12px; align-items:flex-start; }
  aside .head h2 { margin:0; font-size:18px; }
  aside .body { padding:16px 20px; overflow:auto; flex:1; }
  aside .actions { display:flex; gap:8px; flex-wrap:wrap; padding:12px 20px; border-top:1px solid var(--line); }
  dl { display:grid; grid-template-columns:130px 1fr; gap:6px 12px; margin:0 0 16px; }
  dt { color:var(--muted); }
  dd { margin:0; }
  h3 { font-size:13px; text-transform:uppercase; letter-spacing:.04em; color:var(--muted); margin:20px 0 8px; }
  .box { border:1px solid var(--line); border-radius:10px; padding:12px; margin-bottom:8px; }
  pre.transcript { white-space:pre-wrap; font-family:inherit; font-size:13px; line-height:1.5; background:#fafafa; border:1px solid var(--line); border-radius:10px; padding:12px; max-height:360px; overflow:auto; }
  .notice { margin:80px auto; max-width:420px; text-align:center; color:var(--muted); }
  .tabs { display:flex; gap:4px; }
  .tabs button { border:none; background:none; padding:6px 10px; color:var(--muted); border-radius:8px; }
  .tabs button[aria-pressed="true"] { color:var(--ink); background:var(--gray-soft); font-weight:600; }
  .stats.wide { grid-template-columns:repeat(4, minmax(0,1fr)); }
  .stat .h { color:var(--muted); font-size:12px; margin-top:2px; }
  .grid2 { display:grid; grid-template-columns:2fr 1fr; gap:12px; margin-bottom:16px; }
  .card h4 { margin:0; padding:12px 14px; font-size:13px; border-bottom:1px solid var(--line); }
  .bars { display:flex; align-items:flex-end; gap:3px; height:160px; padding:14px; }
  .bars .b { flex:1; background:var(--brand); border-radius:3px 3px 0 0; min-height:2px; opacity:.85; }
  .bars .b:hover { opacity:1; }
  .axis { display:flex; justify-content:space-between; padding:0 14px 10px; color:var(--muted); font-size:11px; }
  td.num, th.num { text-align:right; font-variant-numeric:tabular-nums; }
  .note { color:var(--muted); font-size:12px; margin:8px 0 0; }
  .form { max-width:820px; }
  .form .card { padding:16px 18px 6px; margin-bottom:14px; overflow:visible; }
  .form h4 { margin:0 0 10px; padding:0; border:0; font-size:14px; }
  .field { display:grid; grid-template-columns:200px 1fr; gap:6px 16px; align-items:start; margin-bottom:12px; }
  .field > label { padding-top:7px; font-weight:600; font-size:13px; }
  .field .hint { color:var(--muted); font-size:12px; margin-top:4px; }
  .form input[type=text], .form input[type=tel], .form select, .form textarea { width:100%; font:inherit; padding:7px 10px; border:1px solid var(--line); border-radius:8px; background:#fff; }
  .form textarea { min-height:72px; resize:vertical; }
  .form textarea.tall { min-height:140px; }
  .hours { display:grid; grid-template-columns:90px 90px 1fr 1fr; gap:6px 10px; align-items:center; }
  .hours input[type=time] { font:inherit; padding:5px 8px; border:1px solid var(--line); border-radius:8px; }
  .savebar { position:sticky; bottom:0; display:flex; gap:12px; align-items:center; padding:12px 0; background:var(--bg); }
  .ok { color:var(--brand); } .err { color:var(--red); white-space:pre-line; }
  .meter { font-size:12px; color:var(--muted); }
  .meter.over { color:var(--amber); font-weight:600; }
  @media (max-width: 900px) { header { flex-wrap:wrap; gap:8px 12px; padding:10px 12px; } header .who { display:none; } .tabs { order:5; width:100%; overflow-x:auto; } }
  @media (max-width: 760px) { .field { grid-template-columns:1fr; } .hours { grid-template-columns:70px 70px 1fr 1fr; } }
  @media (max-width: 760px) { .stats, .stats.wide { grid-template-columns:repeat(2, 1fr); } .grid2 { grid-template-columns:1fr; } .hide-sm { display:none; } main { padding:12px; } }
</style>
</head>
<body>
<header>
  <div class="logo">Svaraa</div>
  <nav class="tabs" id="tabs" hidden><button data-view="calls" aria-pressed="true">Calls</button><button data-view="settings" aria-pressed="false">Office settings</button><button data-view="admin" aria-pressed="false">Usage &amp; cost</button></nav>
  <select id="office" aria-label="Office"></select>
  <div class="spacer"></div>
  <span class="who" id="who"></span>
  <button id="signout">Sign out</button>
</header>
<main id="main">
  <div class="notice" id="notice">Signing you in…</div>
  <div id="app" hidden>
    <div class="stats">
      <div class="stat"><div class="n" id="s-open">–</div><div class="l">Needs follow-up</div></div>
      <div class="stat"><div class="n" id="s-today">–</div><div class="l">Calls today</div></div>
      <div class="stat"><div class="n" id="s-booked">–</div><div class="l">Booked</div></div>
      <div class="stat"><div class="n" id="s-urgent">–</div><div class="l">Urgent (open)</div></div>
    </div>
    <div class="filters" id="filters">
      <button class="chip" data-status="open" aria-pressed="true">Needs follow-up</button>
      <button class="chip" data-status="" aria-pressed="false">All calls</button>
      <button class="chip" data-status="booked" aria-pressed="false">Booked</button>
      <button class="chip" data-status="called_back" aria-pressed="false">Called back</button>
      <button class="chip" data-status="closed" aria-pressed="false">Closed</button>
    </div>
    <div class="card">
      <table>
        <thead><tr><th>When</th><th>Caller</th><th>Reason</th><th class="hide-sm">Summary</th><th>Status</th></tr></thead>
        <tbody id="rows"></tbody>
      </table>
      <div class="empty" id="empty" hidden>Nothing here. New calls show up automatically.</div>
      <div class="more" id="more" hidden><button id="loadmore">Load older calls</button></div>
    </div>
  </div>
  <div id="admin" hidden>
    <div class="filters" id="range">
      <button class="chip" data-days="1" aria-pressed="false">Today</button>
      <button class="chip" data-days="7" aria-pressed="false">7 days</button>
      <button class="chip" data-days="30" aria-pressed="true">30 days</button>
      <button class="chip" data-days="90" aria-pressed="false">90 days</button>
    </div>
    <div class="stats wide" id="a-stats"></div>
    <div class="grid2">
      <div class="card"><h4 id="a-chart-title">Calls per day</h4><div class="bars" id="a-bars"></div><div class="axis" id="a-axis"></div></div>
      <div class="card"><h4>Retell cost by component</h4><table><tbody id="a-products"></tbody></table></div>
    </div>
    <div class="card" style="margin-bottom:16px"><h4>By office</h4>
      <table><thead><tr><th>Office</th><th class="num">Calls</th><th class="num">Minutes</th><th class="num">Cost</th><th class="num hide-sm">Tokens</th><th class="num hide-sm">Follow-ups</th><th class="num hide-sm">Urgent</th></tr></thead><tbody id="a-offices"></tbody></table>
    </div>
    <div class="card"><h4>Calls</h4>
      <table><thead><tr><th>When</th><th>Office</th><th class="num">Length</th><th class="num">Cost</th><th class="num hide-sm">Tokens</th><th class="num hide-sm">Latency p50</th><th class="hide-sm">Intent</th><th class="hide-sm">Ended by</th></tr></thead><tbody id="a-calls"></tbody></table>
      <div class="empty" id="a-empty" hidden>No calls in this range.</div>
    </div>
    <p class="note" id="a-note">Cost is what Retell bills per call (voice, LLM, transcription). Twilio minutes and AWS aren't included. No patient details are shown on this page.</p>
  </div>
  <div id="settings" class="form" hidden>
    <div class="filters"><select id="s-office" aria-label="Office to edit"></select><span class="sub" id="s-mode"></span></div>
    <p class="note" style="margin:0 0 14px">This is what the AI receptionist knows about the office. Saved changes are used on the very next call.</p>
    <div class="card"><h4>Basics</h4>
      <div class="field"><label for="f-ai_name">Assistant name</label><div><input type="text" id="f-ai_name" maxlength="40"></div></div>
      <div class="field"><label for="f-address">Address</label><div><input type="text" id="f-address" maxlength="200"></div></div>
      <div class="field"><label for="f-timezone">Time zone</label><div><select id="f-timezone"></select></div></div>
      <div class="field"><label for="f-default_language">Main language</label><div><select id="f-default_language"><option value="en">English (switches to Spanish if the caller does)</option><option value="es">Spanish</option></select></div></div>
      <div class="field"><label for="f-recording_enabled">Record calls</label><div><label><input type="checkbox" id="f-recording_enabled"> Record and transcribe calls</label><div class="hint">When on, the greeting says "This call may be recorded." California requires that notice.</div></div></div>
    </div>
    <div class="card"><h4>Hours</h4><div class="hours" id="f-hours"></div><p class="hint note">The assistant uses these to say whether the office is open right now.</p></div>
    <div class="card"><h4>Team and services</h4>
      <div class="field"><label for="f-providers">Providers</label><div><textarea id="f-providers"></textarea><div class="hint">One per line, e.g. "Dr. Lee (general dentist)".</div></div></div>
      <div class="field"><label for="f-services">Services</label><div><textarea id="f-services" class="tall"></textarea><div class="hint">One per line.</div></div></div>
    </div>
    <div class="card"><h4>Insurance and payment</h4>
      <div class="field"><label for="f-accepted_insurance">In-network insurance</label><div><textarea id="f-accepted_insurance" class="tall"></textarea><div class="hint">One carrier per line, e.g. "Delta Dental PPO". Anything not listed gets the "out of network, the team can check" answer.</div></div></div>
      <div class="field"><label for="f-insurance_notes">Insurance notes</label><div><textarea id="f-insurance_notes"></textarea><div class="hint">E.g. Medicaid / Denti-Cal policy.</div></div></div>
      <div class="field"><label for="f-payment_options">Payment and financing</label><div><textarea id="f-payment_options"></textarea></div></div>
    </div>
    <div class="card"><h4>Offers and policies</h4>
      <div class="field"><label for="f-new_patient_offer">New patient offer</label><div><textarea id="f-new_patient_offer"></textarea><div class="hint">Mentioned once after a new patient's request. Prices are quoted only if written here.</div></div></div>
      <div class="field"><label for="f-cancellation_policy">Cancellation policy</label><div><textarea id="f-cancellation_policy"></textarea></div></div>
      <div class="field"><label for="f-parking_notes">Parking and directions</label><div><textarea id="f-parking_notes"></textarea></div></div>
    </div>
    <div class="card"><h4>Emergencies</h4>
      <div class="field"><label for="f-emergency_policy">Emergency policy</label><div><textarea id="f-emergency_policy"></textarea></div></div>
      <div class="field"><label for="f-oncall">On-call dentist</label><div><label><input type="checkbox" id="f-oncall"> Transfer urgent callers to an on-call number</label><input type="tel" id="f-oncall_number" placeholder="On-call phone number" style="margin-top:6px"></div></div>
      <div class="field"><label for="f-approved_first_aid">Approved first-aid lines</label><div><textarea id="f-approved_first_aid"></textarea><div class="hint">One per line. Read to callers word for word, so the dentist must approve each line. Leave empty for none.</div></div></div>
    </div>
    <div class="card"><h4>FAQ</h4>
      <div class="field"><label for="f-faq">Anything else callers ask</label><div><textarea id="f-faq" class="tall" maxlength="3000"></textarea><div class="hint">Specials, languages spoken, sedation, kids' age, etc. Short sentences work best.</div></div></div>
    </div>
    <div class="savebar"><button class="primary" id="s-save">Save changes</button><span id="s-status"></span><span class="spacer" style="flex:1"></span><span class="meter" id="s-meter"></span></div>
  </div>
</main>
<aside id="panel" aria-hidden="true">
  <div class="head"><div style="flex:1"><h2 id="p-title"></h2><div class="sub" id="p-sub"></div></div><button id="p-close" aria-label="Close">✕</button></div>
  <div class="body" id="p-body"></div>
  <div class="actions" id="p-actions"></div>
</aside>
<script>
(() => {
  const CFG = ${config};
  const DEV = !CFG.clientId && ['localhost', '127.0.0.1'].includes(location.hostname);
  const STATUS_LABEL = { open: 'Needs follow-up', booked: 'Booked', called_back: 'Called back', closed: 'Closed', none: 'No action needed' };
  const ss = sessionStorage;
  const $ = (id) => document.getElementById(id);
  const el = (tag, props = {}, ...kids) => { const n = document.createElement(tag); Object.assign(n, props); for (const k of kids) if (k != null) n.append(k); return n; };
  let state = { offices: [], office: '', status: 'open', calls: [], openId: null, view: 'calls', days: 30, isAdmin: false, editable: [], settingsId: '' };

  // ---------- Auth (Cognito hosted sign-in, code + PKCE) ----------
  const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '');
  const rand = () => b64url(crypto.getRandomValues(new Uint8Array(32)));
  async function login() {
    const verifier = rand(); const st = rand();
    ss.setItem('pkce', verifier); ss.setItem('oauth_state', st);
    if (location.hash) ss.setItem('after_login', location.hash);
    const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
    const q = new URLSearchParams({ response_type: 'code', client_id: CFG.clientId, redirect_uri: CFG.redirectUri,
      scope: 'openid email', code_challenge_method: 'S256', code_challenge: challenge, state: st });
    location.assign(CFG.cognitoDomain + '/oauth2/authorize?' + q);
  }
  async function tokenRequest(params) {
    const res = await fetch(CFG.cognitoDomain + '/oauth2/token', { method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: CFG.clientId, ...params }) });
    if (!res.ok) throw new Error('token ' + res.status);
    const t = await res.json();
    ss.setItem('at', t.access_token); ss.setItem('exp', String(Date.now() + (t.expires_in - 60) * 1000));
    if (t.refresh_token) ss.setItem('rt', t.refresh_token);
  }
  async function accessToken() {
    if (DEV) return 'dev';
    const u = new URL(location.href);
    if (u.searchParams.get('code')) {
      if (u.searchParams.get('state') !== ss.getItem('oauth_state')) throw new Error('state mismatch');
      await tokenRequest({ grant_type: 'authorization_code', code: u.searchParams.get('code'), redirect_uri: CFG.redirectUri, code_verifier: ss.getItem('pkce') });
      history.replaceState(null, '', u.pathname + (ss.getItem('after_login') || ''));
      ss.removeItem('pkce'); ss.removeItem('oauth_state'); ss.removeItem('after_login');
    }
    if (ss.getItem('at') && Number(ss.getItem('exp')) > Date.now()) return ss.getItem('at');
    if (ss.getItem('rt')) { try { await tokenRequest({ grant_type: 'refresh_token', refresh_token: ss.getItem('rt') }); return ss.getItem('at'); } catch {} }
    await login(); return new Promise(() => {});
  }
  function signOut() {
    ss.clear();
    if (DEV) return location.reload();
    location.assign(CFG.cognitoDomain + '/logout?' + new URLSearchParams({ client_id: CFG.clientId, logout_uri: CFG.redirectUri }));
  }
  async function api(path, opts = {}) {
    const res = await fetch(path, { ...opts, headers: { ...(opts.headers || {}), authorization: 'Bearer ' + await accessToken(), 'content-type': 'application/json' } });
    if (res.status === 401) { ss.removeItem('at'); ss.removeItem('exp'); await login(); }
    if (!res.ok) throw new Error(path + ' ' + res.status);
    return res.json();
  }

  // ---------- Formatting ----------
  const fmtPhone = (p) => { const d = String(p || '').replace(/\\D/g, '').replace(/^1(?=\\d{10}$)/, ''); return d.length === 10 ? '(' + d.slice(0,3) + ') ' + d.slice(3,6) + '-' + d.slice(6) : (p || ''); };
  const fmtWhen = (iso) => { if (!iso) return ''; const d = new Date(iso); const today = new Date().toDateString() === d.toDateString();
    return today ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : d.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); };
  const badge = (s) => el('span', { className: 'badge b-' + (s || 'none'), textContent: STATUS_LABEL[s || 'none'] });
  const officeName = (id) => (state.offices.find((o) => o.id === id) || {}).name || '';
  const callerName = (c) => c.caller_name || (c.from_number ? fmtPhone(c.from_number) : 'Unknown caller');
  const reasonText = (c) => c.reason || ({ emergency: 'Urgent', new_patient: 'New patient', insurance: 'Insurance question' }[c.intent]) || (c.outcome === 'abandoned' ? 'Hung up' : 'General question');

  // ---------- List ----------
  async function loadCalls(append = false) {
    const q = new URLSearchParams({ limit: '50' });
    if (state.office) q.set('office_id', state.office);
    if (state.status) q.set('status', state.status);
    if (append && state.calls.length) q.set('before', state.calls[state.calls.length - 1].started_at);
    const { calls } = await api('/api/calls?' + q);
    state.calls = append ? state.calls.concat(calls) : calls;
    $('more').hidden = calls.length < 50;
    renderRows();
  }
  function renderRows() {
    const tb = $('rows'); tb.replaceChildren();
    $('empty').hidden = state.calls.length > 0;
    for (const c of state.calls) {
      const statusCell = el('td', {}, badge(c.follow_up_status));
      if (c.emergency_tier && c.follow_up_status === 'open') statusCell.append(el('span', { className: 'badge b-urgent', textContent: 'Urgent' }));
      const tr = el('tr', { className: 'row' + (state.openId === c.id ? ' active' : '') },
        el('td', {}, el('div', { textContent: fmtWhen(c.started_at) }), el('div', { className: 'sub', textContent: c.duration_seconds ? Math.round(c.duration_seconds / 60) + ' min' : '' })),
        el('td', {}, el('div', { className: 'caller', textContent: callerName(c) }), el('div', { className: 'sub', textContent: c.caller_name ? fmtPhone(c.from_number) : '' })),
        el('td', {}, reasonText(c), !state.office && state.offices.length > 1 ? el('span', { className: 'loc', textContent: officeName(c.office_id) }) : null),
        el('td', { className: 'hide-sm' }, el('div', { className: 'summary', textContent: c.summary || '' })),
        statusCell);
      tr.onclick = () => openCall(c.id);
      tb.append(tr);
    }
  }
  async function loadStats() {
    const base = state.office ? '&office_id=' + state.office : '';
    const [open, all] = await Promise.all([api('/api/calls?status=open&limit=200' + base), api('/api/calls?limit=200' + base)]);
    const today = new Date().toDateString();
    $('s-open').textContent = open.calls.length;
    $('s-urgent').textContent = open.calls.filter((c) => c.emergency_tier).length;
    $('s-today').textContent = all.calls.filter((c) => c.started_at && new Date(c.started_at).toDateString() === today).length;
    $('s-booked').textContent = all.calls.filter((c) => c.follow_up_status === 'booked').length;
  }

  // ---------- Detail panel ----------
  async function openCall(id) {
    state.openId = id; renderRows();
    location.hash = 'call=' + id;
    const { call, requests, messages } = await api('/api/calls/' + id);
    $('p-title').textContent = callerName(call);
    $('p-sub').textContent = [fmtWhen(call.started_at), call.caller_name ? fmtPhone(call.from_number) : ''].filter(Boolean).join(' · ');
    const body = $('p-body'); body.replaceChildren();
    const dl = el('dl');
    const row = (k, v) => { if (v == null || v === '') return; dl.append(el('dt', { textContent: k }), el('dd', {}, v)); };
    row('Status', badge(call.follow_up_status));
    row('Reason', reasonText(call));
    if (state.offices.length > 1) row('Location', officeName(call.office_id));
    if (call.emergency_tier) row('Urgency', el('span', { className: 'badge b-urgent', textContent: 'Tier ' + call.emergency_tier }));
    row('Call back', call.from_number ? el('a', { href: 'tel:' + call.from_number, textContent: fmtPhone(call.from_number) }) : null);
    row('Language', call.language === 'es' ? 'Spanish' : null);
    if (call.follow_up_at && call.follow_up_status !== 'open') row('Updated', fmtWhen(call.follow_up_at));
    body.append(dl);
    if (call.summary) body.append(el('h3', { textContent: 'Summary' }), el('p', { textContent: call.summary }));
    if (requests.length) {
      body.append(el('h3', { textContent: 'Appointment request' }));
      for (const r of requests) {
        const b = el('dl', { className: 'box' });
        const add = (k, v) => { if (v) b.append(el('dt', { textContent: k }), el('dd', { textContent: v })); };
        add('Patient', [r.patient_name, r.is_new_patient === true ? '(new patient)' : r.is_new_patient === false ? '(existing)' : ''].filter(Boolean).join(' '));
        add('Call back at', fmtPhone(r.callback_number));
        add('Visit', r.reason || r.appointment_kind?.replace(/_/g, ' '));
        add('Prefers', (r.preferred_times || []).join('; '));
        add('Insurance', r.insurance_carrier);
        add('Booked for', r.start_time ? fmtWhen(r.start_time) : '');
        add('AI status', { requested: 'Request taken (not on the schedule yet)', pending: 'Sent to schedule, awaiting confirmation', confirmed: 'On the schedule', failed: 'Schedule rejected it' }[r.status] || r.status);
        body.append(b);
      }
    }
    if (messages.length) {
      body.append(el('h3', { textContent: 'Messages' }));
      for (const m of messages) body.append(el('div', { className: 'box' },
        el('div', { className: 'caller', textContent: (m.reason || '').replace(/_/g, ' ') + (m.urgency !== 'normal' ? ' · ' + m.urgency : '') }),
        el('div', { textContent: m.note || '' }),
        el('div', { className: 'sub', textContent: [m.caller_name, fmtPhone(m.callback_number)].filter(Boolean).join(' · ') })));
    }
    if (call.transcript) body.append(el('h3', { textContent: 'Transcript' }), el('pre', { className: 'transcript', textContent: call.transcript }));

    const acts = $('p-actions'); acts.replaceChildren();
    const act = (status, label, primary) => { const b = el('button', { textContent: label, className: primary ? 'primary' : '' }); b.onclick = () => setStatus(id, status); acts.append(b); };
    if (call.follow_up_status !== 'booked') act('booked', 'Mark booked', true);
    if (call.follow_up_status !== 'called_back') act('called_back', 'Mark called back', call.follow_up_status === 'booked');
    if (call.follow_up_status !== 'closed') act('closed', 'Close, no action needed');
    if (['booked', 'called_back', 'closed'].includes(call.follow_up_status)) act('open', 'Reopen');
    $('panel').classList.add('open'); $('panel').setAttribute('aria-hidden', 'false');
  }
  function closePanel() {
    state.openId = null; $('panel').classList.remove('open'); $('panel').setAttribute('aria-hidden', 'true');
    history.replaceState(null, '', location.pathname); renderRows();
  }
  async function setStatus(id, status) {
    await api('/api/calls/' + id + '/follow-up', { method: 'POST', body: JSON.stringify({ status }) });
    await Promise.all([loadCalls(), loadStats()]);
    await openCall(id);
  }

  // ---------- Admin: usage & cost (Svaraa staff only, PHI-free) ----------
  const money = (v) => v == null ? '–' : '$' + (v < 1 && v > 0 ? v.toFixed(3) : v.toFixed(2));
  const num = (v) => v == null ? '–' : Number(v).toLocaleString();
  const mmss = (s) => s == null ? '–' : Math.floor(s / 60) + ':' + String(Math.round(s % 60)).padStart(2, '0');
  const PRODUCT = { retell_voice_engine: 'Voice engine', platform_tts: 'Text-to-speech', elevenlabs_tts: 'Voice (ElevenLabs)', retell_platform: 'Retell platform',
    gpt_4_1: 'LLM (GPT-4.1)', gpt_6_1_terra: 'LLM (GPT 6.1 Terra)', 'gpt-6.1-terra': 'LLM (GPT 6.1 Terra)', 'gpt-4.1': 'LLM (GPT-4.1)', gpt_4_1_mini: 'LLM (GPT-4.1 mini)', llm_token_surcharge: 'LLM long-prompt surcharge' };
  const ENDED = { user_hangup: 'Caller', agent_hangup: 'Agent', call_transfer: 'Transferred', inactivity: 'Silence', error_llm_websocket_open: 'Error' };
  async function loadAdmin() {
    if (!$('a-stats').children.length) $('a-stats').replaceChildren(el('div', { className: 'sub', textContent: 'Loading usage…' }));
    let u;
    try { u = await api('/api/admin/usage?days=' + state.days); }
    catch (e) { $('a-stats').replaceChildren(el('div', { className: 'sub', textContent: 'Could not load usage. Reload the page to try again. (' + e.message + ')' })); throw e; }
    const t = u.totals;
    const stat = (n, l, h) => el('div', { className: 'stat' }, el('div', { className: 'n', textContent: n }), el('div', { className: 'l', textContent: l }), h ? el('div', { className: 'h', textContent: h }) : null);
    $('a-stats').replaceChildren(
      stat(num(t.calls), 'Calls', t.avg_duration_seconds ? 'avg ' + mmss(t.avg_duration_seconds) : ''),
      stat(num(t.minutes), 'Minutes'),
      stat(money(t.cost_usd), 'Retell cost', t.calls_with_cost < t.calls ? (t.calls - t.calls_with_cost) + ' calls not priced yet' : ''),
      stat(money(t.cost_per_call_usd), 'Cost per call', t.cost_per_minute_usd != null ? money(t.cost_per_minute_usd) + ' / min' : ''),
      stat(num(t.llm_tokens), 'LLM tokens', t.avg_tokens_per_call != null ? num(t.avg_tokens_per_call) + ' / call' : ''),
      stat(t.latency_p50_ms != null ? (t.latency_p50_ms / 1000).toFixed(2) + 's' : '–', 'Response latency', 'median p50'),
      stat(num(u.by_office.length), 'Offices with calls'),
      stat(num(u.outcomes.abandoned || 0), 'Early hang-ups', 'caller left before talking'));
    // Calls per day (bars), cost in the tooltip.
    const max = Math.max(1, ...u.by_day.map((d) => d.calls));
    $('a-bars').replaceChildren(...u.by_day.map((d) => el('div', { className: 'b', title: d.date + ': ' + d.calls + ' calls, ' + d.minutes + ' min, ' + money(d.cost_usd), style: 'height:' + Math.max(2, d.calls / max * 100) + '%' })));
    $('a-axis').replaceChildren(el('span', { textContent: u.by_day[0]?.date || '' }), el('span', { textContent: u.by_day.length > 1 ? u.by_day[u.by_day.length - 1].date : '' }));
    $('a-products').replaceChildren(...(u.by_product.length ? u.by_product.map((p) => el('tr', {}, el('td', { textContent: PRODUCT[p.product] || p.product.replace(/_/g, ' ') }), el('td', { className: 'num', textContent: money(p.cost_usd) })))
      : [el('tr', {}, el('td', { className: 'sub', textContent: 'No priced calls yet' }))]));
    $('a-offices').replaceChildren(...u.by_office.map((o) => el('tr', {}, el('td', { textContent: o.name }), el('td', { className: 'num', textContent: num(o.calls) }),
      el('td', { className: 'num', textContent: num(o.minutes) }), el('td', { className: 'num', textContent: money(o.cost_usd) }),
      el('td', { className: 'num hide-sm', textContent: num(o.llm_tokens) }), el('td', { className: 'num hide-sm', textContent: num(o.follow_ups) }), el('td', { className: 'num hide-sm', textContent: num(o.urgent) }))));
    $('a-empty').hidden = u.calls.length > 0;
    $('a-calls').replaceChildren(...u.calls.map((c) => el('tr', {}, el('td', { textContent: fmtWhen(c.started_at) }), el('td', { textContent: c.office }),
      el('td', { className: 'num', textContent: mmss(c.duration_seconds) }), el('td', { className: 'num', textContent: money(c.cost_usd) }),
      el('td', { className: 'num hide-sm', textContent: num(c.llm_tokens) }), el('td', { className: 'num hide-sm', textContent: c.latency_p50_ms != null ? c.latency_p50_ms + ' ms' : '–' }),
      el('td', { className: 'hide-sm', textContent: (c.intent || '').replace(/_/g, ' ') }), el('td', { className: 'hide-sm', textContent: ENDED[c.disconnection_reason] || (c.disconnection_reason || '').replace(/_/g, ' ') }))));
  }
  // ---------- Office settings (owners + Svaraa admins; no PHI) ----------
  const TEXTS = ['ai_name', 'address', 'insurance_notes', 'new_patient_offer', 'payment_options', 'cancellation_policy', 'parking_notes', 'emergency_policy', 'faq'];
  const LISTS = ['providers', 'services', 'accepted_insurance', 'approved_first_aid'];
  const DAYS = [['mon', 'Monday'], ['tue', 'Tuesday'], ['wed', 'Wednesday'], ['thu', 'Thursday'], ['fri', 'Friday'], ['sat', 'Saturday'], ['sun', 'Sunday']];
  const TZS = ['America/Los_Angeles', 'America/Denver', 'America/Phoenix', 'America/Chicago', 'America/New_York', 'America/Anchorage', 'Pacific/Honolulu'];
  let dirty = false;
  function showMeter(tokens, budget) {
    const m = $('s-meter'); m.textContent = 'Office details: ~' + tokens + ' tokens' + (tokens > budget ? ' (over ~' + budget + ': calls may cost more; trim the FAQ)' : '');
    m.className = 'meter' + (tokens > budget ? ' over' : '');
  }
  function fillSettings(s) {
    $('s-mode').textContent = s.booking_mode === 'live' ? 'Booking: live schedule' : 'Booking: requests (team confirms)';
    for (const k of TEXTS) $('f-' + k).value = s.dental[k] || '';
    for (const k of LISTS) $('f-' + k).value = (s.dental[k] || []).join('\\n');
    const tz = $('f-timezone'); tz.replaceChildren(...[...new Set([s.timezone, ...TZS])].filter(Boolean).map((z) => el('option', { value: z, textContent: z.replace('America/', '').replace('Pacific/', '').replace(/_/g, ' ') })));
    tz.value = s.timezone;
    $('f-default_language').value = s.dental.default_language || 'en';
    $('f-recording_enabled').checked = s.dental.recording_enabled !== false;
    $('f-oncall').checked = !!s.dental.on_call.enabled; $('f-oncall_number').value = s.dental.on_call.transfer_number || '';
    const h = $('f-hours'); h.replaceChildren();
    for (const [k, label] of DAYS) {
      const d = s.business_hours[k] || { closed: true }; const closed = !!d.closed || !d.start;
      const open = el('input', { type: 'checkbox', checked: !closed, id: 'h-open-' + k });
      const start = el('input', { type: 'time', value: d.start || '08:00', id: 'h-start-' + k, disabled: closed });
      const end = el('input', { type: 'time', value: d.end || '17:00', id: 'h-end-' + k, disabled: closed });
      open.onchange = () => { start.disabled = end.disabled = !open.checked; };
      h.append(el('div', { textContent: label }), el('label', {}, open, ' Open'), start, end);
    }
    showMeter(s.estimated_tokens, s.token_budget);
    dirty = false; $('s-status').textContent = '';
  }
  function readSettings() {
    const dental = {};
    for (const k of TEXTS) dental[k] = $('f-' + k).value;
    for (const k of LISTS) dental[k] = $('f-' + k).value.split('\\n').map((x) => x.trim()).filter(Boolean);
    dental.default_language = $('f-default_language').value;
    dental.recording_enabled = $('f-recording_enabled').checked;
    dental.on_call = { enabled: $('f-oncall').checked, transfer_number: $('f-oncall_number').value.trim() };
    const business_hours = {};
    for (const [k] of DAYS) business_hours[k] = $('h-open-' + k).checked ? { start: $('h-start-' + k).value, end: $('h-end-' + k).value } : { closed: true };
    return { timezone: $('f-timezone').value, business_hours, dental };
  }
  async function loadSettings() {
    if (!state.settingsId) return;
    $('s-status').textContent = 'Loading…'; $('s-status').className = '';
    fillSettings(await api('/api/offices/' + state.settingsId + '/settings'));
  }
  async function saveSettings() {
    const st = $('s-status'); st.className = ''; st.textContent = 'Saving…';
    const res = await fetch('/api/offices/' + state.settingsId + '/settings', { method: 'PUT', body: JSON.stringify(readSettings()),
      headers: { authorization: 'Bearer ' + await accessToken(), 'content-type': 'application/json' } });
    const body = await res.json().catch(() => ({}));
    if (res.ok) { fillSettings(body); st.className = 'ok'; st.textContent = 'Saved. The next call uses these details.'; }
    else { st.className = 'err'; st.textContent = res.status === 400 && body.errors ? 'Please fix:\\n• ' + body.errors.join('\\n• ') : 'Could not save (' + res.status + '). Try again.'; }
  }

  function setView(v) {
    if (state.view === 'settings' && v !== 'settings' && dirty && !confirmLeave()) return;
    state.view = v;
    for (const b of $('tabs').children) b.setAttribute('aria-pressed', String(b.dataset.view === v));
    $('app').hidden = v !== 'calls'; $('admin').hidden = v !== 'admin'; $('settings').hidden = v !== 'settings';
    $('office').style.visibility = v === 'calls' ? '' : 'hidden';
    if (v === 'admin') loadAdmin().catch(() => {});
    if (v === 'settings') loadSettings().catch((e) => { $('s-status').className = 'err'; $('s-status').textContent = 'Could not load settings (' + e.message + ')'; });
  }
  // Inline notice instead of window.confirm (no blocking dialogs).
  function confirmLeave() {
    const st = $('s-status'); st.className = 'err'; st.textContent = 'You have unsaved changes. Save them, or click the tab again to discard.';
    dirty = false; return false;
  }

  // ---------- Boot ----------
  async function boot() {
    const me = await api('/api/me');
    state.offices = me.offices; state.isAdmin = !!me.is_admin; state.editable = me.editable_offices || [];
    $('who').textContent = me.email;
    const sel = $('office');
    if (me.offices.length > 1) sel.append(el('option', { value: '', textContent: 'All locations (' + me.offices.length + ')' }));
    for (const o of me.offices) sel.append(el('option', { value: o.id, textContent: o.name }));
    sel.hidden = me.offices.length === 0;
    state.office = me.offices.length === 1 ? me.offices[0].id : '';
    sel.onchange = () => { state.office = sel.value; refresh(); };
    for (const chip of $('filters').children) chip.onclick = () => {
      for (const c of $('filters').children) c.setAttribute('aria-pressed', String(c === chip));
      state.status = chip.dataset.status; loadCalls();
    };
    $('loadmore').onclick = () => loadCalls(true);
    $('p-close').onclick = closePanel;
    $('signout').onclick = signOut;
    $('notice').hidden = true;
    const views = { calls: me.offices.length > 0, settings: state.editable.length > 0, admin: state.isAdmin };
    for (const b of $('tabs').children) { b.hidden = !views[b.dataset.view]; b.onclick = () => setView(b.dataset.view); }
    $('tabs').hidden = Object.values(views).filter(Boolean).length < 2;
    if (state.isAdmin) for (const chip of $('range').children) chip.onclick = () => {
      for (const c of $('range').children) c.setAttribute('aria-pressed', String(c === chip));
      state.days = Number(chip.dataset.days); loadAdmin();
    };
    if (state.editable.length) {
      const so = $('s-office');
      so.replaceChildren(...state.editable.map((o) => el('option', { value: o.id, textContent: o.name })));
      so.hidden = state.editable.length < 2;
      state.settingsId = state.editable[0].id;
      so.onchange = () => { state.settingsId = so.value; loadSettings(); };
      $('settings').oninput = () => { dirty = true; };
      $('s-save').onclick = () => saveSettings().catch((e) => { $('s-status').className = 'err'; $('s-status').textContent = 'Could not save (' + e.message + ')'; });
    }
    if (!me.offices.length) { setView(state.isAdmin ? 'admin' : 'settings'); return; } // Svaraa admin with no office of their own
    $('app').hidden = false;
    await refresh();
    const m = /call=([0-9a-f-]{36})/.exec(location.hash);
    if (m) openCall(m[1]).catch(() => {});
    setInterval(() => { if (!document.hidden) (state.view === 'admin' ? loadAdmin() : refresh()).catch(() => {}); }, 60000);
  }
  const refresh = () => Promise.all([loadCalls(), loadStats()]);
  boot().catch((e) => { $('notice').hidden = false; $('notice').textContent = 'Could not load your calls. Refresh to try again. (' + e.message + ')'; });
})();
</script>
</body>
</html>`;
}

module.exports = { dashboardPage };
