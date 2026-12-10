/**
 * The dashboard page: one static HTML file, vanilla JS, no build step, no PHI.
 * Data arrives from /api/* only after Cognito sign-in (authorization code + PKCE).
 * Tokens live in sessionStorage (cleared when the tab closes). The short-lived PKCE
 * state/verifier live in localStorage (10 min) so sign-in survives iOS tab/app switches.
 * Visual rules live in DESIGN.md (F6 dense metric grid; hue = what the call needs).
 */
const { OUTREACH_CSS, OUTREACH_HTML, OUTREACH_JS } = require('./outreach-page');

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
  /* Tokens: see DESIGN.md. Warm ground, one raised surface, 4 type sizes. */
  :root {
    --ground:#E7E3E0; --surface:#FFFFFF; --ink:#1D1D1D; --accent:#0d9488;
    --ink-2:color-mix(in srgb, var(--ink) 62%, transparent);
    --ink-3:color-mix(in srgb, var(--ink) 40%, transparent);
    --line:color-mix(in srgb, var(--ink) 9%, transparent);
    --line-2:color-mix(in srgb, var(--ink) 16%, transparent);
    --hover:color-mix(in srgb, var(--ink) 4%, transparent);
    --sel:color-mix(in srgb, var(--ink) 7%, transparent);
    --tile:color-mix(in srgb, var(--ground) 35%, var(--surface));
    --field:var(--surface);
    --amber:#b45309; --amber-soft:#fef3c7; --red:#b91c1c; --red-soft:#fee2e2;
    --green:#15803d; --green-soft:#dcfce7; --blue:#1d4ed8; --blue-soft:#dbeafe;
    --r-lg:14px; --r-md:10px; --r:8px; --r-sm:6px;
    --shadow-lg:0 24px 64px -16px rgba(29,29,29,.32);
    --t-value:28px; --t-title:22px; --t-body:14.5px; --t-meta:12px;
    color-scheme: light;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --ground:#1D1D1D; --surface:#2A2A2A; --ink:#E7E3E0; --accent:#2dd4bf;
      --tile:color-mix(in srgb, var(--ground) 45%, var(--surface)); --field:color-mix(in srgb, var(--ground) 40%, var(--surface));
      --amber:#fbbf24; --amber-soft:rgba(251,191,36,.14); --red:#f87171; --red-soft:rgba(248,113,113,.16);
      --green:#4ade80; --green-soft:rgba(74,222,128,.14); --blue:#93c5fd; --blue-soft:rgba(147,197,253,.16);
      --shadow-lg:0 24px 64px -16px rgba(0,0,0,.7);
      color-scheme: dark;
    }
  }
  * { box-sizing:border-box; }
  html, body { height:100%; }
  body { margin:0; font:var(--t-body)/1.5 -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, "Segoe UI", Roboto, sans-serif; color:var(--ink);
         background:var(--ground); -webkit-font-smoothing:antialiased; display:grid; grid-template-columns:232px minmax(0,1fr); }
  ::selection { background:color-mix(in srgb, var(--accent) 25%, transparent); }
  :focus-visible { outline:2px solid var(--accent); outline-offset:2px; }
  [hidden] { display:none !important; }
  .muted { color:var(--ink-2); } .meta { font-size:var(--t-meta); color:var(--ink-2); }
  .num, .tab { font-variant-numeric:tabular-nums; }

  /* ---------- Sidebar ---------- */
  .side { position:sticky; top:0; height:100vh; padding:16px 12px; display:flex; flex-direction:column; gap:16px; min-width:0; }
  .brand { display:flex; align-items:center; gap:8px; padding:4px 8px; font-weight:600; letter-spacing:-.2px; }
  .mark { width:24px; height:24px; border-radius:var(--r-sm); background:var(--accent); display:grid; place-items:center; color:#fff; flex:none; }
  .side select { width:100%; }
  .nav { display:flex; flex-direction:column; gap:2px; }
  .nav button { display:flex; align-items:center; gap:10px; width:100%; height:32px; padding:0 8px; border:0; background:none; box-shadow:none;
                color:var(--ink-2); border-radius:var(--r); text-align:left; font-weight:500; }
  .nav button:hover { background:var(--hover); color:var(--ink); }
  .nav button[aria-pressed="true"] { background:var(--surface); color:var(--ink); box-shadow:0 0 0 1px var(--line); }
  .nav svg { flex:none; opacity:.8; }
  .nav .count { margin-left:auto; font-size:var(--t-meta); font-weight:600; min-width:20px; height:20px; padding:0 6px; border-radius:999px;
                background:var(--amber-soft); color:var(--amber); display:inline-grid; place-items:center; }
  .side .foot { margin-top:auto; display:flex; align-items:center; gap:8px; padding:8px; border-radius:var(--r); }
  .side .foot .who { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:var(--t-meta); color:var(--ink-2); }

  /* ---------- Work surface ---------- */
  .main { padding:8px 8px 8px 0; min-width:0; }
  .panel { background:var(--surface); border-radius:var(--r-lg); box-shadow:0 0 0 1px var(--line); min-height:calc(100vh - 16px); }
  .inner { max-width:1120px; margin:0 auto; padding:32px 32px 64px; }
  .page-head { display:flex; align-items:flex-end; gap:16px; flex-wrap:wrap; margin-bottom:24px; }
  .page-head .t { flex:1; min-width:220px; }
  h1 { margin:0; font-size:var(--t-title); line-height:28px; letter-spacing:-.7px; font-weight:600; }
  .lede { margin:4px 0 0; color:var(--ink-2); }

  /* ---------- Controls ---------- */
  button, .btn { font:inherit; font-weight:500; cursor:pointer; height:32px; padding:0 12px; border:0; background:var(--surface); color:var(--ink);
           border-radius:var(--r); box-shadow:0 0 0 1px var(--line-2); transition:background .12s, box-shadow .12s; display:inline-flex; align-items:center; gap:8px;
           text-decoration:none; white-space:nowrap; }
  button:hover, .btn:hover { background:var(--hover); }
  button.primary, .btn.primary { background:var(--ink); color:var(--surface); box-shadow:none; }
  button.primary:hover, .btn.primary:hover { background:color-mix(in srgb, var(--ink) 86%, var(--surface)); }
  button.ghost { box-shadow:none; background:none; color:var(--ink-2); padding:0 8px; }
  button.ghost:hover { background:var(--hover); color:var(--ink); }
  select, input[type=text], input[type=tel], input[type=search], input[type=time], input[type=date], textarea {
    font:inherit; color:var(--ink); background:var(--field); border:0; border-radius:var(--r); box-shadow:0 0 0 1px var(--line-2);
    height:32px; padding:0 10px; transition:box-shadow .12s; }
  textarea { height:auto; padding:8px 10px; line-height:1.5; }
  select:focus, input:focus, textarea:focus { outline:none; box-shadow:0 0 0 1px var(--ink-3), 0 0 0 4px color-mix(in srgb, var(--accent) 18%, transparent); }
  .seg { display:inline-flex; gap:2px; padding:3px; border-radius:var(--r-md); background:var(--tile); flex-wrap:wrap; }
  .seg button { height:28px; box-shadow:none; background:none; color:var(--ink-2); border-radius:7px; padding:0 10px; }
  .seg button:hover { color:var(--ink); background:none; }
  .seg button[aria-pressed="true"] { background:var(--surface); color:var(--ink); box-shadow:0 0 0 1px var(--line), 0 1px 2px rgba(29,29,29,.06); }
  .seg .c { font-size:var(--t-meta); color:var(--ink-3); font-weight:600; }
  .seg button[aria-pressed="true"] .c { color:var(--ink-2); }
  .search { position:relative; width:280px; max-width:100%; }
  .search input { width:100%; padding-left:32px; padding-right:32px; }
  .search svg { position:absolute; left:10px; top:9px; color:var(--ink-3); pointer-events:none; }
  .search kbd { position:absolute; right:8px; top:7px; font:inherit; font-size:var(--t-meta); color:var(--ink-3); border-radius:4px; padding:0 5px; box-shadow:0 0 0 1px var(--line-2); line-height:18px; }

  /* ---------- Stat tiles (F6 value-led template) ---------- */
  .stats { display:grid; grid-template-columns:repeat(4, minmax(0,1fr)); gap:12px; margin-bottom:24px; }
  .stat { background:var(--tile); border-radius:var(--r-md); padding:16px; display:flex; flex-direction:column; gap:4px; min-width:0; }
  .stat .top { display:flex; align-items:center; gap:8px; min-height:20px; }
  .stat .l { font-size:var(--t-meta); font-weight:500; color:var(--ink-2); flex:1; }
  .stat .n { font-size:var(--t-value); line-height:1.1; font-weight:600; letter-spacing:-.7px; font-variant-numeric:tabular-nums; margin-top:4px; }
  .stat .n.urgent { color:var(--red); }
  .stat .bot { display:flex; align-items:flex-end; gap:8px; min-height:24px; }
  .stat .h { font-size:var(--t-meta); color:var(--ink-2); flex:1; min-width:0; }
  .pill { font-size:var(--t-meta); font-weight:600; padding:0 6px; height:20px; border-radius:var(--r-sm); display:inline-flex; align-items:center; background:var(--surface); color:var(--ink-2); box-shadow:0 0 0 1px var(--line); white-space:nowrap; }
  .spark { display:flex; align-items:flex-end; gap:2px; height:24px; flex:none; }
  .spark i { width:5px; border-radius:2px 2px 1px 1px; background:var(--ink-3); min-height:2px; }
  .spark i.now { background:var(--ink); }

  /* ---------- Calls inbox ---------- */
  .toolbar { display:flex; align-items:center; gap:12px; flex-wrap:wrap; margin-bottom:8px; }
  .alerts { display:flex; flex-wrap:wrap; gap:4px; padding:0 0 4px; }
  .alerts button { height:28px; gap:6px; display:inline-flex; align-items:center; }
  .alerts button[aria-pressed="true"] { color:var(--ink); }
  .list { display:flex; flex-direction:column; gap:8px; }
  /* Each day is a bordered card; rows inside are split by hairline dividers. */
  .group-h { position:sticky; top:0; z-index:2; background:var(--surface); display:flex; justify-content:space-between; font-size:var(--t-meta); font-weight:600;
             color:var(--ink-2); padding:16px 4px 2px; }
  .group { border:1px solid var(--line-2); border-radius:var(--r-md); background:var(--surface); overflow:hidden;
           box-shadow:0 1px 2px rgba(29,29,29,.05); }
  .item { display:grid; grid-template-columns:36px minmax(0,1fr) auto; gap:12px; padding:14px 16px; cursor:pointer; align-items:start; position:relative;
          transition:background-color .12s ease; }
  .item + .item { border-top:1px solid var(--line); }
  .item::before { content:""; position:absolute; left:0; top:0; bottom:0; width:3px; background:transparent; }
  .item.is-urgent { background:color-mix(in srgb, var(--red-soft) 45%, transparent); }
  .item.is-urgent::before { background:var(--red); }
  .item:hover { background:var(--hover); }
  .item.is-urgent:hover { background:color-mix(in srgb, var(--red-soft) 70%, transparent); }
  .item.cursor, .item.active { background:var(--sel); }
  .item.is-urgent.cursor, .item.is-urgent.active { background:color-mix(in srgb, var(--red-soft) 80%, transparent); }
  .av { width:36px; height:36px; border-radius:50%; background:var(--tile); color:var(--ink-2); display:grid; place-items:center; font-size:var(--t-meta); font-weight:600; flex:none; }
  .av.urgent { background:var(--red-soft); color:var(--red); }
  .av.big { width:44px; height:44px; }
  .l1 { display:flex; align-items:baseline; gap:8px; min-width:0; }
  .name { font-weight:600; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  .phone { font-size:var(--t-meta); color:var(--ink-2); white-space:nowrap; font-variant-numeric:tabular-nums; }
  .reason { margin-top:2px; }
  .reason .loc { color:var(--ink-2); }
  .snip { color:var(--ink-2); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  .side-meta { display:flex; flex-direction:column; align-items:flex-end; gap:8px; }
  .when { font-size:var(--t-meta); color:var(--ink-2); white-space:nowrap; font-variant-numeric:tabular-nums; }
  .empty { padding:64px 24px; text-align:center; color:var(--ink-2); }
  .empty b { display:block; color:var(--ink); margin-bottom:4px; }
  .more { padding:16px; text-align:center; }

  .badge { display:inline-flex; align-items:center; gap:6px; height:22px; padding:0 8px; border-radius:var(--r-sm); font-size:var(--t-meta); font-weight:600; white-space:nowrap; }
  .badge::before { content:""; width:6px; height:6px; border-radius:50%; background:currentColor; }
  .b-open { background:var(--amber-soft); color:var(--amber); }
  .b-booked { background:var(--green-soft); color:var(--green); }
  .b-called_back { background:var(--blue-soft); color:var(--blue); }
  .b-closed, .b-none { background:var(--tile); color:var(--ink-2); }
  .b-urgent { background:var(--red-soft); color:var(--red); }
  .badges { display:flex; gap:4px; }
  .b-green { background:var(--green-soft); color:var(--green); } .b-yellow { background:var(--amber-soft); color:var(--amber); }
  .b-red { background:var(--red-soft); color:var(--red); } .b-gray { background:var(--tile); color:var(--ink-2); }
  .v-day { font-size:var(--t-meta); font-weight:600; color:var(--ink-2); margin:16px 0 8px; }
  .v-row { display:grid; grid-template-columns:72px minmax(0,1fr) auto; gap:12px; align-items:center; padding:12px 16px; cursor:pointer; border-top:1px solid var(--line); }
  .v-row:first-child { border-top:0; } .v-row:hover { background:var(--tile); }
  .v-row .why { font-size:var(--t-meta); color:var(--ink-2); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .src { font-size:11px; color:var(--ink-3); margin-left:6px; }

  /* ---------- Drawer ---------- */
  .scrim { position:fixed; inset:0; background:rgba(29,29,29,.28); opacity:0; pointer-events:none; transition:opacity .18s ease; z-index:9; }
  .scrim.open { opacity:1; pointer-events:auto; }
  aside { position:fixed; top:8px; right:8px; bottom:8px; width:min(560px, calc(100% - 16px)); background:var(--surface); border-radius:var(--r-lg);
          box-shadow:0 0 0 1px var(--line), var(--shadow-lg); transform:translateX(calc(100% + 24px)); transition:transform .24s cubic-bezier(.32,.72,0,1);
          z-index:10; display:flex; flex-direction:column; overflow:hidden; }
  aside.open { transform:none; }
  aside .head { padding:20px 24px 16px; display:flex; gap:12px; align-items:center; }
  aside .head h2 { margin:0; font-size:var(--t-title); line-height:28px; letter-spacing:-.7px; font-weight:600; }
  aside .quick { display:flex; gap:8px; flex-wrap:wrap; padding:0 24px 16px; box-shadow:inset 0 -1px 0 var(--line); }
  aside .body { padding:8px 24px 24px; overflow:auto; flex:1; }
  aside .actions { display:flex; gap:8px; flex-wrap:wrap; padding:16px 24px; box-shadow:inset 0 1px 0 var(--line); }
  dl { display:grid; grid-template-columns:120px 1fr; gap:8px 16px; margin:0; }
  dt { color:var(--ink-2); } dd { margin:0; min-width:0; }
  dd a { color:var(--ink); text-underline-offset:3px; }
  h3 { font-size:var(--t-meta); font-weight:600; color:var(--ink-2); margin:24px 0 8px; }
  .box { background:var(--tile); border-radius:var(--r-md); padding:12px 16px; margin-bottom:8px; }
  .note { padding:8px 0; } .note + .note { box-shadow:inset 0 1px 0 var(--line); }
  .note .meta, .act-list .meta { color:var(--ink-2); }
  .note .t { white-space:pre-wrap; overflow-wrap:anywhere; }
  .note-form { display:flex; flex-direction:column; gap:8px; align-items:flex-start; margin-top:8px; }
  .note-form textarea { width:100%; min-height:64px; resize:vertical; }
  .act-list { display:flex; flex-direction:column; gap:4px; }
  audio.rec { width:100%; display:block; }
  /* Plain transcript: one bordered, scrollable box; one line per speaker turn. */
  .tx { border:1px solid var(--line-2); border-radius:var(--r); background:var(--tile); overflow:hidden; }
  .tx-h { display:flex; justify-content:flex-end; padding:6px 8px; border-bottom:1px solid var(--line); }
  .tx-h button { height:26px; font-size:var(--t-meta); }
  .tx-body { max-height:360px; overflow-y:auto; padding:12px 14px; font-size:13.5px; line-height:1.6; overflow-wrap:anywhere; }
  .tx-body p { margin:0 0 8px; } .tx-body p:last-child { margin-bottom:0; }
  .tx-body b { font-weight:600; color:var(--ink-2); margin-right:4px; }
  .tx-body pre { margin:0; white-space:pre-wrap; font:inherit; }
  .notice { margin:96px auto; max-width:420px; text-align:center; color:var(--ink-2); }

  /* ---------- Usage ---------- */
  .card { background:var(--surface); border-radius:var(--r-lg); box-shadow:0 0 0 1px var(--line); overflow:hidden; }
  .card h4 { margin:0; padding:16px 16px 8px; font-size:var(--t-body); font-weight:600; }
  .grid2 { display:grid; grid-template-columns:2fr 1fr; gap:12px; margin-bottom:12px; }
  table { width:100%; border-collapse:collapse; }
  th { text-align:left; font-size:var(--t-meta); color:var(--ink-2); font-weight:500; padding:8px 16px; box-shadow:inset 0 -1px 0 var(--line); }
  td { padding:12px 16px; box-shadow:inset 0 -1px 0 var(--line); vertical-align:top; }
  tbody tr:last-child td { box-shadow:none; }
  td.num, th.num { text-align:right; font-variant-numeric:tabular-nums; }
  .bars { display:flex; align-items:flex-end; gap:4px; height:160px; padding:16px 16px 8px; }
  .bars .col { flex:1; max-width:28px; height:100%; display:flex; flex-direction:column; justify-content:flex-end; align-items:center; gap:4px; }
  .bars .b { width:100%; background:var(--ink); border-radius:4px 4px 1px 1px; opacity:.8; transition:opacity .1s; }
  .bars .b.zero { background:var(--line-2); opacity:1; height:2px; }
  .bars .col:hover .b { opacity:1; }
  .bars .v { font-size:var(--t-meta); color:var(--ink-2); font-variant-numeric:tabular-nums; }
  .axis { display:flex; justify-content:space-between; padding:0 16px 16px; color:var(--ink-2); font-size:var(--t-meta); font-variant-numeric:tabular-nums; }
  .note { color:var(--ink-2); font-size:var(--t-meta); margin:12px 0 0; }

  /* ---------- Settings ---------- */
  .form { max-width:880px; }
  .form .card { padding:24px 24px 8px; margin-bottom:12px; overflow:visible; }
  .form h4 { padding:0; margin:0 0 16px; }
  .field { display:grid; grid-template-columns:200px 1fr; gap:4px 24px; align-items:start; margin-bottom:16px; }
  .field > label { padding-top:6px; font-weight:500; }
  .field .hint { color:var(--ink-2); font-size:var(--t-meta); margin-top:4px; }
  .form input[type=text], .form input[type=tel], .form select, .form textarea { width:100%; }
  .form input:disabled { opacity:.45; }
  .form input[type=checkbox] { accent-color:var(--ink); width:16px; height:16px; vertical-align:-3px; margin-right:8px; }
  .form textarea { min-height:76px; resize:vertical; }
  .form textarea.tall { min-height:144px; }
  .hours { display:grid; grid-template-columns:100px 80px 1fr 1fr; gap:8px 12px; align-items:center; }
  .savebar { position:sticky; bottom:8px; display:flex; gap:12px; align-items:center; padding:12px 16px; margin-top:16px; background:var(--surface);
             border-radius:var(--r-md); box-shadow:0 0 0 1px var(--line), 0 8px 24px -12px rgba(29,29,29,.25); }
  .ok { color:var(--green); } .err { color:var(--red); white-space:pre-line; }
  .try { padding:16px; margin-bottom:16px; }
  .try h4 { padding:0 0 4px; } .try .lede { margin:0 0 12px; }
  .try-grid { display:grid; grid-template-columns:repeat(3, minmax(0,1fr)); gap:12px; }
  .try-grid label { display:grid; gap:4px; font-size:var(--t-meta); font-weight:500; color:var(--ink-2); }
  .try-grid input, .try-grid select { width:100%; }
  .try-grid .ferr { color:var(--red); font-weight:400; min-height:0; }
  .try-bar { display:flex; gap:12px; align-items:center; flex-wrap:wrap; margin-top:12px; }
  .try-people { display:flex; flex-wrap:wrap; gap:6px; margin-top:16px; padding-top:12px; border-top:1px solid var(--line); }
  .try-people .t { width:100%; font-size:var(--t-meta); font-weight:600; color:var(--ink-2); }
  .try-people button { height:auto; min-height:28px; padding:4px 10px; font-size:var(--t-meta); text-align:left; white-space:normal; }
  .try-people button.bad { color:var(--red); }
  .meter { font-size:var(--t-meta); color:var(--ink-2); font-variant-numeric:tabular-nums; }
  .meter.over { color:var(--amber); font-weight:600; }

  @media (max-width: 900px) {
    body { grid-template-columns:1fr; }
    .side { position:sticky; height:auto; flex-direction:row; flex-wrap:wrap; align-items:center; gap:8px; padding:8px 12px; background:var(--ground); z-index:5; }
    .side .office { order:3; flex:1 1 160px; }
    .nav { flex-direction:row; order:4; width:100%; overflow-x:auto; }
    .nav button { width:auto; }
    .side .foot { margin:0 0 0 auto; padding:0; } .side .foot .who { display:none; }
    .main { padding:0; } .panel { border-radius:0; min-height:auto; box-shadow:none; }
    .inner { padding:20px 16px 48px; }
  }
  @media (max-width: 760px) {
    .stats { grid-template-columns:repeat(2, minmax(0,1fr)); } .grid2 { grid-template-columns:1fr; }
    .field { grid-template-columns:1fr; } .try-grid { grid-template-columns:1fr 1fr; } .hours { grid-template-columns:80px 70px 1fr 1fr; }
    .hide-sm { display:none; } .search { width:100%; }
    .item { grid-template-columns:32px minmax(0,1fr); } .item .av { width:32px; height:32px; }
    .item .side-meta { grid-column:2; flex-direction:row; align-items:center; justify-content:space-between; }
    dl { grid-template-columns:96px 1fr; }
  }
${OUTREACH_CSS}
</style>
</head>
<body>
<nav class="side" aria-label="Main">
  <div class="brand"><span class="mark"><svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 6v4M6.5 3.5v9M10 5v6M13.5 7v2"/></svg></span>Svaraa</div>
  <div class="office"><select id="office" aria-label="Office"></select></div>
  <div class="nav" id="tabs">
    <button data-view="calls" aria-pressed="true"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><path d="M2.5 9.5h3l1 2h3l1-2h3"/><path d="M2.5 9.5 4 3.5h8l1.5 6v3h-11z"/></svg>Calls<span class="count" id="nav-open" hidden></span></button>
    <button data-view="verify" aria-pressed="false"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M8 1.5 13.5 4v4c0 3-2.4 5.4-5.5 6.5C4.9 13.4 2.5 11 2.5 8V4z"/><path d="m5.5 8 1.8 1.8L10.8 6.3"/></svg>Insurance verification</button>
    <button data-view="outreach" aria-pressed="false"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M5.5 2.5h-2a1 1 0 0 0-1 1C2.5 9 7 13.5 12.5 13.5a1 1 0 0 0 1-1v-2l-2.5-1-1.25 1.25a7 7 0 0 1-3.5-3.5L7.5 6 6.5 3.5z"/><path d="M10 2.5h3.5V6M13.5 2.5 9.5 6.5"/></svg>Outreach</button>
    <button data-view="settings" aria-pressed="false"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M3 4.5h6M12 4.5h1M3 11.5h1M7 11.5h6"/><circle cx="10.5" cy="4.5" r="1.5"/><circle cx="5.5" cy="11.5" r="1.5"/></svg>Office settings</button>
    <button data-view="admin" aria-pressed="false"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M3 13V8M8 13V3M13 13v-4"/></svg>Usage &amp; cost</button>
  </div>
  <div class="alerts">
    <button class="ghost" id="alerts-btn" type="button" title="Desktop alerts for urgent calls"><svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4 11V7a4 4 0 0 1 8 0v4l1 1.5H3z"/><path d="M6.5 14.5h3"/></svg><span id="alerts-txt">Enable alerts</span></button>
    <button class="ghost" id="mute-btn" type="button" aria-pressed="true" title="Chime for urgent calls"><span id="mute-txt">Sound on</span></button>
  </div>
  <div class="foot"><span class="av" id="me-av" style="width:28px;height:28px"></span><span class="who" id="who"></span><button class="ghost" id="signout" title="Sign out">Sign out</button></div>
</nav>
<div class="main"><div class="panel"><div class="inner" id="main">
  <div class="notice" id="notice">Signing you in…</div>

  <section id="app" hidden>
    <div class="page-head">
      <div class="t"><h1>Calls</h1><p class="lede" id="c-lede">Calls the AI answered, newest first.</p></div>
      <label class="search"><svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="7" cy="7" r="4.5"/><path d="m10.5 10.5 3 3"/></svg>
        <input type="search" id="q" placeholder="Search name, number, reason" aria-label="Search calls" autocomplete="off"><kbd>/</kbd></label>
    </div>
    <div class="stats" id="c-stats"></div>
    <div class="stats" id="c-revenue" hidden title="Last 30 days. Dollar amounts are estimates from the visit values in Office settings."></div>
    <div class="toolbar">
      <div class="seg" id="filters">
        <button data-status="open" aria-pressed="true">Needs follow-up <span class="c" data-count="open"></span></button>
        <button data-status="" aria-pressed="false">All <span class="c" data-count="all"></span></button>
        <button data-status="booked" aria-pressed="false">Booked <span class="c" data-count="booked"></span></button>
        <button data-status="called_back" aria-pressed="false">Called back <span class="c" data-count="called_back"></span></button>
        <button data-status="closed" aria-pressed="false">Closed <span class="c" data-count="closed"></span></button>
      </div>
      <button id="export-csv" type="button" style="margin-left:auto" title="Download the calls in this list as a CSV file">Export CSV</button>
      <span class="meta hide-sm">j / k to move · Enter to open</span>
    </div>
    <div class="list" id="rows"></div>
    <div class="empty" id="empty" hidden></div>
    <div class="more" id="more" hidden><button id="loadmore">Load older calls</button></div>
  </section>

  <section id="verify" hidden>
    <div class="page-head">
      <div class="t"><h1>Insurance verification</h1><p class="lede" id="v-lede">Insurance checks for the next few days of visits. Checked automatically each night.</p></div>
      <select id="v-office" aria-label="Office"></select>
      <button id="v-run" type="button" title="Check visits that have no sheet yet">Check now</button>
      <button id="v-sandbox" type="button" hidden title="Svaraa admins, test office only: run the 5 Stedi test members (fictional people) with the Stedi test key">Run sandbox check</button>
      <button id="v-try-open" type="button" class="primary" hidden title="Test office only: type in one patient and check their insurance with the Stedi test key">Check a patient</button>
    </div>
    <form class="card try" id="v-try" hidden novalidate>
      <h4>Check a patient</h4>
      <p class="lede">Stedi test mode: only Stedi's fictional test patients return benefits. Anyone else comes back as a payer error. Pick one below to fill the form.</p>
      <div class="try-grid">
        <label>First name<input type="text" name="first_name" autocomplete="off" maxlength="35" required><span class="ferr" data-err="first_name"></span></label>
        <label>Last name<input type="text" name="last_name" autocomplete="off" maxlength="35" required><span class="ferr" data-err="last_name"></span></label>
        <label>Date of birth<input type="date" name="dob" required><span class="ferr" data-err="dob"></span></label>
        <label>Insurer<select name="payer_id" id="v-try-payer" required></select><span class="ferr" data-err="payer_id"></span></label>
        <label>Member ID<input type="text" name="member_id" autocomplete="off" maxlength="30" required><span class="ferr" data-err="member_id"></span></label>
        <label>Procedure (optional)<input type="text" name="procedure" list="v-try-procs" autocomplete="off" maxlength="20" placeholder="D2740 or a category"><span class="ferr" data-err="procedure"></span></label>
      </div>
      <datalist id="v-try-procs"></datalist>
      <div class="try-bar">
        <button type="submit" class="primary" id="v-try-go">Check insurance</button>
        <button type="button" class="ghost" id="v-try-close">Close</button>
        <span id="v-try-status" role="status"></span>
      </div>
      <div class="try-people" id="v-try-people"><span class="t">Try these test patients (fictional, from Stedi)</span></div>
    </form>
    <div class="stats" id="v-stats"></div>
    <div id="v-list"></div>
    <div class="empty" id="v-empty" hidden></div>
  </section>

${OUTREACH_HTML}
  <section id="admin" hidden>
    <div class="page-head">
      <div class="t"><h1>Usage &amp; cost</h1><p class="lede">What Retell bills per call (voice, LLM, transcription). Twilio and AWS aren't included. No patient details here.</p></div>
      <div class="seg" id="range">
        <button data-days="1" aria-pressed="false">Today</button>
        <button data-days="7" aria-pressed="false">7 days</button>
        <button data-days="30" aria-pressed="true">30 days</button>
        <button data-days="90" aria-pressed="false">90 days</button>
      </div>
    </div>
    <div class="stats" id="a-stats"></div>
    <div class="grid2">
      <div class="card"><h4 id="a-chart-title">Calls per day</h4><div class="bars" id="a-bars"></div><div class="axis" id="a-axis"></div></div>
      <div class="card"><h4>Cost by component</h4><table><tbody id="a-products"></tbody></table></div>
    </div>
    <div class="card" style="margin-bottom:12px"><h4>By office</h4>
      <table><thead><tr><th>Office</th><th class="num">Calls</th><th class="num">Minutes</th><th class="num">Cost</th><th class="num hide-sm">Tokens</th><th class="num hide-sm">Follow-ups</th><th class="num hide-sm">Urgent</th></tr></thead><tbody id="a-offices"></tbody></table>
    </div>
    <div class="card"><h4>Calls</h4>
      <table><thead><tr><th>When</th><th>Office</th><th class="num">Length</th><th class="num">Cost</th><th class="num hide-sm">Tokens</th><th class="num hide-sm">Latency p50</th><th class="hide-sm">Intent</th><th class="hide-sm">Ended by</th></tr></thead><tbody id="a-calls"></tbody></table>
      <div class="empty" id="a-empty" hidden>No calls in this range.</div>
    </div>
  </section>

  <section id="settings" class="form" hidden>
    <div class="page-head">
      <div class="t"><h1>Office settings</h1><p class="lede">What the AI receptionist knows. Saved changes are used on the very next call.</p></div>
      <select id="s-office" aria-label="Office to edit"></select><span class="pill" id="s-mode"></span>
    </div>
    <div class="card"><h4>Basics</h4>
      <div class="field"><label for="f-ai_name">Assistant name</label><div><input type="text" id="f-ai_name" maxlength="40"></div></div>
      <div class="field"><label for="f-address">Address</label><div><input type="text" id="f-address" maxlength="200"></div></div>
      <div class="field"><label for="f-timezone">Time zone</label><div><select id="f-timezone"></select></div></div>
      <div class="field"><label for="f-default_language">Main language</label><div><select id="f-default_language"><option value="en">English (switches to Spanish if the caller does)</option><option value="es">Spanish</option></select></div></div>
      <div class="field"><label for="f-recording_enabled">Record calls</label><div><label><input type="checkbox" id="f-recording_enabled"> Record and transcribe calls</label><div class="hint">When on, the greeting says "This call may be recorded." California requires that notice.</div></div></div>
    </div>
    <div class="card"><h4>Hours</h4><div class="hours" id="f-hours"></div><p class="note" style="margin-bottom:16px">The assistant uses these to say whether the office is open right now.</p></div>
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
    <div class="card" id="f-tx_card" hidden><h4>Texting</h4>
      <div class="field"><label>Texts</label><div><label style="display:block"><input type="checkbox" id="f-tx_textback"> Text back callers who hang up before getting help</label><label style="display:block"><input type="checkbox" id="f-tx_reminders"> Day-before appointment reminders (patients who said yes on a call)</label>
        <div class="hint">Svaraa admins only. Nothing is sent until texting is switched on for the whole service (not switched on yet).</div></div></div>
    </div>
    <div class="card"><h4>Visit values</h4>
      <div class="hint" style="margin-bottom:8px">Rough dollar value of one visit of each type. Used only for the "Estimated value" numbers on the Calls page.</div>
      <div id="f-vv"></div>
    </div>
    <div class="card"><h4>Booking rules</h4>
      <div class="hint" style="margin-bottom:8px">Used only when the AI is connected to your schedule. Everything else becomes a request your team confirms.</div>
      <div class="field"><label>AI may book</label><div id="f-br_kinds"></div></div>
      <div class="field"><label>Changes</label><div><label><input type="checkbox" id="f-br_cancel"> Cancel appointments</label> <label style="margin-left:16px"><input type="checkbox" id="f-br_resched"> Move appointments</label>
        <div style="margin-top:8px">Not within <input type="number" id="f-br_hours" min="0" max="168" style="width:70px"> hours of the visit</div><div class="hint">The patient's name and date of birth are checked first. Moves keep the same dentist.</div></div></div>
    </div>
    <div class="card"><h4>Transfers</h4>
      <div class="field"><label for="f-staff_transfer">Talk to a person</label><div><label><input type="checkbox" id="f-staff_transfer"> During office hours, transfer callers who ask for a person</label><input type="tel" id="f-staff_transfer_number" placeholder="Front desk phone number" style="margin-top:8px"><div class="hint">The caller hears ringing. When someone picks up, the AI tells them who is calling and why, then connects the call. If nobody answers in about 25 seconds, the AI takes a message.</div></div></div>
    </div>
    <div class="card"><h4>Emergencies</h4>
      <div class="field"><label for="f-emergency_policy">Emergency policy</label><div><textarea id="f-emergency_policy"></textarea></div></div>
      <div class="field"><label for="f-oncall">On-call dentist</label><div><label><input type="checkbox" id="f-oncall"> Transfer urgent callers to an on-call number</label><input type="tel" id="f-oncall_number" placeholder="On-call phone number" style="margin-top:8px"></div></div>
      <div class="field"><label for="f-approved_first_aid">Approved first-aid lines</label><div><textarea id="f-approved_first_aid"></textarea><div class="hint">One per line. Read to callers word for word, so the dentist must approve each line. Leave empty for none.</div></div></div>
    </div>
    <div class="card"><h4>Outreach calls</h4>
      <div class="field"><label for="f-o_from">Call from</label><div><input type="tel" id="f-o_from" placeholder="Number outreach calls come from"><div class="hint">Must be a number set up in Svaraa. Usually the office's AI line, so patients who call back reach the receptionist.</div></div></div>
      <div class="field"><label for="f-o_callback">Number to call back</label><div><input type="tel" id="f-o_callback" placeholder="Leave empty to use the number above"><div class="hint">Said on the call and in voicemails.</div></div></div>
      <div class="field" id="f-o_channels_row" hidden><label>Channels</label><div><label><input type="checkbox" id="f-o_voice"> AI phone calls</label> <label style="margin-left:16px"><input type="checkbox" id="f-o_sms"> Text messages</label><div class="hint">Svaraa admins only. Both are off for every office until switched on here.</div></div></div>
      <div class="field"><label for="f-o_holidays">No-call days</label><div><textarea id="f-o_holidays" placeholder="2026-12-25"></textarea><div class="hint">One date per line (YYYY-MM-DD). Outreach never calls on these days or on Sundays.</div></div></div>
    </div>
    <div class="card"><h4>FAQ</h4>
      <div class="field"><label for="f-faq">Anything else callers ask</label><div><textarea id="f-faq" class="tall" maxlength="3000"></textarea><div class="hint">Specials, languages spoken, sedation, kids' age, etc. Short sentences work best.</div></div></div>
    </div>
    <div class="savebar"><button class="primary" id="s-save">Save changes</button><span id="s-status"></span><span style="flex:1"></span><span class="meter" id="s-meter"></span></div>
  </section>
</div></div></div>
<div class="scrim" id="scrim"></div>
<aside id="panel" aria-hidden="true" role="dialog" aria-labelledby="p-title">
  <div class="head"><span class="av big" id="p-av"></span><div style="flex:1;min-width:0"><h2 id="p-title"></h2><div class="meta" id="p-sub"></div></div><button class="ghost" id="p-close" aria-label="Close">✕</button></div>
  <div class="quick" id="p-quick"></div>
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
  let state = { offices: [], office: '', status: 'open', calls: [], openId: null, view: 'calls', days: 30, isAdmin: false, editable: [], settingsId: '', q: '', visible: [], cursor: -1, vOffices: [] };

  // ---------- Auth (Cognito hosted sign-in, code + PKCE) ----------
  const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '');
  const rand = () => b64url(crypto.getRandomValues(new Uint8Array(32)));
  async function login() {
    const verifier = rand(); const st = rand();
    pk.set({ verifier, state: st, after: (location.pathname.startsWith('/app/classic') ? '/app/classic' : '') + (location.hash || ''), at: Date.now() });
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
  // PKCE handoff in localStorage with a 10-minute expiry: on iPhone the hosted sign-in can come
  // back in another tab (Gmail/WhatsApp in-app browser -> Safari, or after switching to the
  // authenticator app for MFA setup), where sessionStorage is empty.
  const ls = (() => { try { localStorage.setItem('_t', '1'); localStorage.removeItem('_t'); return localStorage; } catch { return ss; } })();
  const pk = {
    get: () => { try { const v = JSON.parse(ls.getItem('svaraa_pkce') || 'null'); return v && Date.now() - v.at < 600000 ? v : null; } catch { return null; } },
    set: (v) => ls.setItem('svaraa_pkce', JSON.stringify(v)),
    clear: () => ls.removeItem('svaraa_pkce')
  };
  function signInAgain(msg) {
    const n = $('notice'); n.hidden = false;
    const b = el('button', { className: 'primary', type: 'button', textContent: 'Sign in again' });
    b.onclick = () => { ss.removeItem('auth_retry'); login(); };
    n.replaceChildren(el('p', { textContent: msg }), b);
    return new Promise(() => {});
  }
  let exchanging = null;  // boot fires several API calls at once; exchange the one-time code only once
  async function accessToken() {
    if (DEV) return 'dev';
    const u = new URL(location.href);
    if (u.searchParams.get('code') || u.searchParams.get('error')) {
      if (!exchanging) exchanging = (async () => {
        const saved = pk.get(); const code = u.searchParams.get('code');
        history.replaceState(null, '', (saved?.after || '').startsWith('/') ? saved.after : u.pathname + (saved?.after || ''));  // never leave a used code in the URL
        pk.clear();
        try {
          if (!code || !saved || u.searchParams.get('state') !== saved.state) throw new Error('state mismatch');
          await tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: CFG.redirectUri, code_verifier: saved.verifier });
          ss.removeItem('auth_retry');
        } catch (e) {
          ss.removeItem('at'); ss.removeItem('exp'); ss.removeItem('rt');
          // Recover once by itself (the hosted sign-in usually still has a session, so this is instant).
          if (!ss.getItem('auth_retry')) { ss.setItem('auth_retry', '1'); await login(); return new Promise(() => {}); }
          ss.removeItem('auth_retry');
          return signInAgain('Sign-in did not finish. Tap below to sign in again. If you opened this from an email or chat app, open the link in Safari or Chrome instead.');
        }
      })();
      await exchanging;
    }
    if (ss.getItem('at') && Number(ss.getItem('exp')) > Date.now()) return ss.getItem('at');
    if (ss.getItem('rt')) { try { await tokenRequest({ grant_type: 'refresh_token', refresh_token: ss.getItem('rt') }); return ss.getItem('at'); } catch {} }
    await login(); return new Promise(() => {});
  }
  function signOut() {
    ss.clear(); pk.clear();
    if (DEV) return location.reload();
    location.assign(CFG.cognitoDomain + '/logout?' + new URLSearchParams({ client_id: CFG.clientId, logout_uri: CFG.redirectUri }));
  }
  // HIPAA automatic logoff: 15 minutes with no mouse, key, touch or scroll signs the user out.
  const IDLE_MS = 15 * 60 * 1000;
  let lastActive = Date.now();
  for (const ev of ['pointerdown', 'keydown', 'scroll', 'touchstart', 'mousemove']) addEventListener(ev, () => { lastActive = Date.now(); }, { passive: true, capture: true });
  if (!DEV) setInterval(() => { if (Date.now() - lastActive > IDLE_MS && ss.getItem('at')) signOut(); }, 30000);
  async function api(path, opts = {}) {
    const res = await fetch(path, { ...opts, headers: { ...(opts.headers || {}), authorization: 'Bearer ' + await accessToken(), 'content-type': 'application/json' } });
    if (res.status === 401) { ss.removeItem('at'); ss.removeItem('exp'); await login(); }
    if (!res.ok) { const err = new Error(path + ' ' + res.status); err.status = res.status; err.body = await res.json().catch(() => null); throw err; }
    return res.json();
  }

  // ---------- Formatting ----------
  const fmtPhone = (p) => { const d = String(p || '').replace(/\\D/g, '').replace(/^1(?=\\d{10}$)/, ''); return d.length === 10 ? '(' + d.slice(0,3) + ') ' + d.slice(3,6) + '-' + d.slice(6) : (p || ''); };
  const fmtTime = (iso) => iso ? new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
  const fmtWhen = (iso) => { if (!iso) return ''; const d = new Date(iso); const today = new Date().toDateString() === d.toDateString();
    return today ? fmtTime(iso) : d.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); };
  const fmtDur = (s) => s == null ? '' : s < 60 ? Math.round(s) + ' sec' : Math.round(s / 60) + ' min';
  const ago = (iso) => { const m = Math.max(0, Math.round((Date.now() - new Date(iso)) / 60000));
    return m < 1 ? 'just now' : m < 60 ? m + ' min ago' : m < 1440 ? Math.round(m / 60) + ' h ago' : Math.round(m / 1440) + ' d ago'; };
  const dayLabel = (iso) => { const d = new Date(iso); const t = new Date(); const y = new Date(Date.now() - 864e5);
    if (d.toDateString() === t.toDateString()) return 'Today';
    if (d.toDateString() === y.toDateString()) return 'Yesterday';
    return d.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' }); };
  const badge = (s) => el('span', { className: 'badge b-' + (s || 'none'), textContent: STATUS_LABEL[s || 'none'] });
  const officeName = (id) => (state.offices.find((o) => o.id === id) || {}).name || '';
  const callerName = (c) => c.caller_name || (c.from_number ? fmtPhone(c.from_number) : 'Unknown caller');
  const reasonText = (c) => c.reason || ({ emergency: 'Urgent', new_patient: 'New patient', insurance: 'Insurance question', spam: 'Spam / robocall' }[c.intent]) || (c.outcome === 'abandoned' ? 'Hung up' : 'General question');
  const PHONE_SVG = '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><path d="M5.5 2.5h-2a1 1 0 0 0-1 1C2.5 9 7 13.5 12.5 13.5a1 1 0 0 0 1-1v-2l-2.5-1-1.25 1.25a7 7 0 0 1-3.5-3.5L7.5 6 6.5 3.5z"/></svg>';
  function avatar(c, big) {
    const a = el('span', { className: 'av' + (big ? ' big' : '') + (c.emergency_tier && c.follow_up_status === 'open' ? ' urgent' : '') });
    const words = String(c.caller_name || '').trim().split(/\\s+/).filter(Boolean);
    if (words.length) a.textContent = (words[0][0] + (words[1] ? words[1][0] : '')).toUpperCase(); else a.innerHTML = PHONE_SVG;
    return a;
  }
  // Stat tile, value-led template (DESIGN.md: label, big number, sub line, optional pill and sparkline).
  function tile(label, value, o = {}) {
    return el('div', { className: 'stat' },
      el('div', { className: 'top' }, el('span', { className: 'l', textContent: label }), o.pill ? el('span', { className: 'pill', textContent: o.pill }) : null),
      el('div', { className: 'n' + (o.urgent ? ' urgent' : ''), textContent: value }),
      el('div', { className: 'bot' }, el('span', { className: 'h', textContent: o.sub || '' }), o.spark || null));
  }
  function spark(values) {
    const max = Math.max(1, ...values);
    return el('div', { className: 'spark', title: 'Last ' + values.length + ' days' }, ...values.map((v, i) =>
      el('i', { className: i === values.length - 1 ? 'now' : '', style: 'height:' + Math.max(2, v / max * 24) + 'px' })));
  }

  // ---------- Calls inbox ----------
  const EMPTY = { open: ['All caught up', 'No calls need a follow-up. New ones show up here automatically.'], '': ['No calls yet', 'Calls the AI answers will appear here.'],
    booked: ['Nothing booked yet', 'Calls you mark as booked land here.'], called_back: ['No call-backs yet', 'Calls you mark as called back land here.'], closed: ['Nothing closed', 'Closed calls land here.'] };
  async function loadCalls(append = false) {
    const q = new URLSearchParams({ limit: '50' });
    if (state.office) q.set('office_id', state.office);
    if (state.status) q.set('status', state.status);
    if (append && state.calls.length) q.set('before', state.calls[state.calls.length - 1].started_at);
    const { calls } = await api('/api/calls?' + q);
    state.calls = append ? state.calls.concat(calls) : calls;
    $('more').hidden = calls.length < 50;
    renderRows();
    $('c-lede').textContent = (state.office ? officeName(state.office) : state.offices.length > 1 ? 'All locations' : 'Calls the AI answered') + ' · updated ' + fmtTime(new Date().toISOString());
  }
  function matches(c, q) {
    if (!q) return true;
    const digits = q.replace(/\\D/g, '');
    const hay = [c.caller_name, reasonText(c), c.summary, officeName(c.office_id)].join(' ').toLowerCase();
    return hay.includes(q.toLowerCase()) || (digits.length >= 3 && String(c.from_number || '').includes(digits));
  }
  function renderRows() {
    const list = $('rows'); list.replaceChildren();
    // Outreach attempts that never reached a person (voicemail, no answer) live on the Outreach tab, not here.
    const shown = state.calls.filter((c) => matches(c, state.q) && !(c.direction === 'outbound' && ['voicemail', 'no_answer'].includes(c.outcome)));
    state.visible = shown.map((c) => c.id);
    if (state.cursor >= shown.length) state.cursor = shown.length - 1;
    const e = $('empty'); e.hidden = shown.length > 0;
    if (!shown.length) {
      const [t, s] = state.q ? ['No matches', 'Nothing in this list matches "' + state.q + '". Try All calls.'] : EMPTY[state.status] || EMPTY[''];
      e.replaceChildren(el('b', { textContent: t }), s);
    }
    let lastDay = '', card = null;
    const groups = {};
    for (const c of shown) { const d = dayLabel(c.started_at); groups[d] = (groups[d] || 0) + 1; }
    shown.forEach((c, i) => {
      const d = dayLabel(c.started_at);
      if (d !== lastDay) {
        lastDay = d; card = el('div', { className: 'group' });
        list.append(el('div', { className: 'group-h' }, el('span', { textContent: d }), el('span', { textContent: groups[d] + (groups[d] === 1 ? ' call' : ' calls') })), card);
      }
      const urgent = c.emergency_tier && c.follow_up_status === 'open';
      const multi = !state.office && state.offices.length > 1;
      const tone = urgent ? ' is-urgent' : '';
      const item = el('div', { className: 'item' + tone + (state.openId === c.id ? ' active' : '') + (state.cursor === i ? ' cursor' : ''), tabIndex: -1 },
        avatar(c),
        el('div', { style: 'min-width:0' },
          el('div', { className: 'l1' }, el('span', { className: 'name', textContent: callerName(c) }), c.caller_name ? el('span', { className: 'phone', textContent: fmtPhone(c.from_number) }) : null),
          el('div', { className: 'reason' }, reasonText(c), multi ? el('span', { className: 'loc', textContent: ' · ' + officeName(c.office_id) }) : null),
          c.summary ? el('div', { className: 'snip hide-sm', textContent: c.summary }) : null),
        el('div', { className: 'side-meta' },
          el('div', { className: 'badges' }, urgent ? el('span', { className: 'badge b-urgent', textContent: 'Urgent' }) : null, c.direction === 'outbound' ? el('span', { className: 'badge b-outreach', textContent: 'Outreach' }) : null, badge(c.follow_up_status)),
          el('span', { className: 'when', textContent: [fmtTime(c.started_at), fmtDur(c.duration_seconds)].filter(Boolean).join(' · ') })));
      item.onclick = () => { state.cursor = i; openCall(c.id); };
      card.append(item);
    });
  }
  const dollars = (n) => '$' + Math.round(n).toLocaleString('en-US');
  async function loadRevenue() {
    const r = await api('/api/revenue?days=30' + (state.office ? '&office_id=' + state.office : ''));
    const t = r.totals; const box = $('c-revenue');
    box.replaceChildren(
      tile('Appointments won', String(t.won), { sub: t.won_by_ai + ' booked by the AI · ' + t.won_by_team + ' by your team' }),
      tile('New patients', String(t.new_patients), { sub: 'last 30 days' }),
      tile('Estimated value', dollars(t.estimated_value), { sub: t.pipeline ? dollars(t.pipeline_value) + ' more in ' + t.pipeline + ' open requests' : 'estimate, last 30 days' }),
      tile('After-hours calls', String(t.after_hours), { sub: 'of ' + t.calls + ' answered' + (t.kept ? ' · ' + t.kept + ' visits moved, not lost' : '') }));
    box.hidden = false;
  }
  async function loadStats() {
    const base = state.office ? '&office_id=' + state.office : '';
    const [open, all] = await Promise.all([api('/api/calls?status=open&limit=200' + base), api('/api/calls?limit=200' + base)]);
    all.calls = all.calls.filter((c) => c.direction !== 'outbound' && c.direction !== 'sms'); // tiles count calls the AI answered; outreach has its own tab
    const dayKey = (t) => new Date(t).toDateString();
    const today = dayKey(Date.now()), yesterday = dayKey(Date.now() - 864e5);
    const week = [];
    for (let i = 6; i >= 0; i--) { const k = dayKey(Date.now() - i * 864e5); week.push(all.calls.filter((c) => c.started_at && dayKey(c.started_at) === k).length); }
    const nToday = week[6], nYest = all.calls.filter((c) => c.started_at && dayKey(c.started_at) === yesterday).length;
    const urgent = open.calls.filter((c) => c.emergency_tier).length;
    const oldest = open.calls.reduce((m, c) => (!m || c.started_at < m ? c.started_at : m), '');
    const weekAgo = Date.now() - 7 * 864e5;
    const booked7 = all.calls.filter((c) => c.follow_up_status === 'booked' && new Date(c.started_at) >= weekAgo).length;
    const answered = all.calls.filter((c) => c.started_at && dayKey(c.started_at) === today && c.outcome !== 'abandoned').length;
    const delta = nToday - nYest;
    $('c-stats').replaceChildren(
      tile('Needs follow-up', String(open.calls.length), { sub: open.calls.length ? 'oldest waiting ' + ago(oldest).replace(' ago', '') : 'all caught up' }),
      tile('Calls today', String(nToday), { pill: (delta > 0 ? '+' : '') + delta + ' vs yesterday', sub: answered + ' handled by the AI', spark: spark(week) }),
      tile('Booked', String(booked7), { sub: 'last 7 days' }),
      tile('Urgent', String(urgent), { urgent: urgent > 0, sub: urgent ? 'open emergencies, call first' : 'no open emergencies' }));
    const counts = { open: open.calls.length, all: all.calls.length };
    for (const c of all.calls) counts[c.follow_up_status] = (counts[c.follow_up_status] || 0) + (c.follow_up_status === 'open' ? 0 : 1);
    for (const s of document.querySelectorAll('[data-count]')) { const n = counts[s.dataset.count] || 0; s.textContent = n ? (n >= 200 ? '200+' : String(n)) : ''; }
    const nav = $('nav-open'); nav.textContent = String(open.calls.length); nav.hidden = !open.calls.length;
    state.baseTitle = (open.calls.length ? '(' + open.calls.length + ') ' : '') + 'Svaraa · Calls';
    if (!flashTimer) document.title = state.baseTitle;
  }

  // ---------- Export to CSV ----------
  function csvCell(v) {
    let t = v == null ? '' : String(v);
    if (/^[=+\\-@\\t\\r]/.test(t)) t = "'" + t; // stop spreadsheets treating text as a formula
    return /[",\\n\\r]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t;
  }
  async function exportCsv() {
    const btn = $('export-csv'); if (btn.disabled) return;
    const label = btn.textContent; btn.disabled = true; btn.textContent = 'Exporting…';
    try {
      let rows = [];
      while (rows.length < 2000) {
        const q = new URLSearchParams({ limit: '200', purpose: 'export' });
        if (state.office) q.set('office_id', state.office);
        if (state.status) q.set('status', state.status);
        if (rows.length) q.set('before', rows[rows.length - 1].started_at);
        const { calls } = await api('/api/calls?' + q);
        rows = rows.concat(calls);
        if (calls.length < 200) break;
      }
      rows = rows.slice(0, 2000).filter((c) => matches(c, state.q));
      const head = ['Date', 'Time', 'Caller name', 'Phone', 'Reason', 'Status', 'Urgent', 'Duration (sec)', 'Location', 'Summary'];
      const lines = [head].concat(rows.map((c) => {
        const d = c.started_at ? new Date(c.started_at) : null;
        return [d ? d.toLocaleDateString('en-CA') : '', d ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '', c.caller_name || '', c.from_number ? fmtPhone(c.from_number) : '',
          reasonText(c), STATUS_LABEL[c.follow_up_status || 'none'], c.emergency_tier ? 'Yes' : 'No', c.duration_seconds == null ? '' : Math.round(c.duration_seconds), officeName(c.office_id), c.summary || ''];
      }));
      const csv = '\\uFEFF' + lines.map((r) => r.map(csvCell).join(',')).join('\\r\\n') + '\\r\\n';
      const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
      const a = el('a', { href: url, download: 'svaraa-calls-' + new Date().toLocaleDateString('en-CA') + '.csv' });
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      btn.textContent = rows.length + (rows.length === 1 ? ' call' : ' calls') + ' exported';
    } catch (e) { btn.textContent = 'Export failed'; }
    setTimeout(() => { btn.textContent = label; btn.disabled = false; }, 2000);
  }

  // ---------- Urgent-call alerts ----------
  let flashTimer = 0, audioCtx = null, seen = null;
  const muted = () => { try { return localStorage.getItem('svaraa.mute') === '1'; } catch (e) { return false; } };
  function paintAlertControls() {
    const supported = 'Notification' in window, perm = supported ? Notification.permission : 'denied';
    $('alerts-btn').hidden = !supported;
    $('alerts-txt').textContent = perm === 'granted' ? 'Alerts on' : perm === 'denied' ? 'Alerts blocked' : 'Enable alerts';
    $('alerts-btn').disabled = perm !== 'default';
    $('mute-btn').setAttribute('aria-pressed', String(!muted()));
    $('mute-txt').textContent = muted() ? 'Sound off' : 'Sound on';
  }
  function unlockAudio() {
    try {
      if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      if (audioCtx.state === 'suspended') audioCtx.resume();
    } catch (e) { audioCtx = null; }
  }
  function chime() {
    if (muted() || !audioCtx) return;
    try {
      const t0 = audioCtx.currentTime;
      [[988, 0], [1319, 0.18]].forEach(([f, off]) => {
        const o = audioCtx.createOscillator(), g = audioCtx.createGain();
        o.type = 'sine'; o.frequency.value = f; o.connect(g); g.connect(audioCtx.destination);
        g.gain.setValueAtTime(0.0001, t0 + off); g.gain.exponentialRampToValueAtTime(0.25, t0 + off + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t0 + off + 0.4);
        o.start(t0 + off); o.stop(t0 + off + 0.45);
      });
    } catch (e) { /* no sound is fine */ }
  }
  function flashTitle() {
    if (flashTimer || (document.hasFocus() && !document.hidden)) return;
    let on = false;
    flashTimer = setInterval(() => { on = !on; document.title = on ? '● Urgent call' : (state.baseTitle || 'Svaraa · Calls'); }, 1000);
  }
  function stopFlash() {
    if (!flashTimer) return;
    clearInterval(flashTimer); flashTimer = 0; document.title = state.baseTitle || 'Svaraa · Calls';
  }
  function alertUrgent(c) {
    chime(); flashTitle();
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    try {
      const n = new Notification('Urgent call: ' + reasonText(c), { body: fmtTime(c.started_at), tag: 'urgent-' + c.id });
      n.onclick = () => { window.focus(); n.close(); location.hash = 'call=' + c.id; };
    } catch (e) { /* some browsers only allow notifications from a service worker */ }
  }
  async function pollOpenCalls() {
    if (state.view !== 'calls') return;
    const office = state.office;
    const q = new URLSearchParams({ status: 'open', limit: '20' });
    if (office) q.set('office_id', office);
    const { calls } = await api('/api/calls?' + q);
    if (office !== state.office) return; // office filter changed while fetching
    if (!seen || seen.office !== office) { seen = { office, ids: new Set(calls.map((c) => c.id)) }; return; } // first look: seed, never alert
    const fresh = calls.filter((c) => !seen.ids.has(c.id));
    if (!fresh.length) return;
    for (const c of fresh) seen.ids.add(c.id);
    const urgent = fresh.filter((c) => c.emergency_tier);
    if (urgent.length) alertUrgent(urgent[0]);
    refresh().catch(() => {});
  }
  function wireAlerts() {
    paintAlertControls();
    $('alerts-btn').onclick = () => { unlockAudio(); Notification.requestPermission().then(paintAlertControls, paintAlertControls); };
    $('mute-btn').onclick = () => {
      unlockAudio();
      try { localStorage.setItem('svaraa.mute', muted() ? '0' : '1'); } catch (e) { /* not remembered */ }
      paintAlertControls(); chime();
    };
    for (const ev of ['pointerdown', 'keydown']) document.addEventListener(ev, unlockAudio, { once: true });
    window.addEventListener('focus', stopFlash);
    document.addEventListener('visibilitychange', () => { if (!document.hidden && document.hasFocus()) stopFlash(); });
    window.addEventListener('hashchange', () => {
      const m = /call=([0-9a-f-]{36})/.exec(location.hash);
      if (m && m[1] !== state.openId) openCall(m[1]).catch(() => {});
    });
    setInterval(() => pollOpenCalls().catch(() => {}), 20000);
  }

  // ---------- Detail drawer ----------
  function transcriptView(text) {
    const turns = []; let cur = null;
    for (const ln of String(text).split('\\n')) {
      const m = /^(Agent|User):\\s*(.*)$/.exec(ln);
      if (m) {
        if (cur && cur.who === m[1]) { if (m[2].trim()) cur.text += ' ' + m[2].trim(); }  // merge split turns
        else { cur = { who: m[1], text: m[2].trim() }; turns.push(cur); }
      } else if (ln.trim()) { if (cur) cur.text += ' ' + ln.trim(); else { cur = { who: 'Agent', text: ln.trim() }; turns.push(cur); } }
    }
    const plain = turns.map((t) => (t.who === 'User' ? 'Caller: ' : 'AI: ') + t.text).join('\\n');
    const body = turns.some((t) => t.who === 'User')
      ? el('div', { className: 'tx-body' }, ...turns.map((t) => el('p', {}, el('b', { textContent: t.who === 'User' ? 'Caller:' : 'AI:' }), t.text)))
      : el('div', { className: 'tx-body' }, el('pre', { textContent: text }));
    const head = el('div', { className: 'tx-h' });
    if (navigator.clipboard) {
      const cp = el('button', { className: 'ghost', type: 'button', textContent: 'Copy transcript' });
      cp.onclick = () => navigator.clipboard.writeText(turns.length ? plain : String(text)).then(() => { cp.textContent = 'Copied'; });
      head.append(cp);
    }
    return el('div', { className: 'tx' }, head.childNodes.length ? head : null, body);
  }
  async function openCall(id) {
    state.openId = id; renderRows();
    location.hash = 'call=' + id;
    const { call, requests, messages, notes = [], history = [] } = await api('/api/calls/' + id);
    $('p-title').textContent = callerName(call);
    $('p-av').replaceWith(Object.assign(avatar(call, true), { id: 'p-av' }));
    $('p-sub').textContent = [fmtWhen(call.started_at), fmtDur(call.duration_seconds), call.caller_name ? fmtPhone(call.from_number) : ''].filter(Boolean).join(' · ');
    const quick = $('p-quick'); quick.replaceChildren();
    if (call.from_number) quick.append(el('a', { className: 'btn primary', href: 'tel:' + call.from_number, textContent: 'Call back ' + fmtPhone(call.from_number) }));
    if (call.from_number && navigator.clipboard) { const cp = el('button', { textContent: 'Copy number' }); cp.onclick = () => navigator.clipboard.writeText(fmtPhone(call.from_number)).then(() => { cp.textContent = 'Copied'; }); quick.append(cp); }
    quick.hidden = !quick.children.length;
    const body = $('p-body'); body.replaceChildren();
    const dl = el('dl');
    const row = (k, v) => { if (v == null || v === '') return; dl.append(el('dt', { textContent: k }), el('dd', {}, v)); };
    row('Status', badge(call.follow_up_status));
    row('Reason', reasonText(call));
    if (state.offices.length > 1) row('Location', officeName(call.office_id));
    if (call.emergency_tier) row('Urgency', el('span', { className: 'badge b-urgent', textContent: 'Tier ' + call.emergency_tier }));
    row('Language', call.language === 'es' ? 'Spanish' : null);
    if (call.follow_up_at && call.follow_up_status !== 'open') row('Updated', fmtWhen(call.follow_up_at));
    body.append(el('h3', { textContent: 'Details' }), dl);
    if (call.summary) body.append(el('h3', { textContent: 'Summary' }), el('div', { className: 'box', textContent: call.summary }));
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
        el('div', { className: 'name', textContent: (m.reason || '').replace(/_/g, ' ') + (m.urgency !== 'normal' ? ' · ' + m.urgency : '') }),
        el('div', { textContent: m.note || '' }),
        el('div', { className: 'meta', textContent: [m.caller_name, fmtPhone(m.callback_number)].filter(Boolean).join(' · ') })));
    }
    const noteList = el('div', { className: 'box' }); const actList = el('div', { className: 'act-list' });
    const noteErr = el('div', { className: 'meta' });
    const ACTION = { 'status:booked': 'marked Booked', 'status:called_back': 'marked Called back', 'status:closed': 'closed it', 'status:open': 'reopened it', note: 'added a note' };
    const drawNotes = () => {
      noteList.replaceChildren();
      if (!notes.length) noteList.append(el('div', { className: 'meta', textContent: 'No notes yet.' }));
      for (const n of notes) noteList.append(el('div', { className: 'note' },
        el('div', { className: 'meta', textContent: (n.by || 'Someone') + ' · ' + ago(n.at) }), el('div', { className: 't', textContent: n.text })));
      actList.replaceChildren();
      for (const h of history.slice(-20).reverse()) actList.append(el('div', { className: 'meta', textContent: (h.by || 'Someone') + ' ' + (ACTION[h.action] || h.action) + ' · ' + ago(h.at) }));
    };
    drawNotes();
    const noteText = el('textarea', { placeholder: 'Add a note for the team', maxLength: 1000, ariaLabel: 'Note' });
    const noteBtn = el('button', { textContent: 'Add note' });
    const sendNote = async () => {
      const text = noteText.value.trim(); if (!text || noteBtn.disabled) return;
      noteBtn.disabled = true; noteErr.textContent = '';
      try {
        const r = await api('/api/calls/' + id + '/notes', { method: 'POST', body: JSON.stringify({ text }) });
        notes.push(r.note); history.push({ at: r.note.at, by: r.note.by, action: 'note' }); noteText.value = ''; drawNotes();
      } catch (e) { noteErr.textContent = 'Could not save the note. Try again.'; }
      noteBtn.disabled = false;
    };
    noteBtn.onclick = sendNote;
    noteText.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); sendNote(); } });
    body.append(el('h3', { textContent: 'Notes' }), noteList, el('div', { className: 'note-form' }, noteText, noteBtn, noteErr));
    if (history.length) body.append(el('h3', { textContent: 'Activity' }), actList);

    if (call.has_recording) {
      const recBox = el('div', {});
      const play = el('button', { textContent: 'Play recording' });
      play.onclick = async () => {
        play.disabled = true; play.textContent = 'Loading...';
        try {
          const r = await api('/api/calls/' + id + '/recording');
          recBox.replaceChildren(el('audio', { className: 'rec', controls: true, autoplay: true, src: r.url }));
        } catch (e) { play.disabled = false; play.textContent = 'Play recording'; recBox.append(el('div', { className: 'meta', textContent: 'Recording not available right now.' })); }
      };
      recBox.append(play);
      body.append(el('h3', { textContent: 'Recording' }), recBox);
    }
    if (call.transcript) body.append(el('h3', { textContent: 'Transcript' }), transcriptView(call.transcript));

    const acts = $('p-actions'); acts.replaceChildren();
    const act = (status, label, primary) => { const b = el('button', { textContent: label, className: primary ? 'primary' : '' }); b.onclick = () => setStatus(id, status); acts.append(b); };
    if (call.follow_up_status !== 'booked') act('booked', 'Mark booked', true);
    if (call.follow_up_status !== 'called_back') act('called_back', 'Mark called back', call.follow_up_status === 'booked');
    if (call.follow_up_status !== 'closed') act('closed', 'Close, no action needed');
    if (['booked', 'called_back', 'closed'].includes(call.follow_up_status)) act('open', 'Reopen');
    $('panel').classList.add('open'); $('panel').setAttribute('aria-hidden', 'false'); $('scrim').classList.add('open');
  }
  function closePanel() {
    state.openId = null; $('panel').classList.remove('open'); $('panel').setAttribute('aria-hidden', 'true'); $('scrim').classList.remove('open');
    history.replaceState(null, '', location.pathname); renderRows();
  }
  async function setStatus(id, status) {
    await api('/api/calls/' + id + '/follow-up', { method: 'POST', body: JSON.stringify({ status }) });
    await refresh();
    await openCall(id);
  }
  function moveCursor(step) {
    if (!state.visible.length) return;
    state.cursor = Math.min(state.visible.length - 1, Math.max(0, state.cursor + step));
    if (state.openId) openCall(state.visible[state.cursor]).catch(() => {}); else renderRows();
    const n = document.querySelector('.item.cursor'); if (n) n.scrollIntoView({ block: 'nearest' });
  }

  // ---------- Admin: usage & cost (Svaraa staff only, PHI-free) ----------
  const money = (v) => v == null ? '–' : '$' + (v < 1 && v > 0 ? v.toFixed(3) : v.toFixed(2));
  const num = (v) => v == null ? '–' : Number(v).toLocaleString();
  const mmss = (s) => s == null ? '–' : Math.floor(s / 60) + ':' + String(Math.round(s % 60)).padStart(2, '0');
  const PRODUCT = { retell_voice_engine: 'Voice engine', platform_tts: 'Text-to-speech', elevenlabs_tts: 'Voice (ElevenLabs)', retell_platform: 'Retell platform',
    gpt_4_1: 'LLM (GPT-4.1)', gpt_6_1_terra: 'LLM (GPT 6.1 Terra)', 'gpt-6.1-terra': 'LLM (GPT 6.1 Terra)', 'gpt-4.1': 'LLM (GPT-4.1)', gpt_4_1_mini: 'LLM (GPT-4.1 mini)', llm_token_surcharge: 'LLM long-prompt surcharge', 'tell-1-text-testing': 'Retell test chats' };
  const ENDED = { user_hangup: 'Caller', agent_hangup: 'Agent', call_transfer: 'Transferred', inactivity: 'Silence', error_llm_websocket_open: 'Error' };
  async function loadAdmin() {
    if (!$('a-stats').children.length) $('a-stats').replaceChildren(el('div', { className: 'meta', textContent: 'Loading usage…' }));
    let u;
    try { u = await api('/api/admin/usage?days=' + state.days); }
    catch (e) { $('a-stats').replaceChildren(el('div', { className: 'meta', textContent: 'Could not load usage. Reload the page to try again. (' + e.message + ')' })); throw e; }
    const t = u.totals;
    // One bar per day in the range (empty days included), so a single busy day isn't one giant block.
    const seen = Object.fromEntries(u.by_day.map((d) => [d.date, d]));
    const days = [];
    for (let i = state.days - 1; i >= 0; i--) {
      const date = new Date(Date.now() - i * 864e5).toLocaleDateString('en-CA'); // local YYYY-MM-DD, like the server's office-time keys
      days.push(seen[date] || { date, calls: 0, minutes: 0, cost_usd: 0 });
    }
    const last = days.slice(-14);
    $('a-stats').replaceChildren(
      tile('Calls', num(t.calls), { sub: t.avg_duration_seconds ? 'avg ' + mmss(t.avg_duration_seconds) + ' each' : '', spark: spark(last.map((d) => d.calls)) }),
      tile('Minutes', num(t.minutes), { spark: spark(last.map((d) => d.minutes)) }),
      tile('Retell cost', money(t.cost_usd), { sub: t.calls_with_cost < t.calls ? (t.calls - t.calls_with_cost) + ' calls not priced yet' : 'all calls priced', spark: spark(last.map((d) => d.cost_usd || 0)) }),
      tile('Cost per call', money(t.cost_per_call_usd), { sub: t.cost_per_minute_usd != null ? money(t.cost_per_minute_usd) + ' per minute' : '' }),
      tile('LLM tokens', num(t.llm_tokens), { sub: t.avg_tokens_per_call != null ? num(t.avg_tokens_per_call) + ' per call (all turns)' : '' }),
      tile('Response latency', t.latency_p50_ms != null ? (t.latency_p50_ms / 1000).toFixed(2) + 's' : '–', { sub: 'median, caller stops → AI speaks' }),
      tile('Offices with calls', num(u.by_office.length)),
      tile('Early hang-ups', num(u.outcomes.abandoned || 0), { sub: 'caller left before talking' }));
    const max = Math.max(1, ...days.map((d) => d.calls));
    $('a-bars').replaceChildren(...days.map((d) => el('div', { className: 'col', title: d.date + ': ' + d.calls + ' calls, ' + d.minutes + ' min, ' + money(d.cost_usd) },
      d.calls && days.length <= 31 ? el('span', { className: 'v', textContent: String(d.calls) }) : null,
      el('div', { className: d.calls ? 'b' : 'b zero', style: d.calls ? 'height:' + Math.max(4, d.calls / max * 85) + '%' : '' }))));
    $('a-axis').replaceChildren(el('span', { textContent: days[0].date }), el('span', { textContent: days.length > 1 ? days[days.length - 1].date : '' }));
    $('a-products').replaceChildren(...(u.by_product.length ? u.by_product.map((p) => el('tr', {}, el('td', { textContent: PRODUCT[p.product] || p.product.replace(/_/g, ' ') }), el('td', { className: 'num', textContent: money(p.cost_usd) })))
      : [el('tr', {}, el('td', { className: 'muted', textContent: 'No priced calls yet' }))]));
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
  const BR_KINDS = [['new_patient_exam', 'New patient exams'], ['hygiene_recall', 'Cleanings and checkups'], ['emergency_exam', 'Emergency visits'], ['consult', 'Consultations'], ['follow_up', 'Follow-ups']];
  function fillSettings(s) {
    $('s-mode').textContent = s.booking_mode === 'live' ? 'Booking: live schedule' : 'Booking: requests (team confirms)';
    for (const k of TEXTS) $('f-' + k).value = s.dental[k] || '';
    for (const k of LISTS) $('f-' + k).value = (s.dental[k] || []).join('\\n');
    const tz = $('f-timezone'); tz.replaceChildren(...[...new Set([s.timezone, ...TZS])].filter(Boolean).map((z) => el('option', { value: z, textContent: z.replace('America/', '').replace('Pacific/', '').replace(/_/g, ' ') })));
    tz.value = s.timezone;
    $('f-default_language').value = s.dental.default_language || 'en';
    $('f-recording_enabled').checked = s.dental.recording_enabled !== false;
    $('f-oncall').checked = !!s.dental.on_call.enabled; $('f-oncall_number').value = s.dental.on_call.transfer_number || '';
    const tx = s.dental.texting || {}; $('f-tx_card').hidden = !state.isAdmin; $('f-tx_textback').checked = !!tx.missed_call_textback; $('f-tx_reminders').checked = !!tx.reminders;
    const vv = s.dental.visit_values || {};
    $('f-vv').replaceChildren(...BR_KINDS.map(([k, label]) => el('div', { className: 'field' }, el('label', { htmlFor: 'f-vv-' + k, textContent: label }),
      el('div', {}, '$ ', el('input', { type: 'number', id: 'f-vv-' + k, min: 0, max: 20000, step: 1, value: vv[k] ?? '', style: 'width:110px' })))));
    const br = s.dental.booking_rules || {}; const kinds = new Set(br.bookable_kinds || []);
    $('f-br_kinds').replaceChildren(...BR_KINDS.map(([k, label]) => el('label', { style: 'display:block' }, el('input', { type: 'checkbox', id: 'f-br-' + k, checked: kinds.has(k) }), ' ' + label)));
    $('f-br_cancel').checked = !!br.self_cancel; $('f-br_resched').checked = !!br.self_reschedule; $('f-br_hours').value = br.change_min_hours ?? 24;
    const stx = s.dental.staff_transfer || {}; $('f-staff_transfer').checked = !!stx.enabled; $('f-staff_transfer_number').value = stx.number || '';
    const ob = s.dental.outreach || {}; $('f-o_from').value = ob.from_number || ''; $('f-o_callback').value = ob.callback_number || ''; $('f-o_holidays').value = (ob.holidays || []).join('\\n');
    $('f-o_channels_row').hidden = !state.isAdmin; $('f-o_voice').checked = !!(ob.channels || {}).voice; $('f-o_sms').checked = !!(ob.channels || {}).sms;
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
    if (state.isAdmin) dental.texting = { missed_call_textback: $('f-tx_textback').checked, reminders: $('f-tx_reminders').checked };
    dental.visit_values = Object.fromEntries(BR_KINDS.map(([k]) => [k, $('f-vv-' + k).value]));
    dental.booking_rules = { bookable_kinds: BR_KINDS.map(([k]) => k).filter((k) => $('f-br-' + k).checked),
      self_cancel: $('f-br_cancel').checked, self_reschedule: $('f-br_resched').checked, change_min_hours: $('f-br_hours').value };
    dental.staff_transfer = { enabled: $('f-staff_transfer').checked, number: $('f-staff_transfer_number').value.trim() };
    dental.outreach = { from_number: $('f-o_from').value.trim(), callback_number: $('f-o_callback').value.trim(), holidays: $('f-o_holidays').value.split('\\n').map((x) => x.trim()).filter(Boolean),
      ...(state.isAdmin ? { channels: { voice: $('f-o_voice').checked, sms: $('f-o_sms').checked } } : {}) };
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

  // ---------- Insurance verification ----------
  const V_STATUS = { green: ['Ready', 'b-green'], yellow: ['Check before visit', 'b-yellow'], red: ['Problem', 'b-red'], none: ['No insurance', 'b-gray'] };
  const REVIEW = { verified: 'Verified by staff', needs_attention: 'Needs attention', called_payer: 'Called the payer' };
  const vBadge = (st) => { const [t, c] = V_STATUS[st] || [st, 'b-gray']; return el('span', { className: 'badge ' + c, textContent: t }); };
  const fmtDay = (ymd) => new Date(ymd + 'T12:00:00Z').toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric', timeZone: 'UTC' });
  const SRC = { '271': 'payer response', pms: 'from PMS', staff: 'staff', call: 'payer call' };
  const val = (f, fmt = (x) => x) => f && f.value != null ? el('span', {}, String(fmt(f.value)), el('span', { className: 'src', textContent: SRC[f.source] || f.source })) : el('span', { className: 'meta', textContent: 'Not in the response' });
  const usd = (n) => '$' + Number(n).toLocaleString();
  async function loadVerify() {
    const id = $('v-office').value || state.vOffice;
    if (!id) return;
    const r = await api('/api/verifications?office_id=' + encodeURIComponent(id));
    const counts = { green: 0, yellow: 0, red: 0, none: 0 };
    for (const x of r.sheets) counts[x.status] = (counts[x.status] || 0) + 1;
    $('v-stats').replaceChildren(tile('Visits checked', r.sheets.length), tile('Ready', counts.green), tile('Check before visit', counts.yellow), tile('Problems', counts.red));
    const sandbox = !!(state.vOffices.find((o) => o.id === id) || {}).verify_sandbox;
    $('v-lede').textContent = r.enabled ? 'Insurance checks for upcoming visits. Checked automatically each night; open a visit for the full breakdown.'
      : sandbox ? 'Test office: no practice system is connected, so nightly checks are off. "Run sandbox check" sends the 5 Stedi test members (fictional people) and shows what comes back.'
      : 'Insurance verification is not turned on for this office yet.';
    $('v-run').hidden = !r.enabled;
    $('v-sandbox').hidden = !sandbox;
    const canTry = !!(state.vOffices.find((o) => o.id === id) || {}).verify_try;
    $('v-try-open').hidden = !canTry; if (!canTry) $('v-try').hidden = true;
    const list = $('v-list'); list.replaceChildren();
    const byDay = new Map();
    for (const x of r.sheets) { if (!byDay.has(x.visit_date)) byDay.set(x.visit_date, []); byDay.get(x.visit_date).push(x); }
    for (const [day, rows] of byDay) {
      const card = el('div', { className: 'card' });
      for (const x of rows) {
        const why = x.review_status ? REVIEW[x.review_status] : (x.reasons || [])[0] || (x.reused ? 'Re-used a recent check' : 'Complete from the payer response');
        const row = el('div', { className: 'v-row', tabIndex: 0 },
          el('div', { className: 'when', textContent: fmtTime(x.visit_start) }),
          el('div', {}, el('div', { className: 'name', textContent: (x.patient_name || 'Patient') + (x.appointment_type ? ' · ' + x.appointment_type : '') }),
            el('div', { className: 'why', textContent: [x.payer_name, why].filter(Boolean).join(' · ') })),
          x.review_status === 'verified' ? el('span', { className: 'badge b-green', textContent: 'Verified' }) : vBadge(x.status));
        row.onclick = () => openSheet(id, x.id).catch(() => {});
        row.onkeydown = (e) => { if (e.key === 'Enter') row.onclick(); };
        card.append(row);
      }
      list.append(el('div', { className: 'v-day', textContent: fmtDay(day) }), card);
    }
    $('v-empty').hidden = r.sheets.length > 0;
    $('v-empty').replaceChildren(el('b', { textContent: 'No sheets yet' }), r.enabled ? 'Visits in the next few days are checked overnight. Use "Check now" to run it.'
      : sandbox || canTry ? 'Use "Check a patient" to try one of the Stedi test patients' + (sandbox ? ', or "Run sandbox check" for all five.' : '.') : 'Ask Svaraa to turn it on.');
  }
  async function openSheet(officeId, sheetId) {
    const { sheet: s } = await api('/api/verifications/' + officeId + '/' + encodeURIComponent(sheetId));
    state.openId = 'v:' + sheetId; // lets Escape and the scrim close the drawer
    $('p-title').textContent = s.patient?.name || 'Patient';
    $('p-av').replaceWith(Object.assign(el('span', { className: 'av big', textContent: String(s.patient?.name || '?')[0] }), { id: 'p-av' }));
    $('p-sub').textContent = [fmtDay(s.visit_date), fmtTime(s.visit_start), s.appointment_type].filter(Boolean).join(' · ');
    $('p-quick').replaceChildren(); $('p-quick').hidden = true;
    const body = $('p-body'); body.replaceChildren();
    const sec = (title, rows) => {
      const dl = el('dl');
      for (const [k, v] of rows) if (v != null) dl.append(el('dt', { textContent: k }), el('dd', {}, v));
      if (dl.children.length) body.append(el('h3', { textContent: title }), dl);
    };
    sec('Status', [['Result', vBadge(s.status)], ['Review', s.review ? REVIEW[s.review.status] + ' (' + s.review.by + ', ' + ago(s.review.at) + ')' : null],
      ['Checked', ago(s.checked_at) + (s.reused_from ? ' (re-used a recent check)' : '')]]);
    if ((s.reasons || []).length) body.append(el('div', { className: 'box' }, ...s.reasons.map((t) => el('div', { textContent: t }))));
    if ((s.call_for || []).length) body.append(el('h3', { textContent: 'Ask the payer' }), el('div', { className: 'box' }, ...s.call_for.map((t) => el('div', { textContent: '• ' + t }))));
    sec('Plan', [['Payer', s.payer?.name || '–'], ['Coverage', val(s.plan?.status, (x) => ({ active: 'Active', inactive: 'Not active', error: 'Payer error', unknown: 'Unknown', no_insurance: 'No insurance on file' }[x] || x))], ['Member ID', val(s.subscriber?.member_id)], ['Group', val(s.plan?.group_number)],
      ['Subscriber', s.subscriber?.name ? val(s.subscriber.name) : null], ['Relationship', s.subscriber?.relationship], ['Plan dates', s.plan?.begin?.value ? s.plan.begin.value + (s.plan.end?.value ? ' to ' + s.plan.end.value : '') : null]]);
    const m = s.money || {};
    sec('Maximums and deductible', [['Annual max', val(m.annual_max, usd)], ['Remaining', val(m.annual_max_remaining, usd)], ['Deductible', val(m.deductible, usd)],
      ['Deductible left', val(m.deductible_remaining, usd)], ['Ortho lifetime', m.ortho_lifetime_max ? val(m.ortho_lifetime_max, usd) : null]]);
    const LABELS = { preventive: 'Preventive', diagnostic: 'Diagnostic', basic: 'Basic (fillings)', endo: 'Endodontics', perio: 'Periodontics', oral_surgery: 'Oral surgery', major: 'Major (crowns)', ortho: 'Orthodontics' };
    const cov = Object.entries(s.coverage || {}).filter(([, f]) => f);
    const pays = (f) => (n) => (f.not_covered ? 'Not covered' : n + '%' + (f.range ? ' (' + f.range[0] + '–' + f.range[1] + '% by procedure)' : ''));
    sec('Plan pays', cov.length ? cov.map(([k, f]) => [LABELS[k] || k, val(f, pays(f))]) : [['All dental', val(s.general_coinsurance, (n) => n + '%')]]);
    if ((s.frequencies || []).length) sec('Frequencies', s.frequencies.map((f) => [f.code || f.service, f.rule]));
    const done = (s.history || []).filter((h) => h.last_date), next = (s.history || []).filter((h) => h.next_eligible);
    if (done.length) sec('Last done', done.map((h) => [h.code || h.service, h.last_date]));
    if (next.length) sec('Next eligible', next.map((h) => [h.code || h.service, h.next_eligible]));
    const L = s.limits || {};
    sec('Limits', [['Waiting periods', L.waiting_periods ? L.waiting_periods.value.join('; ') : null], ['Missing tooth', L.missing_tooth_clause ? L.missing_tooth_clause.value : null],
      ['Downgrades', L.downgrades ? L.downgrades.value.join('; ') : null], ['Not covered', L.not_covered ? L.not_covered.value.join(', ') : null],
      ['Age limits', L.age_limits ? L.age_limits.value.join('; ') : null],
      ['Other insurance', s.cob ? 'Payer says there may be other coverage' + (s.cob.other_payer ? ' (' + s.cob.other_payer + ')' : '') : null]]);
    if ((s.notes || []).length) body.append(el('h3', { textContent: 'Payer notes' }), el('div', { className: 'box' }, ...s.notes.map((t) => el('div', { textContent: t }))));
    const note = el('textarea', { placeholder: 'Note (e.g. who you spoke to and the reference number)', maxLength: 1000, ariaLabel: 'Review note' });
    body.append(el('h3', { textContent: 'Staff review' }), el('div', { className: 'note-form' }, note));
    const acts = $('p-actions'); acts.replaceChildren();
    const act = (status, label, primary) => { const b = el('button', { textContent: label, className: primary ? 'primary' : '' });
      b.onclick = async () => { b.disabled = true; await api('/api/verifications/' + officeId + '/' + encodeURIComponent(sheetId) + '/review', { method: 'POST', body: JSON.stringify({ status, note: note.value.trim() || undefined }) });
        await loadVerify(); await openSheet(officeId, sheetId); };
      acts.append(b); };
    act('verified', 'Mark verified', true); act('called_payer', 'I called the payer'); act('needs_attention', 'Needs attention');
    $('panel').classList.add('open'); $('panel').setAttribute('aria-hidden', 'false'); $('scrim').classList.add('open');
  }

  // ---------- Check a patient (test office, Stedi test key) ----------
  // Stedi's published dental test members (fictional). The last one has a wrong member ID on purpose.
  const TRY_PEOPLE = [
    { first_name: 'Falcon', last_name: 'Dent', dob: '1985-06-07', payer_id: 'AMTAS00425', member_id: '007007007' },
    { first_name: 'Aardvark', last_name: 'Dent', dob: '1970-12-12', payer_id: '84103', member_id: 'AFK987654321' },
    { first_name: 'Jaguar', last_name: 'Dent', dob: '1996-05-05', payer_id: '62308', member_id: 'U3141592653', procedure: 'D2740' },
    { first_name: 'James', last_name: 'Doe', dob: '1901-01-01', payer_id: '62308', member_id: 'U9876543210', procedure: 'D4341' },
    { first_name: 'Elephant', last_name: 'Dent', dob: '1984-02-29', payer_id: '10134', member_id: '88877788' },
    { first_name: 'Beaver', last_name: 'Dent', dob: '1969-06-28', payer_id: '52133', member_id: '404404404', procedure: 'preventive' },
    { first_name: 'Falcon', last_name: 'Dent', dob: '1985-06-07', payer_id: 'AMTAS00425', member_id: '123456789', bad: 'wrong member ID: shows the error' }
  ];
  const TRY_ERR = { stedi_key_not_test: 'Stedi is not in test mode, so manual checks are off.', not_a_test_office: 'Manual checks only run for the test office.', forbidden: 'Only Svaraa admins or the office owner can run this.' };
  function wireTry(opts, officeId) {
    if (!opts) return;
    const f = $('v-try'), payers = opts.payers || [];
    $('v-try-payer').replaceChildren(el('option', { value: '', textContent: 'Choose…' }), ...payers.map((p) => el('option', { value: p.id, textContent: p.label })));
    $('v-try-procs').replaceChildren(...(opts.categories || []).map((c) => el('option', { value: c.key, label: c.label })));
    const payerLabel = (id) => (payers.find((p) => p.id === id) || {}).label || id;
    const people = $('v-try-people');
    for (const p of TRY_PEOPLE) {
      const b = el('button', { type: 'button', className: p.bad ? 'bad' : '', textContent: p.first_name + ' ' + p.last_name + ' · ' + payerLabel(p.payer_id) + ' · ' + p.member_id + (p.procedure ? ' · ' + p.procedure : '') + (p.bad ? ' (' + p.bad + ')' : '') });
      b.onclick = () => { for (const k of ['first_name', 'last_name', 'dob', 'payer_id', 'member_id', 'procedure']) f.elements[k].value = p[k] || ''; clearErr(); f.elements.first_name.focus(); };
      people.append(b);
    }
    const st = $('v-try-status');
    const clearErr = () => { for (const s of f.querySelectorAll('[data-err]')) s.textContent = ''; st.className = ''; st.textContent = ''; };
    $('v-try-open').onclick = () => { f.hidden = !f.hidden; if (!f.hidden) f.elements.first_name.focus(); };
    $('v-try-close').onclick = () => { f.hidden = true; };
    f.onsubmit = async (e) => {
      e.preventDefault(); clearErr();
      const body = { office_id: officeId() };
      for (const k of ['first_name', 'last_name', 'dob', 'payer_id', 'member_id', 'procedure']) body[k] = f.elements[k].value.trim();
      const go = $('v-try-go'); go.disabled = true; go.textContent = 'Checking…'; st.textContent = 'Asking ' + payerLabel(body.payer_id) + '. Some payers take up to 20 seconds.';
      try {
        const r = await api('/api/verifications/try', { method: 'POST', body: JSON.stringify(body) });
        await loadVerify();
        if (r.errors && r.errors.length) { st.className = 'err'; st.textContent = 'Payer could not match this patient: ' + ((r.reasons || [])[0] || 'error ' + r.errors.join(', ')) + '. Sheet saved.'; }
        else { st.className = 'ok'; st.textContent = 'Done. Opening the sheet.'; }
        await openSheet(body.office_id, r.sheet_id);
      } catch (err) {
        const b = err.body || {};
        st.className = 'err';
        if (b.error === 'invalid') { for (const [k, m] of Object.entries(b.errors || {})) { const s = f.querySelector('[data-err="' + k + '"]'); if (s) s.textContent = m; } st.textContent = 'Fix the fields marked in red.'; }
        else if (b.error === 'stedi_error') st.textContent = 'Stedi refused the request (' + b.code + '). In test mode only the listed test patients work.';
        else st.textContent = TRY_ERR[b.error] || 'Could not run the check (' + err.message + ')';
      }
      go.disabled = false; go.textContent = 'Check insurance';
    };
  }

  function setView(v) {
    if (state.view === 'settings' && v !== 'settings' && dirty && !confirmLeave()) return;
    state.view = v;
    for (const b of $('tabs').children) b.setAttribute('aria-pressed', String(b.dataset.view === v));
    $('app').hidden = v !== 'calls'; $('admin').hidden = v !== 'admin'; $('settings').hidden = v !== 'settings'; $('verify').hidden = v !== 'verify'; $('outreach').hidden = v !== 'outreach';
    if (v === 'verify') loadVerify().catch((e) => { $('v-empty').hidden = false; $('v-empty').textContent = 'Could not load insurance checks (' + e.message + ')'; });
    $('office').parentNode.style.visibility = v === 'calls' || v === 'outreach' ? '' : 'hidden';
    if (v === 'outreach') loadOutreach().catch((e) => { const b = $('o-banner'); b.hidden = false; b.textContent = 'Could not load outreach (' + e.message + ')'; });
    if (v === 'admin') loadAdmin().catch(() => {});
    if (v === 'settings') loadSettings().catch((e) => { $('s-status').className = 'err'; $('s-status').textContent = 'Could not load settings (' + e.message + ')'; });
  }
  // Inline notice instead of window.confirm (no blocking dialogs).
  function confirmLeave() {
    const st = $('s-status'); st.className = 'err'; st.textContent = 'You have unsaved changes. Save them, or click the tab again to discard.';
    dirty = false; return false;
  }

${OUTREACH_JS}
  // ---------- Boot ----------
  async function boot() {
    const me = await api('/api/me');
    state.offices = me.offices; state.isAdmin = !!me.is_admin; state.editable = me.editable_offices || [];
    $('who').textContent = me.email; $('who').title = me.email;
    $('me-av').textContent = String(me.email || '?')[0].toUpperCase();
    const sel = $('office');
    if (me.offices.length > 1) sel.append(el('option', { value: '', textContent: 'All locations (' + me.offices.length + ')' }));
    for (const o of me.offices) sel.append(el('option', { value: o.id, textContent: o.name }));
    sel.parentNode.hidden = me.offices.length === 0;
    state.office = me.offices.length === 1 ? me.offices[0].id : '';
    sel.onchange = () => { state.office = sel.value; if (state.view === 'outreach') { $('o-back').click(); } else refresh(); };
    for (const chip of $('filters').children) chip.onclick = () => {
      for (const c of $('filters').children) c.setAttribute('aria-pressed', String(c === chip));
      state.status = chip.dataset.status; state.cursor = -1; loadCalls();
    };
    $('q').oninput = () => { state.q = $('q').value.trim(); state.cursor = -1; renderRows(); };
    $('loadmore').onclick = () => loadCalls(true);
    $('export-csv').onclick = exportCsv;
    wireAlerts();
    $('p-close').onclick = closePanel;
    $('scrim').onclick = closePanel; // click outside the drawer closes it
    document.addEventListener('keydown', (e) => {
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);
      if (e.key === 'Escape') { if (state.openId) closePanel(); else if (typing) e.target.blur(); return; }
      if (typing || e.metaKey || e.ctrlKey || e.altKey || state.view !== 'calls') return;
      if (e.key === '/') { e.preventDefault(); $('q').focus(); }
      else if (e.key === 'j' || e.key === 'ArrowDown') { e.preventDefault(); moveCursor(1); }
      else if (e.key === 'k' || e.key === 'ArrowUp') { e.preventDefault(); moveCursor(-1); }
      else if (e.key === 'Enter' && state.cursor >= 0 && !state.openId) openCall(state.visible[state.cursor]).catch(() => {});
    });
    $('signout').onclick = signOut;
    $('notice').hidden = true;
    const vOffices = me.offices.filter((o) => o.verification || o.verify_sandbox);
    state.vOffices = vOffices;
    const views = { calls: me.offices.length > 0, outreach: me.offices.length > 0, verify: vOffices.length > 0, settings: state.editable.length > 0, admin: state.isAdmin };
    if (vOffices.length) {
      const vo = $('v-office');
      vo.replaceChildren(...vOffices.map((o) => el('option', { value: o.id, textContent: o.name })));
      vo.hidden = vOffices.length < 2; state.vOffice = vOffices[0].id;
      vo.onchange = () => loadVerify().catch(() => {});
      $('v-run').onclick = async () => {
        const b = $('v-run'); b.disabled = true; b.textContent = 'Checking…';
        try { await api('/api/verifications/run', { method: 'POST', body: JSON.stringify({ office_id: vo.value || state.vOffice }) }); await loadVerify(); }
        catch (e) { $('v-lede').textContent = 'Could not run the check (' + e.message + ')'; }
        b.disabled = false; b.textContent = 'Check now';
      };
      $('v-sandbox').onclick = async () => {
        const b = $('v-sandbox'); b.disabled = true; b.textContent = 'Checking…';
        try {
          const { summary: s } = await api('/api/verifications/sandbox', { method: 'POST', body: JSON.stringify({ office_id: vo.value || state.vOffice }) });
          await loadVerify();
          if (s.failed) $('v-lede').textContent = s.checked + ' of 5 sandbox checks came back; ' + s.failed + ' failed (' + (s.errors || []).join(', ') + ').';
        } catch (e) { $('v-lede').textContent = 'Could not run the sandbox check (' + e.message + ')'; }
        b.disabled = false; b.textContent = 'Run sandbox check';
      };
      wireTry(me.try_options, () => vo.value || state.vOffice);
    }
    wireOutreach();
    for (const b of $('tabs').children) { b.hidden = !views[b.dataset.view]; b.onclick = () => setView(b.dataset.view); }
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
    $('c-stats').replaceChildren(...['Needs follow-up', 'Calls today', 'Booked', 'Urgent'].map((l) => tile(l, '–')));
    await refresh();
    pollOpenCalls().catch(() => {}); // seeds the seen set
    const m = /call=([0-9a-f-]{36})/.exec(location.hash);
    if (m) openCall(m[1]).catch(() => {});
    setInterval(() => { if (document.hidden) return;
      (state.view === 'admin' ? loadAdmin() : state.view === 'verify' ? loadVerify() : state.view === 'outreach' ? (oDetail ? openCampaign(oDetail.campaign.id) : loadOutreach()) : refresh()).catch(() => {}); }, 60000);
  }
  // Revenue tiles are extra: if they fail, the inbox still loads and the row just hides.
  const refresh = () => Promise.all([loadCalls(), loadStats(), loadRevenue().catch(() => { $('c-revenue').hidden = true; })]);
  boot().catch((e) => { $('notice').hidden = false; $('notice').textContent = 'Could not load your calls. Refresh to try again. (' + e.message + ')'; });
})();
</script>
</body>
</html>`;
}

module.exports = { dashboardPage };
