// Token Radar v2 page: static, no network. Reads window.RADAR from data.js.
// Hash routes: #/board, #/board?category=..&verdict=..&chain=..&q=..&watchlist=1,
// #/detail/<slug>, #/method, #/lanes. Sets window.__ready when rendered.
'use strict';
const D = window.RADAR;
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
function money(n) {
  if (n === null || n === undefined) return '—';
  const neg = n < 0; const a = Math.abs(n);
  let s;
  if (a >= 1e9) s = `$${(a / 1e9).toFixed(2)}B`;
  else if (a >= 1e6) s = `$${(a / 1e6).toFixed(a >= 1e8 ? 0 : 1)}M`;
  else if (a >= 1e3) s = `$${(a / 1e3).toFixed(0)}K`;
  else s = `$${Math.round(a)}`;
  return neg ? `-${s}` : s;
}
const pct1 = (n) => (n === null || n === undefined ? '—' : `${n > 0 ? '+' : ''}${n.toFixed(1)}%`);
const age = (n) => (n === null || n === undefined ? '—' : n < 365 ? `${n}d` : `${(n / 365).toFixed(1)}y`);
const st = { view: 'board', slug: null, sort: 'rank', dir: 1, q: '', cat: '', verdict: '', chain: '', wl: false };

function readHash() {
  const raw = location.hash.replace(/^#\/?/, '');
  const [path, query] = raw.split('?');
  const parts = (path || 'board').split('/');
  st.view = ['method', 'lanes', 'detail'].includes(parts[0]) ? parts[0] : 'board';
  st.slug = st.view === 'detail' ? decodeURIComponent(parts[1] || '') : null;
  const p = new URLSearchParams(query || '');
  st.q = p.get('q') || ''; st.cat = p.get('category') || ''; st.verdict = p.get('verdict') || '';
  st.chain = p.get('chain') || ''; st.wl = p.get('watchlist') === '1';
}
function writeHash() {
  const p = new URLSearchParams();
  if (st.q) p.set('q', st.q);
  if (st.cat) p.set('category', st.cat);
  if (st.verdict) p.set('verdict', st.verdict);
  if (st.chain) p.set('chain', st.chain);
  if (st.wl) p.set('watchlist', '1');
  const qs = p.toString();
  const h = st.view === 'detail' ? `#/detail/${st.slug}` : st.view === 'method' ? '#/method' : st.view === 'lanes' ? '#/lanes' : `#/board${qs ? `?${qs}` : ''}`;
  if (location.hash !== h) history.replaceState(null, '', h);
}
function shown() {
  const q = st.q.trim().toLowerCase();
  return D.rows.filter((r) => {
    if (st.wl && !r.watchlist) return false;
    if (st.cat && r.category !== st.cat) return false;
    if (st.verdict && r.verdict !== st.verdict) return false;
    if (st.chain && !r.chains.includes(st.chain)) return false;
    if (q && !(r.name.toLowerCase().includes(q) || r.slug.includes(q))) return false;
    return true;
  });
}
function sorted(rows) {
  const k = st.sort; const d = st.dir;
  const val = (r) => (k === 'name' ? r.name.toLowerCase() : k === 'category' ? (r.category || '').toLowerCase() : r[k] === null ? -Infinity : r[k]);
  return rows.slice().sort((a, b) => { const x = val(a); const y = val(b); return x < y ? -d : x > y ? d : a.rank - b.rank; });
}
function boardHtml(rows) {
  if (!rows.length) return '<div class="empty">No protocol matches these filters.</div>';
  const ar = (k) => (st.sort === k ? (st.dir === 1 ? ' ▲' : ' ▼') : '');
  const th = (label, k, num) => `<th data-sort="${k}" class="${num ? 'num' : ''}">${label}${ar(k)}</th>`;
  const body = rows.map((r) => `<tr data-slug="${esc(r.slug)}">
    <td class="num">${r.rank}</td>
    <td><span class="nm">${esc(r.name)}</span>${r.watchlist ? '<span class="badge">Watchlist</span>' : ''}<br><span class="sub">${esc(r.slug)}</span></td>
    <td>${esc(r.category || '—')}</td>
    <td class="num">${money(r.tvl_usd)}</td>
    <td class="num"><strong>${money(r.implied_value_usd)}</strong></td>
    <td class="num sub">${money(r.p10_usd)} – ${money(r.p90_usd)}</td>
    <td class="num">${Math.round(r.p_token * 100)}%</td>
    <td><span class="vd ${r.verdict}">${r.verdict}</span></td>
    <td class="num ${r.net_per_hour_usd >= 0 ? 'up' : 'down'}">${money(r.net_per_hour_usd)}/h</td>
  </tr>`).join('');
  return `<table><thead><tr>${th('Rank', 'rank', 1)}${th('Protocol', 'name')}${th('Category', 'category')}${th('TVL', 'tvl_usd', 1)}${th('Implied', 'implied_value_usd', 1)}${th('P10–P90', 'p10_usd', 1)}${th('P(token)', 'p_token', 1)}${th('Verdict', 'verdict')}${th('Net $/h', 'net_per_hour_usd', 1)}</tr></thead><tbody>${body}</tbody></table>`;
}
function detailHtml(r) {
  const m = r.model; const f = r.farm;
  const steps = r.farm_steps.map((s) => `<li>${esc(s)}</li>`).join('');
  return `<div class="detail"><button class="close" id="closeDetail" type="button">Close</button>
  <h2>${esc(r.name)} <span class="sub">#${r.rank} · ${esc(r.slug)}</span></h2>
  <p class="meta">${esc(r.category || 'Uncategorised')} · group ${esc(m.group)} · ${esc(r.chains.join(', ') || 'no chain listed')} · tracked since ${esc(r.listed_at || 'unknown')} · age ${age(r.age_days)} (${esc(m.age_bucket)})${r.watchlist ? ' · watchlist' : ''}</p>
  <div class="grid">
    <div class="cell"><span>Implied value</span><b>${money(r.implied_value_usd)}</b></div>
    <div class="cell"><span>P10 – P90 range</span><b>${money(r.p10_usd)} – ${money(r.p90_usd)}</b></div>
    <div class="cell"><span>P(token) peers</span><b>${Math.round(r.p_token * 100)}%</b></div>
    <div class="cell"><span>Verdict</span><b>${r.verdict}</b></div>
    <div class="cell"><span>Net EV</span><b>${money(r.net_ev_usd)}</b></div>
    <div class="cell"><span>Net per hour</span><b>${money(r.net_per_hour_usd)}/h</b></div>
  </div>
  <p class="eq">log value = <b>${m.intercept}</b> + <b>${m.slope_log_tvl}</b>·log(TVL ${money(r.tvl_usd)}) + group <b>${m.group_offset}</b> + growth <b>${m.growth_term}</b> + age <b>${m.age_term}</b> + chains <b>${m.chains_term}</b> = <b>${m.log_prediction}</b> → <b>${money(r.implied_value_usd)}</b></p>
  <p class="note">Farm math: capital $${f.capital_usd} for ${f.hold_days} days; gas $${f.gas_usd.toFixed(2)} + opportunity $${f.opportunity_usd.toFixed(2)} = cost $${f.total_cost_usd.toFixed(2)}; effort ${f.effort_hours}h; gross EV ${money(f.gross_ev_usd)} = P(token) × implied × 1% farmer share ÷ ${f.participants} participants (proxy). Net ${money(f.net_ev_usd)} → ${r.verdict}.</p>
  <h3>How to farm it</h3><ol>${steps}</ol>
  <p class="note">Records no token on DefiLlama — the snapshot's record, not proof it has none. DefiLlama page: defillama.com/protocol/${esc(r.slug)}</p></div>`;
}
function methodHtml() {
  const f = D.fit; const v = D.validation; const o = D.odds;
  const off = Object.entries(f.offsets).map(([k, x]) => `<div class="cell"><span>${esc(k)}</span><b>${x >= 0 ? '+' : ''}${x}</b></div>`).join('');
  const tests = v.term_tests.map((t) => `<tr><td>${esc(t.term)}</td><td class="num">×${t.cv_factor}</td><td class="num">×${t.wf_factor}</td><td>${t.kept ? '<span class="vd FARM">KEPT</span>' : '<span class="vd SKIP">DROPPED</span>'}</td></tr>`).join('');
  const buckets = Object.entries(o.by_bucket).map(([k, x]) => `<tr><td>${esc(k)}</td><td class="num">${x.n}</td><td class="num">${x.trading}</td><td class="num">${Math.round(x.rate * 100)}%</td></tr>`).join('');
  return `<div class="panel"><h2>Method — fitted, then tested held-out twice</h2>
  <p class="eq">log(mcap) = <b>${f.intercept}</b> + <b>${f.slope}</b>·log(TVL) + group offset${f.kept_terms.length ? ` + kept terms: ${f.kept_terms.join(', ')}` : ' (no extra term survived)'} — fitted on ${f.training_n} traded tokens in this snapshot (mcap &gt; 0, TVL &gt; 0, non-CEX). Group offsets are shrunk toward zero by n/(n+8).</p>
  <div class="grid">${off}</div>
  <h3>Held-out accuracy (log space; median factor = typical ×error)</h3>
  <div class="grid">
    <div class="cell"><span>5-fold CV median</span><b>×${v.cv5.medianFactor}</b></div>
    <div class="cell"><span>5-fold CV R²</span><b>${v.cv5.r2}</b></div>
    <div class="cell"><span>Walk-forward median</span><b>×${v.walk_forward.medianFactor}</b></div>
    <div class="cell"><span>Walk-forward R²</span><b>${v.walk_forward.r2}</b></div>
    <div class="cell"><span>Leave-one-out median</span><b>×${v.loo.medianFactor}</b></div>
    <div class="cell"><span>LOO R²</span><b>${v.loo.r2}</b></div>
  </div>
  <p>Walk-forward trains on the ${v.walk_forward.train_n} tokens listed before ${esc(v.walk_forward.split_date || '—')} and tests on the newer rest. P10–P90 bands use out-of-fold residual quantiles: ×${v.band.p10_factor} to ×${v.band.p90_factor}.</p>
  <h3>Term keep/drop tests (factor &lt; 1 = held-out error fell)</h3>
  <table><thead><tr><th>Term</th><th class="num">5-fold factor</th><th class="num">Walk-forward factor</th><th>Decision</th></tr></thead><tbody>${tests}</tbody></table>
  <h3>Launch odds base rates — share already trading, by age bucket</h3>
  <table><thead><tr><th>Age bucket</th><th class="num">Protocols</th><th class="num">Trading</th><th class="num">Rate</th></tr></thead><tbody>${buckets}</tbody></table>
  <p>P(token) per row = 65% of its age-bucket rate + 35% of its category-group rate, clamped to 2–95%.</p>
  <h3>Farm verdicts</h3>
  <p>Gross EV = P(token) × implied × 1% farmer share ÷ participants (√TVL/10, 100–10000). Costs: gas by chain plus 4%/yr on locked capital. FARM = net EV &gt; 0 and ≥ $15/h of effort; THIN = net &gt; 0; SKIP = net ≤ 0. Counts: FARM ${D.verdict_counts.FARM}, THIN ${D.verdict_counts.THIN}, SKIP ${D.verdict_counts.SKIP}.</p></div>`;
}
function lanesHtml() {
  const t = D.totals;
  const reasons = Object.entries(D.set_aside_reasons).map(([k, x]) => `<tr><td>${esc(k)}</td><td class="num">${x}</td></tr>`).join('');
  const trading = D.trading.map((r) => `<tr><td><span class="nm">${esc(r.name)}</span><br><span class="sub">${esc(r.slug)}</span></td><td>${esc(r.category || '—')}</td><td class="num">${money(r.tvl_usd)}</td><td class="num"><strong>${money(r.mcap_usd)}</strong></td><td class="num">${pct1(r.change_7d)}</td></tr>`).join('');
  const aside = D.set_aside.map((r) => `<tr><td><span class="nm">${esc(r.name)}</span><br><span class="sub">${esc(r.slug)}</span></td><td>${esc(r.category || '—')}</td><td class="num">${money(r.tvl_usd)}</td><td class="sub">${esc(r.reason || '')}</td></tr>`).join('');
  return `<div class="panel"><h2>Every protocol accounted for</h2>
  <div class="grid">
    <div class="cell"><span>Ranked pre-token</span><b>${t.ranked}</b></div>
    <div class="cell"><span>Already trading</span><b>${t.trading}</b></div>
    <div class="cell"><span>Set aside</span><b>${t.set_aside}</b></div>
    <div class="cell"><span>Total</span><b>${t.protocols}</b></div>
  </div>
  <h3>Why protocols were set aside</h3>
  <table><thead><tr><th>Reason</th><th class="num">Count</th></tr></thead><tbody>${reasons}</tbody></table></div>
  <div class="panel"><h2>Already trading — largest by market cap</h2>
  <table><thead><tr><th>Protocol</th><th>Category</th><th class="num">TVL</th><th class="num">Market cap</th><th class="num">7d</th></tr></thead><tbody>${trading}</tbody></table></div>
  <div class="panel"><h2>Set aside — first ${D.set_aside.length} by slug</h2>
  <table><thead><tr><th>Protocol</th><th>Category</th><th class="num">TVL</th><th>Reason</th></tr></thead><tbody>${aside}</tbody></table></div>`;
}
function render() {
  readHash();
  for (const v of ['board', 'method', 'lanes']) $('tab-' + v).setAttribute('aria-current', (st.view === v || (v === 'board' && st.view === 'detail')) ? 'page' : 'false');
  $('controls').style.display = st.view === 'board' || st.view === 'detail' ? 'flex' : 'none';
  $('q').value = st.q; $('cat').value = st.cat; $('verdict').value = st.verdict; $('chain').value = st.chain; $('wl').checked = st.wl;
  const view = $('view'); const det = $('detail');
  if (st.view === 'method') { $('count').textContent = 'How every number on the board was produced, and how it was tested.'; view.innerHTML = methodHtml(); det.innerHTML = ''; }
  else if (st.view === 'lanes') { $('count').textContent = `${D.totals.protocols} protocols: ${D.totals.ranked} ranked + ${D.totals.trading} trading + ${D.totals.set_aside} set aside.`; view.innerHTML = lanesHtml(); det.innerHTML = ''; }
  else if (st.view === 'detail') {
    const r = D.rows.find((x) => x.slug === st.slug);
    $('count').textContent = r ? `${r.name} — rank ${r.rank} of ${D.rows.length}.` : 'Protocol not found.';
    view.innerHTML = ''; det.innerHTML = r ? detailHtml(r) : '';
    const c = $('closeDetail'); if (c) c.addEventListener('click', () => { location.hash = '#/board'; });
  } else {
    const rows = sorted(shown());
    $('count').textContent = `${rows.length} of ${D.rows.length} ranked pre-token protocols shown. Click a row for its value equation and farm plan.`;
    view.innerHTML = boardHtml(rows); det.innerHTML = '';
  }
  view.querySelectorAll('th[data-sort]').forEach((th) => th.addEventListener('click', () => {
    const k = th.getAttribute('data-sort');
    if (st.sort === k) st.dir = -st.dir; else { st.sort = k; st.dir = k === 'name' || k === 'category' || k === 'verdict' ? 1 : -1; }
    render();
  }));
  view.querySelectorAll('tr[data-slug]').forEach((tr) => tr.addEventListener('click', () => { location.hash = `#/detail/${tr.getAttribute('data-slug')}`; }));
  window.scrollTo(0, 0);
  window.__ready = true;
}
function init() {
  const t = D.totals; const v = D.validation;
  $('strip').innerHTML = [
    [`${t.ranked}`, 'ranked pre-token', ''], [`${t.watchlist}/${t.watchlist}`, 'watchlist covered', 'ok'],
    [`${t.trading}`, 'already trading', ''], [`${t.set_aside}`, 'set aside', ''],
    [`×${v.cv5.medianFactor}`, 'CV median error', ''], [`×${v.walk_forward.medianFactor}`, 'walk-fwd error', ''],
    [`${D.verdict_counts.FARM}`, 'FARM verdicts', 'ok'],
  ].map(([b, s, c]) => `<div class="kpi ${c}"><b>${b}</b><span>${s}</span></div>`).join('');
  $('src').textContent = `Snapshot ${D.as_of} · ${D.source} · watchlist floor ${money(D.floor_usd)} TVL · engine ${D.engine}.`;
  const cats = [...new Set(D.rows.map((r) => r.category).filter(Boolean))].sort();
  $('cat').innerHTML = '<option value="">All categories</option>' + cats.map((c) => `<option>${esc(c)}</option>`).join('');
  const chains = [...new Set(D.rows.flatMap((r) => r.chains))].sort();
  $('chain').innerHTML = '<option value="">All chains</option>' + chains.map((c) => `<option>${esc(c)}</option>`).join('');
  $('q').addEventListener('input', () => { st.q = $('q').value; writeHash(); render(); });
  $('cat').addEventListener('change', () => { st.cat = $('cat').value; writeHash(); render(); });
  $('verdict').addEventListener('change', () => { st.verdict = $('verdict').value; writeHash(); render(); });
  $('chain').addEventListener('change', () => { st.chain = $('chain').value; writeHash(); render(); });
  $('wl').addEventListener('change', () => { st.wl = $('wl').checked; writeHash(); render(); });
  window.addEventListener('hashchange', render);
  render();
}
init();
