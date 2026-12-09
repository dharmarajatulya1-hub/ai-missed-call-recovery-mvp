/**
 * Outreach tab for the dashboard (src/dashboard/page.js injects these strings).
 * The JS runs inside page.js's IIFE and uses its helpers: $, el, api, state, tile, fmtPhone,
 * fmtWhen, accessToken. Written as String.raw with no template syntax inside, so backslashes
 * and quotes stay literal.
 */

const OUTREACH_CSS = String.raw`
  .o-banner { border-radius:var(--r-md); padding:12px 16px; margin-bottom:12px; background:var(--amber-soft); color:var(--amber); font-weight:500; }
  .o-banner.live { background:var(--green-soft); color:var(--green); }
  .o-list { display:flex; flex-direction:column; gap:12px; }
  .o-camp { padding:16px; display:grid; grid-template-columns:minmax(0,1fr) auto; gap:8px 16px; align-items:center; cursor:pointer; }
  .o-camp:hover { background:var(--hover); }
  .o-camp .t { font-weight:600; }
  .o-nums { display:flex; gap:16px; flex-wrap:wrap; font-size:var(--t-meta); color:var(--ink-2); grid-column:1 / -1; }
  .o-nums b { color:var(--ink); font-variant-numeric:tabular-nums; margin-right:4px; }
  .o-actions { display:flex; gap:8px; }
  .o-new { padding:24px; margin-bottom:12px; overflow:visible; }
  .o-new .row { display:flex; gap:12px; flex-wrap:wrap; align-items:center; margin-bottom:12px; }
  .o-new label.att { display:flex; gap:10px; align-items:flex-start; font-size:var(--t-meta); color:var(--ink-2); max-width:720px; margin:8px 0 16px; }
  .o-new label.att input { margin-top:2px; }
  .o-result { font-size:var(--t-meta); margin-top:12px; white-space:pre-wrap; }
  .o-result.err { color:var(--red); }
  .b-running { background:var(--green-soft); color:var(--green); }
  .b-paused, .b-draft { background:var(--amber-soft); color:var(--amber); }
  .b-completed, .b-cancelled { background:var(--tile); color:var(--ink-2); }
  .b-outreach { background:var(--blue-soft); color:var(--blue); }
  .o-back { margin-bottom:12px; }
  .o-table td { padding:8px 16px; }
`;

const OUTREACH_HTML = String.raw`
  <section id="outreach" hidden>
    <div id="o-main">
      <div class="page-head">
        <div class="t"><h1>Outreach</h1><p class="lede">Reach patients who are overdue for a cleaning or have treatment that was never scheduled. Replies and booking requests land in Calls.</p></div>
        <button class="primary" id="o-new-btn" type="button" hidden>New campaign</button>
      </div>
      <div class="o-banner" id="o-banner" hidden></div>
      <div class="card o-new" id="o-new" hidden>
        <h4 style="padding:0;margin:0 0 12px">New campaign from a practice report</h4>
        <p class="meta" style="margin:0 0 16px">Export the recall list or unscheduled-treatment list from Open Dental, Dentrix or Eaglesoft as CSV and drop it here. We keep each patient's first and last name, phone, birthday (if the file has one) and provider. Fees, procedure codes and teeth are dropped and never used on calls. Anyone with an upcoming appointment is skipped.</p>
        <div class="row">
          <select id="o-office" aria-label="Office"></select>
          <input type="text" id="o-name" placeholder="Campaign name (optional)" maxlength="80" style="flex:1;min-width:220px">
        </div>
        <div class="row"><select id="o-channel" aria-label="How to reach patients"></select><input type="file" id="o-files" accept=".csv,.txt,.tsv,text/csv" multiple></div>
        <label class="att"><input type="checkbox" id="o-attest"><span id="o-attest-text"></span></label>
        <div class="row"><button class="primary" id="o-import" type="button">Import patients</button><button class="ghost" id="o-cancel" type="button">Cancel</button></div>
        <div class="o-result" id="o-result"></div>
      </div>
      <div class="o-list" id="o-list"></div>
      <div class="empty" id="o-empty" hidden><b>No campaigns yet</b>Upload a recall or unscheduled-treatment report to start one.</div>
    </div>
    <div id="o-detail" hidden>
      <button class="ghost o-back" id="o-back" type="button">← All campaigns</button>
      <div class="page-head">
        <div class="t"><h1 id="o-d-title"></h1><p class="lede" id="o-d-sub"></p></div>
        <div class="o-actions" id="o-d-actions"></div>
      </div>
      <div class="stats" id="o-d-stats"></div>
      <p class="meta" id="o-d-blocked" style="margin:0 0 12px"></p>
      <div class="toolbar"><div class="seg" id="o-d-filter"></div></div>
      <div class="card"><table class="o-table"><thead><tr><th>Patient</th><th>Phone</th><th class="hide-sm">Type</th><th>Status</th><th class="num hide-sm">Calls</th><th class="hide-sm">Last / next</th></tr></thead><tbody id="o-d-rows"></tbody></table>
        <div class="empty" id="o-d-empty" hidden>Nobody in this list.</div></div>
    </div>
  </section>
`;

const OUTREACH_JS = String.raw`
  // ---------- Outreach (reactivation campaigns) ----------
  const O_TYPE = { hygiene_recall: 'Recall', unscheduled_treatment: 'Unscheduled treatment', lapsed_patient: 'Lapsed patient' };
  const O_STATUS = { queued: 'Queued', dialing: 'Calling now', requested: 'Booking request', callback: 'Call back', answered: 'Talked, no booking',
    voicemail: 'Voicemail', no_answer: 'No answer', opted_out: 'Opted out', wrong_person: 'Wrong number', failed: 'Call failed', blocked: 'Not called' };
  const O_BLOCK = { no_consent: 'no consent on file', opted_out: 'opted out before', invalid_phone: 'not a valid number', already_scheduled: 'already scheduled',
    inactive_patient: 'inactive', no_written_consent: 'needs written consent' };
  const O_CAMP = { draft: 'Ready to start', running: 'Calling', paused: 'Paused', completed: 'Finished', cancelled: 'Cancelled' };
  const O_FILTERS = [['', 'All'], ['requested', 'Booking requests'], ['callback', 'Call back'], ['queued', 'Queued'], ['voicemail', 'Voicemail'], ['no_answer', 'No answer'], ['opted_out', 'Opted out'], ['blocked', 'Not called']];
  let oData = null; let oDetail = null; let oFilter = '';

  function oVoiceOffices() { return Object.entries(oData.channels || {}).filter(([, c]) => c.voice).map(([id]) => id); }
  function oBanner(st) {
    const b = $('o-banner'); b.hidden = false; b.className = 'o-banner';
    if (!oVoiceOffices().length) b.textContent = 'Text-message outreach starts once text approval (A2P / toll-free) comes through. You can import and review campaigns now. AI calls are off for this office.';
    else if (!st.enabled) b.textContent = 'Calling is switched off. You can import and prepare campaigns, but nobody is called until Svaraa switches calling on.';
    else if (!st.live) b.textContent = 'Test mode: only ' + st.test_numbers + ' approved test number' + (st.test_numbers === 1 ? '' : 's') + ' will be called. Real patients stay queued.';
    else if (!st.agent_configured) b.textContent = 'The outreach voice agent is not set up yet.';
    else { b.className = 'o-banner live'; b.textContent = 'Calling is on: up to ' + st.per_tick + ' calls every 5 minutes per office, 9am to 8pm Monday to Saturday in the office time zone.'; }
  }
  function oBadge(s) { return el('span', { className: 'badge b-' + s, textContent: O_CAMP[s] || s }); }
  function oActions(c, canManage, after) {
    const box = el('div', { className: 'o-actions' });
    if (!canManage) return box;
    const act = (label, status, primary) => {
      const b = el('button', { type: 'button', className: primary ? 'primary' : '', textContent: label });
      b.onclick = async (e) => { e.stopPropagation(); b.disabled = true;
        try { await api('/api/campaigns/' + c.id + '/status', { method: 'POST', body: JSON.stringify({ status }) }); await after(); }
        catch (err) { b.disabled = false; b.textContent = 'Failed, retry'; } };
      return b;
    };
    if ((c.channel || 'voice') === 'sms' && ['draft', 'paused'].includes(c.status)) {
      box.append(el('span', { className: 'meta', textContent: 'Texts start after text approval' }));
      if (c.status === 'draft') box.append(act('Cancel', 'cancelled'));
      return box;
    }
    if (c.status === 'draft') box.append(act('Start calling', 'running', true));
    if (c.status === 'paused') box.append(act('Resume', 'running', true));
    if (c.status === 'running') box.append(act('Pause', 'paused'));
    if (['draft', 'running', 'paused'].includes(c.status)) box.append(act('Cancel', 'cancelled'));
    return box;
  }
  function oNums(s) {
    const n = (v, l) => el('span', {}, el('b', { textContent: String(v) }), l);
    return el('div', { className: 'o-nums' }, n(s.total, 'patients'), n(s.called, 'called'), n(s.reached, 'reached'), n(s.requested, 'booking requests'),
      n(s.callback, 'call backs'), n(s.voicemail, 'voicemail'), n(s.opted_out, 'opted out'), n(s.blocked, 'not called'), n(s.queued, 'queued'));
  }
  async function loadOutreach() {
    const q = state.office ? '?office_id=' + state.office : '';
    oData = await api('/api/outreach' + q);
    oBanner(oData.status);
    const voiceOk = oVoiceOffices();
    $('o-channel').replaceChildren(el('option', { value: 'sms', textContent: 'Text messages' }),
      ...(voiceOk.length ? [el('option', { value: 'voice', textContent: 'AI phone calls' })] : []));
    $('o-channel').hidden = !voiceOk.length;
    $('o-attest-text').textContent = oData.attestation_text;
    $('o-new-btn').hidden = !oData.can_manage.length;
    const so = $('o-office');
    so.replaceChildren(...oData.can_manage.map((id) => el('option', { value: id, textContent: officeName(id) || 'Office' })));
    so.hidden = oData.can_manage.length < 2;
    const list = $('o-list'); list.replaceChildren();
    $('o-empty').hidden = oData.campaigns.length > 0;
    for (const c of oData.campaigns) {
      const multi = !state.office && state.offices.length > 1;
      const card = el('div', { className: 'card o-camp' },
        el('div', {}, el('div', { className: 't' }, c.name, ' ', oBadge(c.status), ' ', el('span', { className: 'pill', textContent: c.channel === 'sms' ? 'Texts' : 'AI calls' })),
          el('div', { className: 'meta', textContent: [multi ? officeName(c.office_id) : '', 'Imported ' + fmtWhen(c.created_at) + (c.created_by ? ' by ' + c.created_by : ''),
            (c.sources || []).map((x) => x.vendor + ' ' + x.report).join(', '), c.consent_attested ? '' : 'no consent confirmation'].filter(Boolean).join(' · ') })),
        oActions(c, oData.can_manage.includes(c.office_id), loadOutreach), oNums(c.summary));
      card.onclick = () => openCampaign(c.id);
      list.append(card);
    }
  }
  async function readFile(f) { return { name: f.name, text: await f.text() }; }
  async function importCampaign() {
    const r = $('o-result'); r.className = 'o-result'; r.textContent = 'Importing…';
    const files = [...$('o-files').files];
    if (!files.length) { r.className = 'o-result err'; r.textContent = 'Choose at least one CSV file.'; return; }
    const body = { office_id: $('o-office').value, name: $('o-name').value, attest: $('o-attest').checked, channel: $('o-channel').value || 'sms', files: await Promise.all(files.map(readFile)) };
    const res = await fetch('/api/campaigns', { method: 'POST', body: JSON.stringify(body), headers: { authorization: 'Bearer ' + await accessToken(), 'content-type': 'application/json' } });
    const out = await res.json().catch(() => ({}));
    const lines = (out.files || []).map((f) => f.error ? f.file + ': could not read (' + f.error.replace(/_/g, ' ') + ')'
      : f.file + ': ' + f.vendor + ' ' + f.report + ', ' + f.rows + ' rows, ' + f.added + ' patients added' +
        (f.skipped.already_scheduled ? ', ' + f.skipped.already_scheduled + ' already scheduled' : '') +
        (f.skipped.no_phone ? ', ' + f.skipped.no_phone + ' without a phone' : '') + (f.skipped.duplicate ? ', ' + f.skipped.duplicate + ' duplicates' : ''));
    if (!res.ok) { r.className = 'o-result err'; r.textContent = (out.error === 'no_patients' ? 'No callable patients found.' : out.error === 'too_large' ? out.message : 'Import failed (' + (out.error || res.status) + ').') + (lines.length ? '\n' + lines.join('\n') : ''); return; }
    r.textContent = 'Imported ' + out.added + ' patients.' + (body.channel === 'voice' ? ' Review the campaign, then press Start calling.' : ' Texts go out once text approval comes through.') + '\n' + lines.join('\n') + (out.warning ? '\n' + out.warning : '');
    $('o-files').value = ''; $('o-name').value = ''; $('o-attest').checked = false;
    await loadOutreach();
  }
  async function openCampaign(id) {
    oDetail = await api('/api/campaigns/' + id);
    $('o-main').hidden = true; $('o-detail').hidden = false;
    renderCampaign();
  }
  function renderCampaign() {
    const { campaign: c, summary: s } = oDetail;
    $('o-d-title').replaceChildren(c.name + ' ', oBadge(c.status));
    $('o-d-sub').textContent = (c.sources || []).map((x) => x.file).join(', ') + ' · ' + (c.consent_attested ? 'consent confirmed by ' + c.attested_by : 'no consent confirmation: only patients with recorded consent are called') + ' · up to ' + c.max_attempts + ' tries each';
    $('o-d-actions').replaceChildren(oActions(c, oDetail.can_manage, () => openCampaign(c.id)));
    $('o-d-stats').replaceChildren(tile('Patients', String(s.total), { sub: s.queued + ' queued' + (s.retrying ? ' (' + s.retrying + ' to retry)' : '') }), tile('Called', String(s.called), { sub: s.reached + ' reached a person' }),
      tile('Booking requests', String(s.requested), { sub: 'in Calls, needs follow-up' }), tile('Call backs', String(s.callback)),
      tile('Voicemail', String(s.voicemail), { sub: s.no_answer + ' no answer' }), tile('Opted out', String(s.opted_out)), tile('Not called', String(s.blocked)));
    const br = Object.entries(s.blocked_reasons || {});
    $('o-d-blocked').textContent = br.length ? 'Not called: ' + br.map(([k, v]) => v + ' ' + (O_BLOCK[k] || k.replace(/_/g, ' '))).join(', ') + '.' : '';
    const seg = $('o-d-filter');
    seg.replaceChildren(...O_FILTERS.map(([k, label]) => {
      const n = !k ? s.total : k === 'voicemail' ? s.voicemail : k === 'no_answer' ? s.no_answer : (s.by_status[k] || 0);
      const b = el('button', { type: 'button', textContent: label + ' ' }, el('span', { className: 'c', textContent: String(n) }));
      b.setAttribute('aria-pressed', String(oFilter === k)); b.onclick = () => { oFilter = k; renderCampaign(); };
      return b;
    }));
    const inFilter = (t) => !oFilter || t.status === oFilter || (t.status === 'queued' && t.last_result === oFilter && ['voicemail', 'no_answer'].includes(oFilter));
    const rows = oDetail.targets.filter(inFilter).slice(0, 1000);
    $('o-d-empty').hidden = rows.length > 0;
    $('o-d-rows').replaceChildren(...rows.map((t) => el('tr', {},
      el('td', {}, (t.first_name + ' ' + (t.last_name || '')).trim(), t.pms_ref ? el('div', { className: 'meta', textContent: 'Chart ' + t.pms_ref }) : null),
      el('td', { textContent: fmtPhone(t.phone) }),
      el('td', { className: 'hide-sm', textContent: O_TYPE[t.campaign] || t.campaign }),
      el('td', {}, t.status === 'queued' && t.attempts ? 'Will retry' : (O_STATUS[t.status] || t.status),
        t.block_reason ? el('div', { className: 'meta', textContent: O_BLOCK[t.block_reason] || t.block_reason })
          : t.status === 'queued' && t.last_result ? el('div', { className: 'meta', textContent: (O_STATUS[t.last_result] || t.last_result.replace(/_/g, ' ')) + ' last time' }) : null),
      el('td', { className: 'num hide-sm', textContent: String(t.attempts) }),
      el('td', { className: 'hide-sm meta', textContent: [t.last_attempt_at ? 'last ' + fmtWhen(t.last_attempt_at) : '', t.status === 'queued' && t.attempts ? 'next ' + fmtWhen(t.next_attempt_at) : ''].filter(Boolean).join(' · ') }))));
  }
  function wireOutreach() {
    $('o-new-btn').onclick = () => { $('o-new').hidden = false; $('o-result').textContent = ''; };
    $('o-cancel').onclick = () => { $('o-new').hidden = true; };
    $('o-import').onclick = () => importCampaign().catch((e) => { $('o-result').className = 'o-result err'; $('o-result').textContent = 'Import failed (' + e.message + ')'; });
    $('o-back').onclick = () => { $('o-detail').hidden = true; $('o-main').hidden = false; oDetail = null; oFilter = ''; loadOutreach().catch(() => {}); };
  }
`;

module.exports = { OUTREACH_CSS, OUTREACH_HTML, OUTREACH_JS };
