let RAW_DATA = null;
let INST_CHART = null;

const STATE = {
  tab: 'inst',          // inst | bottom | chips | macro
  series: 'foreign',    // foreign | trust | dealer_total | total (ToAlpha defaults to 外資)
  gran: 'day',          // day | week | month
  range: 60,            // ToAlpha defaults to 近 60 日
  showCum: false,
  blueBars: true,       // ToAlpha signature cornflower-blue bars
  scheme: 'tw',         // tw | intl
};

const SERIES_LABELS = {
  foreign: '外資單日買賣超(億)',
  trust: '投信單日買賣超(億)',
  dealer_total: '自營商單日買賣超(億)',
  total: '三大法人合計(億)',
};

function fmtSigned(v, digits = 2, suffix = '') {
  if (v === null || v === undefined || !Number.isFinite(v)) return '--';
  const sign = v > 0 ? '+' : '';
  return `${sign}${v.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}${suffix}`;
}
function fmtPlain(v, digits = 2) {
  if (v === null || v === undefined || !Number.isFinite(v)) return '--';
  return v.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}
function fmtInt(v, suffix = '') {
  if (v === null || v === undefined || !Number.isFinite(v)) return '--';
  return `${Math.round(v).toLocaleString('en-US')}${suffix}`;
}
function valClass(v) {
  if (v === null || v === undefined || !Number.isFinite(v)) return '';
  return v >= 0 ? 'pos' : 'neg';
}
function getColors() {
  const cs = getComputedStyle(document.body);
  return {
    pos: cs.getPropertyValue('--pos').trim() || '#ef5350',
    neg: cs.getPropertyValue('--neg').trim() || '#26a69a',
    blueBar: '#4b96ff',
    lineRed: '#f06565',
    cyan: '#38bdf8',
    grid: 'rgba(139, 148, 158, 0.12)',
    text: '#8b949e',
  };
}

function aggregateRows(daily, gran) {
  if (gran === 'day') return daily;
  const map = new Map();
  for (const r of daily) {
    let key = r.date;
    if (gran === 'month') key = r.date.slice(0, 7);
    else if (gran === 'week') {
      const d = new Date(r.date + 'T00:00:00');
      const day = d.getDay() || 7;
      d.setDate(d.getDate() - day + 1);
      key = d.toISOString().slice(0, 10);
    }
    if (!map.has(key)) {
      map.set(key, {
        date: key, foreign: 0, trust: 0, dealer_self: 0, dealer_hedge: 0, dealer_total: 0, total: 0,
        taiex: r.taiex, taiex_first: r.taiex, taiex_change: 0,
      });
    }
    const a = map.get(key);
    a.foreign += r.foreign || 0;
    a.trust += r.trust || 0;
    a.dealer_self += r.dealer_self || 0;
    a.dealer_hedge += r.dealer_hedge || 0;
    a.dealer_total += r.dealer_total || 0;
    a.total += r.total || 0;
    if (r.taiex) {
      if (!a.taiex_first) a.taiex_first = r.taiex;
      a.taiex = r.taiex;
      a.taiex_change = r.taiex - a.taiex_first;
    }
  }
  return Array.from(map.values()).map((a) => ({
    ...a,
    foreign: Math.round(a.foreign * 100) / 100,
    trust: Math.round(a.trust * 100) / 100,
    dealer_self: Math.round(a.dealer_self * 100) / 100,
    dealer_hedge: Math.round(a.dealer_hedge * 100) / 100,
    dealer_total: Math.round(a.dealer_total * 100) / 100,
    total: Math.round(a.total * 100) / 100,
    taiex_change: Math.round((a.taiex_change || 0) * 100) / 100,
  }));
}

// ==================== TAB 1: 三大法人 ====================
function renderMetricStrip(d) {
  const s = d.institutional_summary;
  const cells = [
    { val: s.date, lbl: '資料日期', cls: '' },
    { val: fmtPlain(s.foreign.today, 2), lbl: '外資(億)', cls: valClass(s.foreign.today) },
    { val: fmtPlain(s.trust.today, 2), lbl: '投信(億)', cls: valClass(s.trust.today) },
    { val: fmtPlain(s.dealer.today, 2), lbl: '自營商(億)', cls: valClass(s.dealer.today) },
    { val: fmtPlain(s.total.today, 2), lbl: '合計(億)', cls: valClass(s.total.today) },
    {
      val: fmtPlain(s.taiex, 2),
      lbl: `加權指數 ${fmtSigned(s.taiex_change, 2)}`,
      cls: valClass(s.taiex_change),
    },
  ];
  document.getElementById('toalpha-metric-strip').innerHTML = cells
    .map((c) => `<div class="m-cell"><span class="m-val mono ${c.cls}">${c.val}</span><span class="m-lbl">${c.lbl}</span></div>`)
    .join('');
}

function renderRollingGrid(d) {
  const s = d.institutional_summary;
  const items = [
    { key: 'foreign', name: '外資', obj: s.foreign },
    { key: 'trust', name: '投信', obj: s.trust },
    { key: 'dealer_total', name: '自營商', obj: s.dealer },
    { key: 'total', name: '三大法人合計', obj: s.total },
  ];
  const el = document.getElementById('inst-rolling-grid');
  el.innerHTML = items
    .map((it) => {
      const o = it.obj;
      const st = o.streak;
      return `
        <div class="roll-card ${STATE.series === it.key ? 'active' : ''}" data-roll-series="${it.key}">
          <div class="roll-top">
            <span class="roll-name">${it.name}</span>
            <span class="streak-tag ${st.dir}">${st.dir === 'buy' ? '連買' : '連賣'} ${st.days} 日</span>
          </div>
          <div class="roll-rows">
            <div class="roll-row"><span>近 5 日</span><span class="mono ${valClass(o.d5)}">${fmtSigned(o.d5, 1, ' 億')}</span></div>
            <div class="roll-row"><span>近 20 日</span><span class="mono ${valClass(o.d20)}">${fmtSigned(o.d20, 1, ' 億')}</span></div>
            <div class="roll-row"><span>近 60 日</span><span class="mono ${valClass(o.d60)}">${fmtSigned(o.d60, 1, ' 億')}</span></div>
          </div>
        </div>`;
    })
    .join('');

  el.querySelectorAll('[data-roll-series]').forEach((card) => {
    card.addEventListener('click', () => {
      STATE.series = card.dataset.rollSeries;
      syncPills();
      renderRollingGrid(RAW_DATA);
      renderInstChart(RAW_DATA);
    });
  });
}

function renderInstChart(d) {
  const sliced = d.institutional_daily.slice(-STATE.range);
  const rows = aggregateRows(sliced, STATE.gran);
  const labels = rows.map((r) => (STATE.gran === 'day' && rows.length <= 130 ? r.date.slice(5) : r.date));
  const vals = rows.map((r) => r[STATE.series] || 0);
  const taiexVals = rows.map((r) => r.taiex);
  const c = getColors();

  let cum = 0;
  const cumVals = vals.map((v) => {
    cum += v;
    return Math.round(cum * 100) / 100;
  });

  const barColors = STATE.blueBars
    ? c.blueBar
    : vals.map((v) => (v >= 0 ? c.pos : c.neg));

  const datasets = [
    {
      type: 'line',
      label: '加權指數(右軸)',
      data: taiexVals,
      borderColor: c.lineRed,
      borderWidth: 2,
      pointRadius: 0,
      pointHoverRadius: 4,
      tension: 0.25,
      yAxisID: 'y1',
      order: 1,
    },
    {
      type: 'bar',
      label: SERIES_LABELS[STATE.series],
      data: vals,
      backgroundColor: barColors,
      borderRadius: 2,
      barPercentage: 0.72,
      yAxisID: 'y',
      order: 3,
    },
  ];

  if (STATE.showCum) {
    datasets.push({
      type: 'line',
      label: '區間累計買賣超(億)',
      data: cumVals,
      borderColor: c.cyan,
      borderWidth: 1.8,
      borderDash: [4, 3],
      pointRadius: 0,
      tension: 0.2,
      yAxisID: 'y',
      order: 2,
    });
  }

  const ctx = document.getElementById('inst-chart').getContext('2d');
  if (INST_CHART) INST_CHART.destroy();

  INST_CHART = new Chart(ctx, {
    data: { labels, datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: {
          position: 'bottom',
          labels: { color: '#cbd5e1', boxWidth: 12, padding: 14, font: { size: 12 } },
        },
        tooltip: {
          backgroundColor: 'rgba(14, 18, 23, 0.96)',
          borderColor: '#303b4a',
          borderWidth: 1,
          titleColor: '#fff',
          bodyColor: '#e6edf3',
          padding: 10,
        },
      },
      scales: {
        x: {
          ticks: { color: c.text, maxTicksLimit: 12, font: { size: 11 } },
          grid: { display: false },
        },
        y: {
          position: 'left',
          ticks: { color: c.text, font: { size: 11 } },
          grid: { color: c.grid },
        },
        y1: {
          position: 'right',
          ticks: { color: c.text, font: { size: 11 } },
          grid: { drawOnChartArea: false },
        },
      },
    },
  });
}

function renderInstTable(d) {
  const agg = aggregateRows(d.institutional_daily.slice(-STATE.range), STATE.gran);
  const recent = agg.slice(-30).reverse();
  document.getElementById('table-row-hint').textContent = `顯示最近 ${recent.length} 期（${STATE.gran === 'day' ? '日' : STATE.gran === 'week' ? '週' : '月'}）`;
  document.getElementById('inst-table-body').innerHTML = recent
    .map(
      (r) => `
      <tr>
        <td>${r.date}</td>
        <td class="${valClass(r.foreign)}">${fmtSigned(r.foreign, 2)}</td>
        <td class="${valClass(r.trust)}">${fmtSigned(r.trust, 2)}</td>
        <td class="${valClass(r.dealer_self)}">${fmtSigned(r.dealer_self, 2)}</td>
        <td class="${valClass(r.dealer_hedge)}">${fmtSigned(r.dealer_hedge, 2)}</td>
        <td class="${valClass(r.dealer_total)}">${fmtSigned(r.dealer_total, 2)}</td>
        <td class="${valClass(r.total)}"><strong>${fmtSigned(r.total, 2)}</strong></td>
        <td>${r.taiex ? fmtPlain(r.taiex, 2) : '--'}</td>
        <td class="${valClass(r.taiex_change)}">${fmtSigned(r.taiex_change, 2)}</td>
      </tr>`
    )
    .join('');
}

// ==================== TAB 2: 左側抄底 ====================
function renderBottomTab(d) {
  const bm = d.bottom_model;
  document.getElementById('short-prob').textContent = `${bm.short_bottom_prob}%`;
  document.getElementById('major-prob').textContent = `${bm.major_bottom_prob}%`;
  document.getElementById('short-prob-bar').style.width = `${bm.short_bottom_prob}%`;
  document.getElementById('major-prob-bar').style.width = `${bm.major_bottom_prob}%`;

  const passed = bm.checklist.filter((x) => x.passed).length;
  document.getElementById('regime-badge').textContent =
    passed >= 3 ? `大底確認 (${passed}/5)` : `尚未見底・現金觀望 (${passed}/5 達標)`;

  document.getElementById('bottom-checklist').innerHTML = bm.checklist
    .map(
      (c) => `
      <li class="${c.passed ? 'pass' : ''}">
        <span>${c.passed ? '✅' : '❌'} ${c.label}</span>
        <span class="mono" style="color:var(--text-dim)">${c.current}</span>
      </li>`
    )
    .join('');

  const cur = d.technicals.close;
  const em = d.weekly_emas;
  document.getElementById('ladder-current-label').textContent =
    `加權 ${fmtPlain(cur, 2)} ｜ RSI(14) ${d.technicals.rsi14} ｜ 回撤 ${d.technicals.drawdown_pct}%`;

  const emas = [
    { name: '週線 EMA 20', val: em.ema20, col: '#ef5350' },
    { name: '週線 EMA 50', val: em.ema50, col: '#fb923c' },
    { name: '週線 EMA 100', val: em.ema100, col: '#38bdf8' },
    { name: '週線 EMA 200', val: em.ema200, col: '#4b96ff' },
  ];
  document.getElementById('weekly-ema-pills').innerHTML = emas
    .map((e) => {
      const dist = ((e.val - cur) / cur) * 100;
      return `<div class="ema-box"><div class="k">${e.name}</div><div class="v mono" style="color:${e.col}">${fmtInt(e.val)}</div><div class="d mono">${dist >= 0 ? '+' : ''}${dist.toFixed(1)}%</div></div>`;
    })
    .join('');

  document.getElementById('dca-tiers-list').innerHTML = d.dca_plan.tiers
    .map((t) => {
      const hit = cur <= t.range_high;
      const dist = ((t.trigger - cur) / cur) * 100;
      return `
        <div class="dca-item ${hit ? 'hit' : ''}">
          <div><div class="dca-t">${hit ? '🔥 ' : '🎯 '}${t.name}</div><div class="dca-s">${t.desc}</div></div>
          <div><div class="dca-r mono">${fmtInt(t.range_low)} ~ ${fmtInt(t.range_high)}</div><div class="dca-d mono">${hit ? '已進入區間' : `距 ${fmtInt(t.trigger)} 尚有 ${dist.toFixed(1)}%`}</div></div>
          <div class="dca-w mono">配置 ${t.weight_pct}%</div>
        </div>`;
    })
    .join('');

  document.getElementById('backtest-benchmarks').innerHTML = d.dca_plan.backtest_benchmarks
    .map((b) => `<div class="bench-box"><strong>${b.name}</strong><span class="mono">PF ${b.pf} ｜ 勝率 ${b.win_rate}% ｜ MDD ${b.mdd}%</span></div>`)
    .join('');
}

// ==================== TAB 3: 籌碼期權 ====================
function renderChipsTab(d) {
  const f = d.futures_chips;
  document.getElementById('fut-date').textContent = f.date;
  const netEl = document.getElementById('tx-foreign-net');
  netEl.textContent = `${fmtInt(f.tx_foreign_net)} 口`;
  netEl.className = `hero-num mono ${valClass(f.tx_foreign_net)}`;

  document.getElementById('tx-foreign-long').textContent = fmtInt(f.tx_foreign_long);
  document.getElementById('tx-foreign-short').textContent = fmtInt(f.tx_foreign_short);
  const tot = (f.tx_foreign_long || 0) + (f.tx_foreign_short || 0);
  const lp = tot > 0 ? (f.tx_foreign_long / tot) * 100 : 50;
  document.getElementById('tx-long-bar').style.width = `${lp}%`;
  document.getElementById('tx-short-bar').style.width = `${100 - lp}%`;
  document.getElementById('tx-foreign-note').textContent =
    f.tx_foreign_net <= -80000
      ? '⚠️ 外資期貨淨空單處於極端避險高檔（>8 萬口），需縮回 6–7 萬口內才代表避險鬆綁。'
      : '外資期貨避險壓力位於中低區間。';

  const mtxEl = document.getElementById('mtx-ratio');
  mtxEl.textContent = fmtSigned(f.mtx_retail_ratio, 2, '%');
  mtxEl.style.color = f.mtx_retail_ratio >= 15 ? '#ef5350' : f.mtx_retail_ratio <= 0 ? '#22c55e' : '#f5c451';

  const tmfEl = document.getElementById('tmf-ratio');
  tmfEl.textContent = fmtSigned(f.tmf_retail_ratio, 2, '%');
  tmfEl.style.color = f.tmf_retail_ratio >= 15 ? '#ef5350' : f.tmf_retail_ratio <= 0 ? '#22c55e' : '#f5c451';

  const rb = document.getElementById('retail-status-badge');
  if (f.mtx_retail_ratio >= 15) { rb.textContent = '過度摸底警戒'; rb.className = 'pill-status'; }
  else if (f.mtx_retail_ratio <= 0) { rb.textContent = '翻空抄底訊號'; rb.className = 'pill-status ok'; }
  else { rb.textContent = '多空拉鋸'; rb.className = 'pill-status warn'; }

  const cl = Math.max(-30, Math.min(30, f.mtx_retail_ratio || 0));
  document.getElementById('retail-marker').style.left = `${((cl + 30) / 60) * 100}%`;
  document.getElementById('retail-note').textContent =
    f.mtx_retail_ratio >= 15
      ? '散戶仍在積極抄底做多，歷史上容易引發主力再殺破低點洗出停損盤。'
      : '散戶心態趨於謹慎或翻空，有利籌碼沉澱。';

  document.getElementById('pc-ratio').textContent = `${f.pc_ratio}%`;
  document.getElementById('pc-oi-detail').textContent = `Put ${fmtInt(f.put_oi)} / Call ${fmtInt(f.call_oi)}`;
  const pb = document.getElementById('pc-status-badge');
  pb.textContent = f.pc_ratio >= 100 ? '偏多支撐' : '空方壓制 (<100%)';
  pb.className = f.pc_ratio >= 100 ? 'pill-status ok' : 'pill-status';

  document.getElementById('margin-bal').textContent = `${f.margin_balance_yi.toLocaleString()} 億`;
  document.getElementById('margin-maint').textContent = `維持率 ${f.margin_maintenance_pct}%（追繳 130%）`;
  const mc = Math.max(130, Math.min(170, f.margin_maintenance_pct || 155));
  document.getElementById('maint-marker').style.left = `${((mc - 130) / 40) * 100}%`;
}

// ==================== TAB 4: 總經風險 ====================
function renderMacroTab(d) {
  const m = d.macro;
  const vixLamp = m.vix.value >= 30 ? 'red' : m.vix.value >= 20 ? 'yellow' : 'green';
  const items = [
    { name: 'VIX 恐慌指數', val: m.vix.value, sub: vixLamp === 'green' ? '綠燈：恐慌降溫 (<20)' : vixLamp === 'yellow' ? '黃燈：波動升溫' : '紅燈：極端恐慌', lamp: vixLamp },
    { name: '美債 10Y 殖利率', val: `${m.us10y.value}%`, sub: m.us10y.value >= 4.8 ? '高利率壓抑科技估值' : '利率壓力緩解', lamp: m.us10y.value >= 4.8 ? 'red' : 'green' },
    { name: '美國核心 PCE (YoY)', val: `${m.core_pce.value}%`, sub: `月份 ${m.core_pce.date.slice(0, 7)}`, lamp: m.core_pce.value >= 3.0 ? 'red' : 'yellow' },
    { name: '聯邦基金利率 EFFR', val: `${m.effr.value}%`, sub: '高利率緊縮週期', lamp: m.effr.value >= 4.0 ? 'red' : 'yellow' },
    { name: '高收益債利差 HY', val: `${m.hy_spread.value}%`, sub: m.hy_spread.value >= 4.0 ? '信用風險警戒' : '信用利差溫和', lamp: m.hy_spread.value >= 4.0 ? 'red' : 'yellow' },
    { name: '美元指數 DXY', val: m.dxy.value, sub: `日變動 ${fmtSigned(m.dxy.change_pct, 2, '%')}`, lamp: m.dxy.value >= 104 ? 'red' : 'green' },
    { name: '美元 / 台幣', val: m.usdtwd.value, sub: m.usdtwd.value >= 33 ? '外資匯出警戒 (≥33)' : '台幣相對回穩', lamp: m.usdtwd.value >= 33 ? 'red' : 'yellow' },
    { name: '費城半導體 SOX', val: m.sox.value.toLocaleString(), sub: `日變動 ${fmtSigned(m.sox.change_pct, 2, '%')}`, lamp: m.sox.change_pct >= 0 ? 'green' : 'yellow' },
    { name: '台積電 ADR (TSM)', val: `$${m.tsm.value}`, sub: `日變動 ${fmtSigned(m.tsm.change_pct, 2, '%')}`, lamp: m.tsm.change_pct >= 0 ? 'green' : 'yellow' },
    { name: '黃金期貨 GC', val: `$${m.gold.value.toLocaleString()}`, sub: 'Cowen 領先止穩指標', lamp: m.gold.change_pct >= 0 ? 'green' : 'yellow' },
  ];
  document.getElementById('macro-grid').innerHTML = items
    .map((it) => `<div class="macro-box"><div class="macro-top"><span class="macro-name">${it.name}</span><span class="lamp ${it.lamp}"></span></div><div class="macro-val mono">${it.val}</div><div class="macro-sub">${it.sub}</div></div>`)
    .join('');
}

function switchTab(tab) {
  STATE.tab = tab;
  document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `panel-${tab}`));
  if (tab === 'inst' && RAW_DATA) renderInstChart(RAW_DATA);
}

function syncPills() {
  document.querySelectorAll('#series-btns .pill-btn').forEach((b) => b.classList.toggle('active', b.dataset.series === STATE.series));
  document.querySelectorAll('#range-btns .pill-btn').forEach((b) => b.classList.toggle('active', Number(b.dataset.range) === STATE.range));
  document.querySelectorAll('#gran-btns .pill-btn').forEach((b) => b.classList.toggle('active', b.dataset.gran === STATE.gran));
}

function renderAll() {
  if (!RAW_DATA) return;
  document.getElementById('data-date-badge').textContent = `基準 ${RAW_DATA.data_date}`;
  renderMetricStrip(RAW_DATA);
  renderRollingGrid(RAW_DATA);
  renderInstChart(RAW_DATA);
  renderInstTable(RAW_DATA);
  renderBottomTab(RAW_DATA);
  renderChipsTab(RAW_DATA);
  renderMacroTab(RAW_DATA);
}

async function loadData() {
  const res = await fetch(`data/market_data.json?t=${Date.now()}`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  RAW_DATA = await res.json();
  renderAll();
}

function openTradingView(raw) {
  const s = raw.trim().toUpperCase();
  if (!s) return;
  const sym = s.includes(':') ? s : (/^\d{4,6}[A-Z]?$/.test(s) ? `TWSE:${s}` : s);
  window.open(`https://tw.tradingview.com/chart/?symbol=${encodeURIComponent(sym)}`, '_blank', 'noopener');
}

function bindEvents() {
  document.querySelectorAll('.tab-btn').forEach((b) => b.addEventListener('click', () => switchTab(b.dataset.tab)));
  document.getElementById('jump-to-bottom').addEventListener('click', () => switchTab('bottom'));

  document.getElementById('color-scheme-select').addEventListener('change', (e) => {
    STATE.scheme = e.target.value;
    document.body.className = STATE.scheme === 'tw' ? 'scheme-tw' : 'scheme-intl';
    renderAll();
  });
  document.getElementById('reload-btn').addEventListener('click', () => loadData());

  document.querySelectorAll('#series-btns .pill-btn').forEach((b) => {
    b.addEventListener('click', () => {
      STATE.series = b.dataset.series;
      syncPills();
      renderRollingGrid(RAW_DATA);
      renderInstChart(RAW_DATA);
    });
  });
  document.querySelectorAll('#range-btns .pill-btn').forEach((b) => {
    b.addEventListener('click', () => {
      STATE.range = Number(b.dataset.range);
      syncPills();
      renderInstChart(RAW_DATA);
      renderInstTable(RAW_DATA);
    });
  });
  document.querySelectorAll('#gran-btns .pill-btn').forEach((b) => {
    b.addEventListener('click', () => {
      STATE.gran = b.dataset.gran;
      syncPills();
      renderInstChart(RAW_DATA);
      renderInstTable(RAW_DATA);
    });
  });

  document.getElementById('chk-cum').addEventListener('change', (e) => {
    STATE.showCum = e.target.checked;
    renderInstChart(RAW_DATA);
  });
  document.getElementById('chk-bluebars').addEventListener('change', (e) => {
    STATE.blueBars = e.target.checked;
    renderInstChart(RAW_DATA);
  });

  document.getElementById('inst-guide-btn').addEventListener('click', (e) => {
    const extra = document.getElementById('inst-guide-extra');
    const isHidden = extra.classList.toggle('hidden');
    e.target.textContent = isHidden ? '展開 ▾' : '收合 ▴';
  });

  document.getElementById('quick-search-form').addEventListener('submit', (e) => {
    e.preventDefault();
    openTradingView(document.getElementById('quick-search-input').value);
  });
  document.querySelectorAll('.q-chip').forEach((c) => {
    c.addEventListener('click', () => openTradingView(c.dataset.sym));
  });
}

bindEvents();
loadData().catch((err) => {
  document.getElementById('data-date-badge').textContent = `載入失敗: ${err.message}`;
});
