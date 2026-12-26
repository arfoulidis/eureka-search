export function dashboardHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Eureka Search — Admin Dashboard</title>
<style>
:root{--bg:#f8fafc;--card:#fff;--text:#0f172a;--muted:#64748b;--border:#e2e8f0;--accent:#1d4ed8;--danger:#dc2626;--ok:#059669}
*{box-sizing:border-box}
body{margin:0;font-family:system-ui,-apple-system,sans-serif;background:var(--bg);color:var(--text);line-height:1.45}
header{background:var(--card);border-bottom:1px solid var(--border);padding:14px 20px;display:flex;flex-wrap:wrap;gap:12px;align-items:center;justify-content:space-between}
header h1{margin:0;font-size:18px;font-weight:700}
.bar{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
input,select,button{font:inherit;padding:7px 10px;border:1px solid var(--border);border-radius:6px;background:#fff;color:var(--text)}
button{cursor:pointer}
button.primary{background:var(--accent);color:#fff;border-color:var(--accent)}
button.danger{color:var(--danger);border-color:#fecaca}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
main{max-width:1200px;margin:0 auto;padding:20px}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px;margin-bottom:20px}
.kpi{background:var(--card);border:1px solid var(--border);border-radius:8px;padding:14px}
.kpi .lbl{font-size:12px;color:var(--muted);text-transform:uppercase;letter-spacing:.04em}
.kpi .val{font-size:24px;font-weight:700;margin-top:4px}
[role=tablist]{display:flex;gap:4px;overflow-x:auto;border-bottom:1px solid var(--border);margin-bottom:16px}
[role=tab]{position:relative;border:0;border-radius:0;background:transparent;padding:10px 14px;color:var(--muted);font-weight:600;flex:none}
[role=tab][aria-selected=true]{color:var(--accent)}
[role=tab][aria-selected=true]::after{content:"";position:absolute;inset:auto 0 0;border-block-end:3px solid var(--accent)}
[role=tabpanel][hidden]{display:none}
.card{background:var(--card);border:1px solid var(--border);border-radius:8px;padding:16px;margin-bottom:16px}
.table-wrapper{overflow:auto;max-inline-size:100%;max-block-size:min(520px,75vh);container-type:inline-size;border:1px solid var(--border);border-radius:8px;background:var(--card)}
table{width:100%;border-collapse:separate;border-spacing:0;font-size:14px}
caption{text-align:left;padding:10px 12px;font-weight:700;color:var(--muted);font-size:13px}
thead th{position:sticky;inset-block-start:0;background:#f1f5f9;z-index:1;text-align:left;padding:10px 12px;border-bottom:1px solid var(--border)}
tbody td,tbody th{padding:10px 12px;border-bottom:1px solid var(--border);text-align:left;font-weight:400}
tbody th{font-weight:600}
@container (width < 600px){
  table,thead,tbody,tr,th,td{display:block}
  thead{display:none}
  tr{border-bottom:2px solid var(--border);padding:8px}
  td,th{border:0;padding:4px 6px}
  td[data-lbl]::before{content:attr(data-lbl) ": ";font-weight:600;color:var(--muted)}
}
.row{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:10px}
.muted{color:var(--muted);font-size:13px}
.err{color:var(--danger);font-size:13px;margin:8px 0}
.pill{display:inline-block;padding:2px 8px;border-radius:999px;font-size:12px;background:#e0e7ff;color:#1e40af}
.pill.ok{background:#d1fae5;color:#065f46}.pill.bad{background:#fee2e2;color:#991b1b}
dialog:modal{overscroll-behavior:contain;border:1px solid var(--border);border-radius:10px;padding:20px;max-width:440px;width:92vw}
dialog::backdrop{overflow:hidden;overscroll-behavior:contain;background:rgba(15,23,42,.45)}
pre{background:#0f172a;color:#e2e8f0;padding:12px;border-radius:8px;overflow:auto;font-size:12px;max-height:360px}
</style>
</head>
<body>
<header>
  <h1>Eureka Search Admin</h1>
  <div class="bar">
    <input id="key" type="password" placeholder="Admin or tenant key" aria-label="API Key">
    <button id="saveKey" type="button" class="primary">Connect</button>
    <select id="tenant" aria-label="Tenant"></select>
    <select id="days" aria-label="Window">
      <option value="7">7 days</option>
      <option value="30" selected>30 days</option>
      <option value="90">90 days</option>
    </select>
    <button id="refresh" type="button">Refresh</button>
  </div>
</header>
<main>
  <p id="msg" class="err" role="status" aria-live="polite"></p>
  <section class="kpis" id="kpis"></section>

  <div role="tablist" aria-label="Dashboard sections">
    <button type="button" role="tab" id="t-top" aria-selected="true">Top Queries</button>
    <button type="button" role="tab" id="t-zero" aria-selected="false">Zero-Result Queries</button>
    <button type="button" role="tab" id="t-rules" aria-selected="false">Synonyms, Redirects &amp; Pins</button>
    <button type="button" role="tab" id="t-health" aria-selected="false">Explain &amp; Health</button>
  </div>

  <section role="tabpanel" id="p-top" aria-labelledby="t-top" tabindex="0"></section>
  <section role="tabpanel" id="p-zero" aria-labelledby="t-zero" tabindex="0" hidden></section>
  <section role="tabpanel" id="p-rules" aria-labelledby="t-rules" tabindex="0" hidden></section>
  <section role="tabpanel" id="p-health" aria-labelledby="t-health" tabindex="0" hidden></section>
</main>

<dialog id="ruleModal" closedby="any" aria-labelledby="rmTitle">
  <h2 id="rmTitle" style="margin-top:0;font-size:18px">Quick Rule</h2>
  <form id="rmForm" method="dialog">
    <p id="rmDesc" class="muted"></p>
    <div class="row"><input id="rmInput" type="text" required style="width:100%" aria-label="Target"></div>
    <div class="row" style="justify-content:flex-end;margin-bottom:0">
      <button type="button" id="rmCancel">Cancel</button>
      <button type="submit" class="primary">Save</button>
    </div>
  </form>
</dialog>

<script>
(() => {
  const $ = (id) => document.getElementById(id);
  const el = (t, a, ...ch) => {
    const n = document.createElement(t);
    if (a) for (const [k, v] of Object.entries(a)) if (v !== false && v != null) n.setAttribute(k, v === true ? '' : String(v));
    for (const c of ch) if (c != null && c !== false) n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    return n;
  };
  let tenants = [], curTenant = '', curData = null, curRules = null, modalCtx = null;

  const keyIn = $('key');
  keyIn.value = sessionStorage.getItem('es_admin_key') || '';
  const api = async (path, opts = {}) => {
    const res = await fetch(path, { ...opts, headers: { ...(opts.headers || {}), Authorization: 'Bearer ' + keyIn.value.trim() } });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
    return data;
  };
  const err = (m) => { $('msg').textContent = m || ''; };

  // Accessible tabs
  const tabs = Array.from(document.querySelectorAll('[role=tab]'));
  const panels = [ $('p-top'), $('p-zero'), $('p-rules'), $('p-health') ];
  const selectTab = (idx) => {
    tabs.forEach((t, i) => {
      t.setAttribute('aria-selected', String(i === idx));
      panels[i].hidden = i !== idx;
    });
  };
  tabs.forEach((t, i) => {
    t.addEventListener('click', () => selectTab(i));
    t.addEventListener('keydown', (e) => {
      let n = i;
      if (e.key === 'ArrowRight') n = (i + 1) % tabs.length;
      else if (e.key === 'ArrowLeft') n = (i - 1 + tabs.length) % tabs.length;
      else if (e.key === 'Home') n = 0;
      else if (e.key === 'End') n = tabs.length - 1;
      else return;
      e.preventDefault();
      tabs[n].focus();
      selectTab(n);
    });
  });

  // Modal fallback
  const dlg = $('ruleModal');
  $('rmCancel').addEventListener('click', () => dlg.close());
  if (!('closedBy' in HTMLDialogElement.prototype)) {
    let downOut = false;
    const out = (e) => { const r = dlg.getBoundingClientRect(); return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom; };
    dlg.addEventListener('pointerdown', (e) => { downOut = out(e); });
    dlg.addEventListener('pointerup', (e) => { if (downOut && out(e)) dlg.close(); });
  }
  const openQuick = (kind, query) => {
    modalCtx = { kind, query };
    $('rmTitle').textContent = kind === 'synonym' ? 'Add 1-Click Synonym' : 'Add 1-Click Redirect';
    $('rmDesc').textContent = kind === 'synonym'
      ? 'Map zero-result query "' + query + '" -> target term(s) (comma-separated):'
      : 'Redirect "' + query + '" -> relative URL (e.g. /shipping-info):';
    $('rmInput').value = '';
    $('rmInput').placeholder = kind === 'synonym' ? 'αντηλιακο' : '/category/sunscreen';
    dlg.showModal();
  };
  $('rmForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!modalCtx) return;
    const val = $('rmInput').value.trim();
    if (!val) return;
    try {
      const payload = modalCtx.kind === 'synonym'
        ? { type: 'one_way', from: modalCtx.query, to: val.split(',').map((s) => s.trim()).filter(Boolean) }
        : { match: [modalCtx.query], url: val, label: modalCtx.query };
      await api('/v1/admin/tenants/' + encodeURIComponent(curTenant) + '/rules', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: modalCtx.kind, payload }),
      });
      dlg.close();
      await loadAll();
    } catch (ex) { err(ex.message); }
  });

  const makeTable = (capId, capText, headers, rows) => {
    const tbody = el('tbody');
    for (const r of rows) tbody.appendChild(r);
    return el('div', { tabindex: '0', role: 'region', 'aria-labelledby': capId, class: 'table-wrapper' },
      el('table', null,
        el('caption', { id: capId }, capText),
        el('thead', null, el('tr', null, ...headers.map((h) => el('th', { scope: 'col' }, h)))),
        tbody,
      ),
    );
  };

  const render = () => {
    const tInfo = tenants.find((x) => x.id === curTenant) || {};
    const tot = (curData && curData.totals) || { searches: 0, zero_result_rate: 0, ctr: 0, avg_click_position: '-', reformulations: 0 };
    $('kpis').replaceChildren(
      el('div', { class: 'kpi' }, el('div', { class: 'lbl' }, 'Searches'), el('div', { class: 'val' }, String(tot.searches))),
      el('div', { class: 'kpi' }, el('div', { class: 'lbl' }, 'Zero-Result Rate'), el('div', { class: 'val' }, (tot.zero_result_rate * 100).toFixed(1) + '%')),
      el('div', { class: 'kpi' }, el('div', { class: 'lbl' }, 'CTR'), el('div', { class: 'val' }, (tot.ctr * 100).toFixed(1) + '%')),
      el('div', { class: 'kpi' }, el('div', { class: 'lbl' }, 'Avg Click Pos'), el('div', { class: 'val' }, tot.avg_click_position == null ? '-' : String(tot.avg_click_position))),
      el('div', { class: 'kpi' }, el('div', { class: 'lbl' }, 'Reformulations'), el('div', { class: 'val' }, String(tot.reformulations))),
      el('div', { class: 'kpi' }, el('div', { class: 'lbl' }, 'Indexed Docs'), el('div', { class: 'val' }, String(tInfo.products_count ?? '-'))),
    );

    // Top Queries
    const topRows = (curData?.top_queries || []).map((q) => el('tr', null,
      el('th', { scope: 'row' }, q.query),
      el('td', { 'data-lbl': 'Searches' }, String(q.searches)),
      el('td', { 'data-lbl': 'Clicks' }, String(q.clicks)),
      el('td', { 'data-lbl': 'CTR' }, (q.ctr * 100).toFixed(1) + '%'),
      el('td', { 'data-lbl': 'Avg Pos' }, q.avg_position == null ? '-' : String(q.avg_position)),
    ));
    const refRows = (curData?.top_reformulations || []).map((r) => el('tr', null,
      el('th', { scope: 'row' }, r.prev_query),
      el('td', { 'data-lbl': 'Refined To' }, r.next_query),
      el('td', { 'data-lbl': 'Count' }, String(r.count)),
    ));
    $('p-top').replaceChildren(
      makeTable('cap-top', 'Top Search Queries', ['Query', 'Searches', 'Clicks', 'CTR', 'Avg Pos'], topRows),
      el('div', { style: 'height:16px' }),
      makeTable('cap-ref', 'Top Reformulations (within 120s)', ['Previous Query', 'Refined To', 'Count'], refRows),
    );

    // Zero-Result Queries
    const zeroRows = (curData?.zero_result_queries || []).map((z) => {
      const bSyn = el('button', { type: 'button' }, '+ Synonym');
      bSyn.addEventListener('click', () => openQuick('synonym', z.query));
      const bRed = el('button', { type: 'button' }, '+ Redirect');
      bRed.addEventListener('click', () => openQuick('redirect', z.query));
      return el('tr', null,
        el('th', { scope: 'row' }, z.query),
        el('td', { 'data-lbl': 'Zero Hits' }, String(z.count)),
        el('td', { 'data-lbl': 'Actions' }, el('div', { class: 'bar' }, bSyn, bRed)),
      );
    });
    $('p-zero').replaceChildren(makeTable('cap-zero', 'Zero-Result Queries (1-Click Fix)', ['Query', 'Count', 'Quick Actions'], zeroRows));

    // Rules tab
    const synForm = el('form', { class: 'card' }, el('h3', { style: 'margin-top:0' }, 'Add Rule'));
    const kindSel = el('select', { 'aria-label': 'Rule Kind' },
      el('option', { value: 'one_way' }, 'One-way synonym (from -> to)'),
      el('option', { value: 'two_way' }, 'Two-way synonym (terms)'),
      el('option', { value: 'redirect' }, 'Query redirect'),
      el('option', { value: 'pin' }, 'Pin products to query'),
    );
    const aIn = el('input', { type: 'text', placeholder: 'Source query / terms (comma-sep for two-way)', style: 'flex:1;min-width:200px', required: true });
    const bIn = el('input', { type: 'text', placeholder: 'Target terms / URL / product IDs (comma-sep)', style: 'flex:1;min-width:200px' });
    kindSel.addEventListener('change', () => { bIn.hidden = kindSel.value === 'two_way'; });
    synForm.append(
      el('div', { class: 'row' }, kindSel, aIn, bIn, el('button', { type: 'submit', class: 'primary' }, 'Add Rule')),
    );
    synForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const k = kindSel.value, a = aIn.value.trim(), b = bIn.value.trim();
        let kind = 'synonym', payload;
        if (k === 'one_way') payload = { type: 'one_way', from: a, to: b.split(',').map((s) => s.trim()).filter(Boolean) };
        else if (k === 'two_way') payload = { type: 'two_way', terms: a.split(',').map((s) => s.trim()).filter(Boolean) };
        else if (k === 'redirect') { kind = 'redirect'; payload = { match: a.split(',').map((s) => s.trim()).filter(Boolean), url: b }; }
        else { kind = 'pin'; payload = { query: a, productIds: b.split(',').map((s) => s.trim()).filter(Boolean) }; }
        await api('/v1/admin/tenants/' + encodeURIComponent(curTenant) + '/rules', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind, payload }),
        });
        await loadAll();
      } catch (ex) { err(ex.message); }
    });

    const ruleRows = [];
    for (const r of (curRules?.dynamic || [])) {
      const del = el('button', { type: 'button', class: 'danger' }, 'Delete');
      del.addEventListener('click', async () => {
        try {
          await api('/v1/admin/tenants/' + encodeURIComponent(curTenant) + '/rules/' + r.id, { method: 'DELETE' });
          await loadAll();
        } catch (ex) { err(ex.message); }
      });
      ruleRows.push(el('tr', null,
        el('th', { scope: 'row' }, r.kind),
        el('td', { 'data-lbl': 'Source' }, 'Dynamic (DB)'),
        el('td', { 'data-lbl': 'Rule' }, JSON.stringify(r.payload)),
        el('td', { 'data-lbl': 'Action' }, del),
      ));
    }
    for (const [kind, list] of [['synonym', curRules?.static?.synonyms || []], ['redirect', curRules?.static?.redirects || []], ['pin', curRules?.static?.pins || []]]) {
      for (const item of list) {
        ruleRows.push(el('tr', null,
          el('th', { scope: 'row' }, kind),
          el('td', { 'data-lbl': 'Source' }, 'Static (tenants.json)'),
          el('td', { 'data-lbl': 'Rule' }, JSON.stringify(item)),
          el('td', { 'data-lbl': 'Action' }, el('span', { class: 'muted' }, 'read-only')),
        ));
      }
    }
    $('p-rules').replaceChildren(synForm, makeTable('cap-rules', 'Configured Rules', ['Kind', 'Source', 'Definition', 'Action'], ruleRows));

    // Explain & Health tab
    const exForm = el('form', { class: 'card' }, el('h3', { style: 'margin-top:0' }, 'Live Query Explain & Index Health'));
    const exQ = el('input', { type: 'search', placeholder: 'Test query (e.g. antiliaki or χωρις χρωμα)', style: 'flex:1;min-width:220px' });
    const exOut = el('pre', { hidden: true });
    exForm.append(
      el('p', { class: 'muted' },
        'Collection: ', String(tInfo.products_collection || '-'),
        ' | Products: ', String(tInfo.products_count ?? '-'),
        ' | Taxonomies: ', String(tInfo.taxonomies_count ?? '-'),
        ' | ', el('span', { class: 'pill ' + (tInfo.healthy ? 'ok' : 'bad') }, tInfo.healthy ? 'Healthy' : 'Unhealthy'),
      ),
      el('div', { class: 'row' }, exQ, el('button', { type: 'submit', class: 'primary' }, 'Explain')),
      exOut,
    );
    exForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const res = await api('/v1/admin/tenants/' + encodeURIComponent(curTenant) + '/explain?q=' + encodeURIComponent(exQ.value));
        exOut.textContent = JSON.stringify(res, null, 2);
        exOut.hidden = false;
      } catch (ex) { err(ex.message); }
    });
    const purgeBtn = el('button', { type: 'button', class: 'danger' }, 'Run 90-Day GDPR Purge');
    purgeBtn.addEventListener('click', async () => {
      try {
        const res = await api('/v1/admin/purge', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
        err('Purged ' + res.deleted + ' expired raw search events (daily aggregates preserved).');
      } catch (ex) { err(ex.message); }
    });
    const reloadBtn = el('button', { type: 'button' }, 'Reload tenants.json');
    reloadBtn.addEventListener('click', async () => {
      try {
        const res = await api('/v1/admin/reload', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
        err('Reloaded ' + res.count + ' active tenant(s).' + (res.added.length ? ' Added: ' + res.added.join(', ') : ''));
        await loadAll();
      } catch (ex) { err(ex.message); }
    });
    const backupBtn = el('button', { type: 'button' }, 'Run Snapshot & DB Backup');
    backupBtn.addEventListener('click', async () => {
      try {
        const res = await api('/v1/admin/backup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
        err('Backup complete: ' + res.snapshot + (res.dbBackup ? ' + ' + res.dbBackup : ''));
      } catch (ex) { err(ex.message); }
    });
    $('p-health').replaceChildren(
      exForm,
      el('div', { class: 'card' }, el('h3', { style: 'margin-top:0' }, 'Operations & GDPR Retention'), el('div', { class: 'bar' }, reloadBtn, backupBtn, purgeBtn)),
    );
  };

  const loadAll = async () => {
    err('');
    if (!keyIn.value.trim()) { err('Enter your agency admin key or tenant ingest key.'); return; }
    try {
      tenants = await api('/v1/admin/tenants');
      if (!tenants.length) { err('No active tenants.'); return; }
      if (!curTenant || !tenants.some((t) => t.id === curTenant)) curTenant = tenants[0].id;
      $('tenant').replaceChildren(...tenants.map((t) => el('option', { value: t.id, selected: t.id === curTenant }, t.id)));
      const days = $('days').value;
      const [a, r] = await Promise.all([
        api('/v1/admin/tenants/' + encodeURIComponent(curTenant) + '/analytics?days=' + encodeURIComponent(days)),
        api('/v1/admin/tenants/' + encodeURIComponent(curTenant) + '/rules'),
      ]);
      curData = a;
      curRules = r;
      render();
    } catch (ex) { err(ex.message); }
  };

  $('saveKey').addEventListener('click', () => { sessionStorage.setItem('es_admin_key', keyIn.value.trim()); loadAll(); });
  $('tenant').addEventListener('change', () => { curTenant = $('tenant').value; loadAll(); });
  $('days').addEventListener('change', loadAll);
  $('refresh').addEventListener('click', loadAll);
  if (keyIn.value.trim()) loadAll();
})();
</script>
</body>
</html>`;
}
