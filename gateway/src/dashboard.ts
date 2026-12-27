export function dashboardHtml(nonce = ''): string {
  const nAttr = nonce ? ` nonce="${nonce}"` : '';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Eureka Search — Admin Dashboard</title>
<style${nAttr}>
:root{--bg:#f8fafc;--card:#fff;--text:#0f172a;--muted:#64748b;--border:#e2e8f0;--accent:#1d4ed8;--danger:#dc2626;--ok:#059669;--warn:#d97706}
*{box-sizing:border-box}
body{margin:0;font-family:system-ui,-apple-system,sans-serif;background:var(--bg);color:var(--text);line-height:1.45}
header{background:var(--card);border-bottom:1px solid var(--border);padding:14px 20px;display:flex;flex-wrap:wrap;gap:12px;align-items:center;justify-content:space-between}
header h1{margin:0;font-size:18px;font-weight:700;display:flex;align-items:center;gap:8px}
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
.card h3{margin-top:0}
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
.row-between{display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between;margin-bottom:10px}
.muted{color:var(--muted);font-size:13px}
.err{color:var(--danger);font-size:13px;margin:8px 0}
.pill{display:inline-block;padding:2px 8px;border-radius:999px;font-size:12px;background:#e0e7ff;color:#1e40af}
.pill.ok{background:#d1fae5;color:#065f46}.pill.bad{background:#fee2e2;color:#991b1b}.pill.warn{background:#fef3c7;color:#92400e}
dialog:modal{overscroll-behavior:contain;border:1px solid var(--border);border-radius:10px;padding:20px;max-width:440px;width:92vw}
dialog::backdrop{overflow:hidden;overscroll-behavior:contain;background:rgba(15,23,42,.45)}
pre{background:#0f172a;color:#e2e8f0;padding:12px;border-radius:8px;overflow:auto;font-size:12px;max-height:360px}
.chart-svg{width:100%;height:170px;display:block}
.legend{display:flex;gap:14px;font-size:12px;color:var(--muted);margin-top:6px}
.dot{display:inline-block;width:10px;height:10px;border-radius:50%;margin-right:4px;vertical-align:middle}
.dot-s{background:#1d4ed8}.dot-c{background:#059669}.dot-z{background:#dc2626}
.picker-list{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:8px;margin-top:8px}
.picker-item{display:flex;align-items:center;gap:8px;padding:6px 8px;border:1px solid var(--border);border-radius:6px;background:#f8fafc;text-align:left;font-size:12px}
.picker-item img{width:32px;height:32px;object-fit:contain;border-radius:4px;background:#fff}
.picker-item:hover{border-color:var(--accent)}
.spacer{height:16px}
.full{width:100%}
.grow{flex:1;min-width:180px}
.end{justify-content:flex-end;margin-bottom:0}
</style>
</head>
<body>
<header>
  <h1>Eureka Search Admin <span id="roleBadge" class="pill" hidden></span></h1>
  <div class="bar">
    <input id="key" type="password" placeholder="Admin, dashboard, or ingest key" aria-label="API Key">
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
    <button type="button" role="tab" id="t-top" aria-selected="true">Analytics &amp; Trends</button>
    <button type="button" role="tab" id="t-zero" aria-selected="false">Zero-Result &amp; Low CTR</button>
    <button type="button" role="tab" id="t-rules" aria-selected="false">Merchandising Rules</button>
    <button type="button" role="tab" id="t-health" aria-selected="false">Explain &amp; Health</button>
  </div>

  <section role="tabpanel" id="p-top" aria-labelledby="t-top" tabindex="0"></section>
  <section role="tabpanel" id="p-zero" aria-labelledby="t-zero" tabindex="0" hidden></section>
  <section role="tabpanel" id="p-rules" aria-labelledby="t-rules" tabindex="0" hidden></section>
  <section role="tabpanel" id="p-health" aria-labelledby="t-health" tabindex="0" hidden></section>
</main>

<dialog id="ruleModal" closedby="any" aria-labelledby="rmTitle">
  <h2 id="rmTitle">Quick Rule</h2>
  <form id="rmForm" method="dialog">
    <p id="rmDesc" class="muted"></p>
    <div class="row"><input id="rmInput" type="text" required class="full" aria-label="Target"></div>
    <div class="row end">
      <button type="button" id="rmCancel">Cancel</button>
      <button type="submit" class="primary">Save</button>
    </div>
  </form>
</dialog>

<script${nAttr}>
(() => {
  const $ = (id) => document.getElementById(id);
  const el = (t, a, ...ch) => {
    const n = document.createElement(t);
    if (a) for (const [k, v] of Object.entries(a)) if (v !== false && v != null) n.setAttribute(k, v === true ? '' : String(v));
    for (const c of ch) if (c != null && c !== false) n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    return n;
  };
  const svgEl = (t, a, ...ch) => {
    const n = document.createElementNS('http://www.w3.org/2000/svg', t);
    if (a) for (const [k, v] of Object.entries(a)) n.setAttribute(k, String(v));
    for (const c of ch) if (c) n.appendChild(c);
    return n;
  };
  let tenants = [], curTenant = '', curData = null, curRules = null, modalCtx = null, actorRole = '';

  const keyIn = $('key');
  keyIn.value = sessionStorage.getItem('es_admin_key') || '';
  const api = async (path, opts = {}) => {
    const res = await fetch(path, { ...opts, headers: { ...(opts.headers || {}), Authorization: 'Bearer ' + keyIn.value.trim() } });
    const role = res.headers.get('X-Eureka-Role');
    if (role) actorRole = role;
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
    return data;
  };
  const downloadCsv = async (kind) => {
    try {
      const res = await fetch('/v1/admin/tenants/' + encodeURIComponent(curTenant) + '/analytics.csv?kind=' + kind + '&days=' + encodeURIComponent($('days').value), {
        headers: { Authorization: 'Bearer ' + keyIn.value.trim() },
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = el('a', { href: url, download: 'eureka-' + curTenant + '-' + kind + '.csv' });
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (ex) { err(ex.message); }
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

  // Quick-rule modal
  const dlg = $('ruleModal');
  $('rmCancel').addEventListener('click', () => dlg.close());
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

  const renderTrendChart = (daily) => {
    if (!daily || !daily.length) return el('div', { class: 'card' }, el('h3', null, 'Daily Search Trend'), el('p', { class: 'muted' }, 'No daily events in selected window yet.'));
    const W = 720, H = 160, pad = 24;
    const maxV = Math.max(1, ...daily.map((d) => Math.max(d.searches, d.clicks, d.zero_results)));
    const x = (i) => daily.length === 1 ? W / 2 : pad + (i / (daily.length - 1)) * (W - pad * 2);
    const y = (v) => H - pad - (v / maxV) * (H - pad * 2);
    const line = (key, stroke) => {
      const pts = daily.map((d, i) => x(i).toFixed(1) + ',' + y(d[key]).toFixed(1)).join(' ');
      return svgEl('polyline', { fill: 'none', stroke, 'stroke-width': 2.2, points: pts });
    };
    const svg = svgEl('svg', { viewBox: '0 0 ' + W + ' ' + H, class: 'chart-svg', role: 'img', 'aria-label': 'Daily searches, clicks, and zero results trend' },
      svgEl('line', { x1: pad, y1: H - pad, x2: W - pad, y2: H - pad, stroke: '#cbd5e1' }),
      svgEl('line', { x1: pad, y1: pad, x2: pad, y2: H - pad, stroke: '#cbd5e1' }),
      line('searches', '#1d4ed8'),
      line('clicks', '#059669'),
      line('zero_results', '#dc2626'),
    );
    const first = daily[0].day, last = daily[daily.length - 1].day;
    return el('div', { class: 'card' },
      el('div', { class: 'row-between' }, el('h3', null, 'Daily Search Trend (' + first + ' to ' + last + ')'), el('span', { class: 'muted' }, 'Peak: ' + maxV + '/day')),
      svg,
      el('div', { class: 'legend' },
        el('span', null, el('span', { class: 'dot dot-s' }), 'Searches'),
        el('span', null, el('span', { class: 'dot dot-c' }), 'Clicks'),
        el('span', null, el('span', { class: 'dot dot-z' }), 'Zero Results'),
      ),
    );
  };

  const render = () => {
    const tInfo = tenants.find((x) => x.id === curTenant) || {};
    const badge = $('roleBadge');
    if (actorRole) {
      badge.hidden = false;
      badge.textContent = actorRole;
      badge.className = 'pill ' + (actorRole === 'agency' ? 'ok' : actorRole === 'dashboard' ? '' : 'warn');
    }
    const tot = (curData && curData.totals) || { searches: 0, zero_result_rate: 0, ctr: 0, avg_click_position: '-', reformulations: 0 };
    $('kpis').replaceChildren(
      el('div', { class: 'kpi' }, el('div', { class: 'lbl' }, 'Searches'), el('div', { class: 'val' }, String(tot.searches))),
      el('div', { class: 'kpi' }, el('div', { class: 'lbl' }, 'Zero-Result Rate'), el('div', { class: 'val' }, (tot.zero_result_rate * 100).toFixed(1) + '%')),
      el('div', { class: 'kpi' }, el('div', { class: 'lbl' }, 'CTR'), el('div', { class: 'val' }, (tot.ctr * 100).toFixed(1) + '%')),
      el('div', { class: 'kpi' }, el('div', { class: 'lbl' }, 'Avg Click Pos'), el('div', { class: 'val' }, tot.avg_click_position == null ? '-' : String(tot.avg_click_position))),
      el('div', { class: 'kpi' }, el('div', { class: 'lbl' }, 'Reformulations'), el('div', { class: 'val' }, String(tot.reformulations))),
      el('div', { class: 'kpi' }, el('div', { class: 'lbl' }, 'Indexed Docs'), el('div', { class: 'val' }, String(tInfo.products_count ?? '-'))),
    );

    // Top Queries + Trend + Shadow Mode Comparison
    const exportTopBtn = el('button', { type: 'button' }, 'Export Top Queries CSV');
    exportTopBtn.addEventListener('click', () => downloadCsv('top'));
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
    const topNodes = [renderTrendChart(curData?.daily || [])];
    const sc = curData?.shadow_comparison;
    if (sc) {
      const gapRows = (sc.recovered_examples || []).map((g) => el('tr', null,
        el('th', { scope: 'row' }, g.query),
        el('td', { 'data-lbl': 'Times' }, String(g.count)),
        el('td', { 'data-lbl': 'Eureka Hits' }, String(g.eureka_found)),
      ));
      topNodes.push(
        el('div', { class: 'card' },
          el('h3', null, 'Shadow Mode: Eureka vs Native WordPress (' + sc.samples + ' samples)'),
          el('p', { class: 'muted' },
            'Native Zero-Result Rate: ', (sc.native_zero_rate * 100).toFixed(1) + '%',
            ' | Eureka Zero-Result Rate: ', (sc.eureka_zero_rate * 100).toFixed(1) + '%',
            ' | Recovered Zero-Result Queries: ', String(sc.recovered_zero_queries),
            ' | Avg Hits (Native -> Eureka): ', String(sc.native_avg_found) + ' -> ' + String(sc.eureka_avg_found),
          ),
          gapRows.length ? makeTable('cap-shadow', 'Queries Native Missed & Eureka Found', ['Query', 'Count', 'Eureka Hits'], gapRows) : null,
        ),
      );
    }
    topNodes.push(
      el('div', { class: 'row end' }, exportTopBtn),
      makeTable('cap-top', 'Top Search Queries', ['Query', 'Searches', 'Clicks', 'CTR', 'Avg Pos'], topRows),
      el('div', { class: 'spacer' }),
      makeTable('cap-ref', 'Top Reformulations (within 120s)', ['Previous Query', 'Refined To', 'Count'], refRows),
    );
    $('p-top').replaceChildren(...topNodes);

    // Zero-Result & Low-CTR Queries
    const exportZeroBtn = el('button', { type: 'button' }, 'Export Zero-Result CSV');
    exportZeroBtn.addEventListener('click', () => downloadCsv('zero'));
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
    const lowCtrRows = (curData?.low_ctr_queries || []).map((l) => el('tr', null,
      el('th', { scope: 'row' }, l.query),
      el('td', { 'data-lbl': 'Searches' }, String(l.searches)),
      el('td', { 'data-lbl': 'Clicks' }, String(l.clicks)),
      el('td', { 'data-lbl': 'CTR' }, (l.ctr * 100).toFixed(1) + '%'),
    ));
    $('p-zero').replaceChildren(
      el('div', { class: 'row end' }, exportZeroBtn),
      makeTable('cap-zero', 'Zero-Result Queries (1-Click Fix)', ['Query', 'Count', 'Quick Actions'], zeroRows),
      el('div', { class: 'spacer' }),
      makeTable('cap-lowctr', 'Low-CTR Queries (>= 5 searches, < 15% CTR)', ['Query', 'Searches', 'Clicks', 'CTR'], lowCtrRows),
    );

    // Rules tab (synonyms, redirects, pins, hides, boosts + product picker + schedule)
    const synForm = el('form', { class: 'card' }, el('h3', null, 'Add Merchandising Rule'));
    const kindSel = el('select', { 'aria-label': 'Rule Kind' },
      el('option', { value: 'one_way' }, 'One-way synonym (from -> to)'),
      el('option', { value: 'two_way' }, 'Two-way synonym (terms)'),
      el('option', { value: 'redirect' }, 'Query redirect'),
      el('option', { value: 'pin' }, 'Pin products to query'),
      el('option', { value: 'hide' }, 'Hide products (query or global *)'),
      el('option', { value: 'boost_brand' }, 'Boost brand (query or global *)'),
      el('option', { value: 'boost_category' }, 'Boost category (query or global *)'),
    );
    const modeSel = el('select', { 'aria-label': 'Match Mode' },
      el('option', { value: 'exact' }, 'Exact match'),
      el('option', { value: 'contains' }, 'Contains phrase'),
    );
    const aIn = el('input', { type: 'text', placeholder: 'Source query / terms (comma-sep for two-way)', class: 'grow', required: true });
    const bIn = el('input', { type: 'text', placeholder: 'Target terms / URL / product IDs / brand or category', class: 'grow' });
    const weightIn = el('input', { type: 'number', step: '0.1', min: '0.1', max: '10', value: '1.5', placeholder: 'Weight', 'aria-label': 'Boost weight', hidden: true });
    const startIn = el('input', { type: 'datetime-local', 'aria-label': 'Starts at (optional)' });
    const endIn = el('input', { type: 'datetime-local', 'aria-label': 'Ends at (optional)' });

    // Product search picker for pin / hide rules
    const pickerBox = el('div', { hidden: true });
    const pickerQ = el('input', { type: 'search', placeholder: 'Search catalog to pick product IDs…', class: 'grow' });
    const pickerBtn = el('button', { type: 'button' }, 'Find Products');
    const pickerResults = el('div', { class: 'picker-list' });
    pickerBtn.addEventListener('click', async () => {
      try {
        const res = await api('/v1/admin/tenants/' + encodeURIComponent(curTenant) + '/products?q=' + encodeURIComponent(pickerQ.value.trim()));
        pickerResults.replaceChildren(...(res.hits || []).map((h) => {
          const item = el('button', { type: 'button', class: 'picker-item' },
            h.image_url ? el('img', { src: h.image_url, alt: '' }) : null,
            el('span', null, '#' + h.id + ' — ' + h.title + (h.sku ? ' (' + h.sku + ')' : '')),
          );
          item.addEventListener('click', () => {
            const cur = bIn.value.split(',').map((s) => s.trim()).filter(Boolean);
            if (!cur.includes(h.id)) cur.push(h.id);
            bIn.value = cur.join(', ');
          });
          return item;
        }));
      } catch (ex) { err(ex.message); }
    });
    pickerBox.append(el('div', { class: 'row' }, pickerQ, pickerBtn), pickerResults);

    const syncRuleFields = () => {
      const k = kindSel.value;
      bIn.hidden = k === 'two_way';
      modeSel.hidden = k === 'one_way' || k === 'two_way';
      weightIn.hidden = !(k === 'boost_brand' || k === 'boost_category');
      pickerBox.hidden = !(k === 'pin' || k === 'hide');
      aIn.required = !(k === 'hide' || k === 'boost_brand' || k === 'boost_category');
      aIn.placeholder = k === 'hide' || k.startsWith('boost_')
        ? 'Query (leave blank or * for global)'
        : k === 'two_way' ? 'Comma-separated synonym terms' : 'Source query';
      bIn.placeholder = k === 'boost_brand' ? 'Brand name (e.g. Caudalie)'
        : k === 'boost_category' ? 'Category name'
        : k === 'pin' || k === 'hide' ? 'Product IDs (comma-sep, or use picker below)'
        : k === 'redirect' ? 'Target URL (e.g. /shipping-info)'
        : 'Target terms (comma-sep)';
    };
    kindSel.addEventListener('change', syncRuleFields);
    syncRuleFields();

    synForm.append(
      el('div', { class: 'row' }, kindSel, modeSel, aIn, bIn, weightIn),
      el('div', { class: 'row' },
        el('label', { class: 'muted' }, 'Schedule (optional): '),
        startIn, el('span', { class: 'muted' }, 'to'), endIn,
        el('button', { type: 'submit', class: 'primary' }, 'Add Rule'),
      ),
      pickerBox,
    );
    synForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const k = kindSel.value, a = aIn.value.trim(), b = bIn.value.trim();
        const sched = {
          ...(startIn.value ? { startsAt: new Date(startIn.value).toISOString() } : {}),
          ...(endIn.value ? { endsAt: new Date(endIn.value).toISOString() } : {}),
        };
        const mm = modeSel.value === 'contains' ? { matchMode: 'contains' } : {};
        let kind = 'synonym', payload;
        if (k === 'one_way') payload = { type: 'one_way', from: a, to: b.split(',').map((s) => s.trim()).filter(Boolean), ...sched };
        else if (k === 'two_way') payload = { type: 'two_way', terms: a.split(',').map((s) => s.trim()).filter(Boolean), ...sched };
        else if (k === 'redirect') { kind = 'redirect'; payload = { match: a.split(',').map((s) => s.trim()).filter(Boolean), url: b, ...mm, ...sched }; }
        else if (k === 'pin') { kind = 'pin'; payload = { query: a, productIds: b.split(',').map((s) => s.trim()).filter(Boolean), ...mm, ...sched }; }
        else if (k === 'hide') { kind = 'hide'; payload = { ...(a && { query: a }), productIds: b.split(',').map((s) => s.trim()).filter(Boolean), ...mm, ...sched }; }
        else { kind = 'boost'; payload = { ...(a && { query: a }), field: k === 'boost_brand' ? 'brand' : 'category', value: b, weight: Number(weightIn.value || 1.5), ...mm, ...sched }; }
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
    for (const [kind, list] of [
      ['synonym', curRules?.static?.synonyms || []],
      ['redirect', curRules?.static?.redirects || []],
      ['pin', curRules?.static?.pins || []],
      ['hide', curRules?.static?.hides || []],
      ['boost', curRules?.static?.boosts || []],
    ]) {
      for (const item of list) {
        ruleRows.push(el('tr', null,
          el('th', { scope: 'row' }, kind),
          el('td', { 'data-lbl': 'Source' }, 'Static (tenants.json)'),
          el('td', { 'data-lbl': 'Rule' }, JSON.stringify(item)),
          el('td', { 'data-lbl': 'Action' }, el('span', { class: 'muted' }, 'read-only')),
        ));
      }
    }
    $('p-rules').replaceChildren(synForm, makeTable('cap-rules', 'Configured Rules (edge cache expires within 30s)', ['Kind', 'Source', 'Definition', 'Action'], ruleRows));

    // Explain & Health tab
    const exForm = el('form', { class: 'card' }, el('h3', null, 'Live Query Explain & Index Health'));
    const exQ = el('input', { type: 'search', placeholder: 'Test query (e.g. antiliaki or χωρις χρωμα)', class: 'grow' });
    const exLang = el('input', { type: 'text', placeholder: 'Lang (optional, e.g. el, en_US)' });
    const exOut = el('pre', { hidden: true });
    exForm.append(
      el('p', { class: 'muted' },
        'Collection: ', String(tInfo.products_collection || '-'),
        ' | Products: ', String(tInfo.products_count ?? '-'),
        ' | Taxonomies: ', String(tInfo.taxonomies_count ?? '-'),
        ' | Dashboard key: ', tInfo.has_dashboard_key ? 'configured' : 'not set',
        ' | ', el('span', { class: 'pill ' + (tInfo.healthy ? 'ok' : 'bad') }, tInfo.healthy ? 'Healthy' : 'Unhealthy'),
      ),
      el('div', { class: 'row' }, exQ, exLang, el('button', { type: 'submit', class: 'primary' }, 'Explain')),
      exOut,
    );
    exForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const qs = new URLSearchParams({ q: exQ.value });
        if (exLang.value.trim()) qs.set('lang', exLang.value.trim());
        const res = await api('/v1/admin/tenants/' + encodeURIComponent(curTenant) + '/explain?' + qs.toString());
        exOut.textContent = JSON.stringify(res, null, 2);
        exOut.hidden = false;
      } catch (ex) { err(ex.message); }
    });
    const healthNodes = [exForm];
    if (actorRole === 'agency') {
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
      healthNodes.push(
        el('div', { class: 'card' }, el('h3', null, 'Operations & GDPR Retention (Agency)'), el('div', { class: 'bar' }, reloadBtn, backupBtn, purgeBtn)),
      );
    }
    $('p-health').replaceChildren(...healthNodes);
  };

  const loadAll = async () => {
    err('');
    if (!keyIn.value.trim()) { err('Enter your agency admin key, tenant dashboard key, or ingest key.'); return; }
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
