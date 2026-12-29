let RAW_DATA = null;
let INST_CHART = null;

const STATE = {
  page: 'bottom',      // bottom | institutional | futures | macro
  series: 'total',     // foreign | trust | dealer_total | total
  gran: 'day',         // day | week | month
  range: 132,          // number of daily bars before aggregation
  showTaiex: true,
  showCum: false,
  logScale: false,     // logarithmic right axis for multi-decade view
  zoomMode: 'xy',      // xy | x | y
  scheme: 'tw',        // tw | intl
};

const VALID_PAGES = ['bottom', 'institutional', 'futures', 'macro'];

function switchPage(page, updateHash = true) {
  const target = VALID_PAGES.includes(page) ? page : 'bottom';
  STATE.page = target;
  document.querySelectorAll('#page-nav .nav-pill').forEach((el) => {
    el.classList.toggle('active', el.dataset.page === target);
  });
  document.querySelectorAll('.panel-section[data-page]').forEach((sec) => {
    sec.classList.toggle('page-active', sec.dataset.page === target);
  });
  if (updateHash && window.location.hash !== `#${target}`) {
    history.pushState(null, '', `#${target}`);
  }
  window.scrollTo({ top: 0, behavior: 'instant' });
  if (target === 'institutional' && RAW_DATA) {
    requestAnimationFrame(() => renderInstChart(RAW_DATA));
  }
}

const SERIES_LABELS = {
  foreign: '外資買賣超 (億元)',
  trust: '投信買賣超 (億元)',
  dealer_total: '自營商合計 (億元)',
  total: '三大法人合計 (億元)',
};

function fmtSigned(v, digits = 2, suffix = '') {
  if (v === null || v === undefined || !Number.isFinite(v)) return '--';
  const sign = v > 0 ? '+' : '';
  return `${sign}${v.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}${suffix}`;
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
    pos: cs.getPropertyValue('--pos').trim() || '#ef4444',
    neg: cs.getPropertyValue('--neg').trim() || '#22c55e',
    gold: '#f5c451',
    cyan: '#38bdf8',
    grid: 'rgba(139, 151, 173, 0.12)',
    text: '#8b97ad',
  };
}

// Aggregate daily institutional rows into day / week / month
function aggregateRows(daily, gran) {
  if (gran === 'day') return daily;
  const map = new Map();
  for (const r of daily) {
    let key = r.date;
    if (gran === 'month') {
      key = r.date.slice(0, 7);
    } else if (gran === 'week') {
      const d = new Date(r.date + 'T00:00:00');
      const day = d.getDay() || 7;
      d.setDate(d.getDate() - day + 1); // Monday
      key = d.toISOString().slice(0, 10);
    }
    if (!map.has(key)) {
      map.set(key, {
        date: key,
        foreign: 0,
        trust: 0,
        dealer_self: 0,
        dealer_hedge: 0,
        dealer_total: 0,
        total: 0,
        taiex: r.taiex,
        taiex_first: r.taiex,
        taiex_change: 0,
      });
    }
    const acc = map.get(key);
    acc.foreign += r.foreign || 0;
    acc.trust += r.trust || 0;
    acc.dealer_self += r.dealer_self || 0;
    acc.dealer_hedge += r.dealer_hedge || 0;
    acc.dealer_total += r.dealer_total || 0;
    acc.total += r.total || 0;
    if (r.taiex) {
      if (!acc.taiex_first) acc.taiex_first = r.taiex;
      acc.taiex = r.taiex;
      acc.taiex_change = r.taiex - acc.taiex_first;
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

function renderSection1(d) {
  const bm = d.bottom_model;
  document.getElementById('short-prob').textContent = `${bm.short_bottom_prob}%`;
  document.getElementById('major-prob').textContent = `${bm.major_bottom_prob}%`;
  document.getElementById('short-prob-bar').style.width = `${bm.short_bottom_prob}%`;
  document.getElementById('major-prob-bar').style.width = `${bm.major_bottom_prob}%`;

  const passedCount = bm.checklist.filter((c) => c.passed).length;
  const badge = document.getElementById('regime-badge');
  if (passedCount >= 3) {
    badge.textContent = `大底確認訊號 (${passedCount}/5 達標)`;
  } else if (passedCount >= 1) {
    badge.textContent = `磨底觀察期 (${passedCount}/5 達標)`;
  } else {
    badge.textContent = `尚未見底・嚴守現金紀律 (0/5 達標)`;
  }

  const list = document.getElementById('bottom-checklist');
  list.innerHTML = bm.checklist
    .map(
      (c) => `
      <li class="${c.passed ? 'chk-pass' : ''}">
        <span class="chk-status">
          <span class="chk-icon">${c.passed ? '✅' : '❌'}</span>
          <span>${c.label}</span>
        </span>
        <span class="chk-val mono">${c.current}</span>
      </li>`
    )
    .join('');

  // Weekly EMAs
  const cur = d.technicals.close;
  const em = d.weekly_emas;
  document.getElementById('ladder-current-label').textContent =
    `加權 ${cur.toLocaleString()} ｜ RSI(14) ${d.technicals.rsi14} ｜ 回撤 ${d.technicals.drawdown_pct}%`;

  const emaItems = [
    { name: '週線 EMA 20', val: em.ema20, color: '#ef4444' },
    { name: '週線 EMA 50', val: em.ema50, color: '#fb923c' },
    { name: '週線 EMA 100', val: em.ema100, color: '#38bdf8' },
    { name: '週線 EMA 200', val: em.ema200, color: '#60a5fa' },
  ];
  document.getElementById('weekly-ema-pills').innerHTML = emaItems
    .map((e) => {
      const dist = ((e.val - cur) / cur) * 100;
      return `
        <div class="ema-pill">
          <div class="k">${e.name}</div>
          <div class="v mono" style="color:${e.color}">${fmtInt(e.val)}</div>
          <div class="d mono">${dist >= 0 ? '+' : ''}${dist.toFixed(1)}%</div>
        </div>`;
    })
    .join('');

  // DCA Tiers
  document.getElementById('dca-tiers-list').innerHTML = d.dca_plan.tiers
    .map((t) => {
      const hit = cur <= t.range_high;
      const distPct = ((t.trigger - cur) / cur) * 100;
      return `
        <div class="dca-row ${hit ? 'triggered' : ''}">
          <div>
            <div class="dca-name">${hit ? '🔥 ' : '🎯 '}${t.name}</div>
            <div class="dca-desc">${t.desc}</div>
          </div>
          <div>
            <div class="dca-range mono">${fmtInt(t.range_low)} ~ ${fmtInt(t.range_high)}</div>
            <div class="dca-dist mono">${hit ? '已進入區間' : `距 ${fmtInt(t.trigger)} 尚有 ${distPct.toFixed(1)}%`}</div>
          </div>
          <div class="dca-weight mono">配置 ${t.weight_pct}%</div>
        </div>`;
    })
    .join('');

  // Backtest Benchmarks
  document.getElementById('backtest-benchmarks').innerHTML = d.dca_plan.backtest_benchmarks
    .map(
      (b) => `
      <div class="bench-item">
        <strong>${b.name}</strong>
        <span class="mono">PF ${b.pf} ｜ 勝率 ${b.win_rate}% ｜ MDD ${b.mdd}%</span>
      </div>`
    )
    .join('');
}

function renderKpiCards(d) {
  const s = d.institutional_summary;
  const d20Px = d.institutional_daily.length >= 21
    ? ((s.taiex - d.institutional_daily[d.institutional_daily.length - 21].taiex) / d.institutional_daily[d.institutional_daily.length - 21].taiex) * 100
    : null;
  const d60Px = d.institutional_daily.length >= 61
    ? ((s.taiex - d.institutional_daily[d.institutional_daily.length - 61].taiex) / d.institutional_daily[d.institutional_daily.length - 61].taiex) * 100
    : null;

  const cards = [
    {
      key: null,
      name: '加權指數',
      streak: null,
      main: s.taiex.toLocaleString('en-US', { minimumFractionDigits: 2 }),
      mainClass: '',
      rows: [
        ['較前日', fmtSigned(s.taiex_change, 2), valClass(s.taiex_change)],
        ['近 20 日', d20Px !== null ? fmtSigned(d20Px, 2, '%') : '--', valClass(d20Px)],
        ['近 60 日', d60Px !== null ? fmtSigned(d60Px, 2, '%') : '--', valClass(d60Px)],
      ],
    },
    { key: 'foreign', name: '外資', obj: s.foreign },
    { key: 'trust', name: '投信', obj: s.trust },
    { key: 'dealer_total', name: '自營商', obj: s.dealer },
    { key: 'total', name: '三大法人合計', obj: s.total },
  ];

  const grid = document.getElementById('inst-kpi-grid');
  grid.innerHTML = cards
    .map((c) => {
      if (!c.obj) {
        return `
          <div class="kpi-card">
            <div class="kpi-top"><span class="kpi-name">${c.name}</span><span class="card-hint mono">${s.date}</span></div>
            <div class="kpi-main mono" style="color:var(--gold)">${c.main}</div>
            <div class="kpi-rows">
              ${c.rows.map((r) => `<div class="kpi-row"><span>${r[0]}</span><span class="mono ${r[2]}">${r[1]}</span></div>`).join('')}
            </div>
          </div>`;
      }
      const o = c.obj;
      const st = o.streak;
      const stText = `${st.dir === 'buy' ? '連買' : '連賣'} ${st.days} 日`;
      return `
        <div class="kpi-card ${STATE.series === c.key ? 'active' : ''}" data-card-series="${c.key}">
          <div class="kpi-top">
            <span class="kpi-name">${c.name}</span>
            <span class="streak-badge ${st.dir}">${stText}</span>
          </div>
          <div class="kpi-main mono ${valClass(o.today)}">${fmtSigned(o.today, 2, ' 億')}</div>
          <div class="kpi-rows">
            <div class="kpi-row"><span>近 5 日</span><span class="mono ${valClass(o.d5)}">${fmtSigned(o.d5, 1, ' 億')}</span></div>
            <div class="kpi-row"><span>近 20 日</span><span class="mono ${valClass(o.d20)}">${fmtSigned(o.d20, 1, ' 億')}</span></div>
            <div class="kpi-row"><span>近 60 日</span><span class="mono ${valClass(o.d60)}">${fmtSigned(o.d60, 1, ' 億')}</span></div>
          </div>
        </div>`;
    })
    .join('');

  grid.querySelectorAll('[data-card-series]').forEach((el) => {
    el.addEventListener('click', () => {
      STATE.series = el.dataset.cardSeries;
      syncToolbarUI();
      renderKpiCards(RAW_DATA);
      renderInstChart(RAW_DATA);
    });
  });
}

function renderInstChart(d) {
  const sliced = d.institutional_daily.slice(-STATE.range);
  const rows = aggregateRows(sliced, STATE.gran);
  const labels = rows.map((r) => r.date);
  const vals = rows.map((r) => r[STATE.series] || 0);
  const taiexVals = rows.map((r) => r.taiex);
  const colors = getColors();

  let cum = 0;
  const cumVals = vals.map((v) => {
    cum += v;
    return Math.round(cum * 100) / 100;
  });

  const datasets = [
    {
      type: 'bar',
      label: SERIES_LABELS[STATE.series],
      data: vals,
      backgroundColor: vals.map((v) => (v >= 0 ? colors.pos : colors.neg)),
      borderRadius: 2,
      yAxisID: 'y',
      order: 3,
    },
  ];

  if (STATE.showCum) {
    datasets.push({
      type: 'line',
      label: '區間累計買賣超 (億元)',
      data: cumVals,
      borderColor: colors.cyan,
      borderWidth: 2,
      pointRadius: 0,
      tension: 0.2,
      yAxisID: 'y',
      order: 2,
    });
  }

  if (STATE.showTaiex) {
    datasets.push({
      type: 'line',
      label: '加權指數',
      data: taiexVals,
      borderColor: colors.gold,
      borderWidth: 2,
      pointRadius: 0,
      tension: 0.15,
      yAxisID: 'y1',
      order: 1,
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
        legend: { labels: { color: '#cbd5e1', boxWidth: 12, font: { size: 12 } } },
        tooltip: {
          backgroundColor: 'rgba(11,14,20,0.95)',
          borderColor: '#334155',
          borderWidth: 1,
          titleColor: '#f5c451',
          bodyColor: '#e2e8f0',
        },
        zoom: {
          pan: {
            enabled: true,
            mode: STATE.zoomMode,
          },
          zoom: {
            wheel: { enabled: true, speed: 0.12 },
            pinch: { enabled: true },
            mode: STATE.zoomMode,
          },
          limits: {
            x: { min: 'original', max: 'original', minRange: 10 },
          },
        },
      },
      scales: {
        x: {
          ticks: { color: colors.text, maxTicksLimit: 10, font: { size: 11 } },
          grid: { display: false },
        },
        y: {
          position: 'left',
          ticks: { color: colors.text, font: { size: 11 } },
          grid: { color: colors.grid },
          title: { display: true, text: '億元', color: colors.text, font: { size: 11 } },
        },
        y1: {
          type: STATE.logScale ? 'logarithmic' : 'linear',
          display: STATE.showTaiex,
          position: 'right',
          ticks: { color: colors.gold, font: { size: 11 } },
          grid: { drawOnChartArea: false },
        },
      },
    },
  });
}

function renderInstTable(d) {
  const agg = aggregateRows(d.institutional_daily, STATE.gran);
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
        <td>${r.taiex ? r.taiex.toLocaleString('en-US', { minimumFractionDigits: 2 }) : '--'}</td>
        <td class="${valClass(r.taiex_change)}">${fmtSigned(r.taiex_change, 2)}</td>
      </tr>`
    )
    .join('');
}

function renderFuturesAndRetail(d) {
  const f = d.futures_chips;
  document.getElementById('fut-date').textContent = f.date;

  const netEl = document.getElementById('tx-foreign-net');
  netEl.textContent = `${fmtInt(f.tx_foreign_net)} 口`;
  netEl.className = `big-num mono ${valClass(f.tx_foreign_net)}`;

  document.getElementById('tx-foreign-long').textContent = fmtInt(f.tx_foreign_long);
  document.getElementById('tx-foreign-short').textContent = fmtInt(f.tx_foreign_short);

  const totOi = (f.tx_foreign_long || 0) + (f.tx_foreign_short || 0);
  const longPct = totOi > 0 ? (f.tx_foreign_long / totOi) * 100 : 50;
  document.getElementById('tx-long-bar').style.width = `${longPct}%`;
  document.getElementById('tx-short-bar').style.width = `${100 - longPct}%`;

  document.getElementById('tx-foreign-note').textContent =
    f.tx_foreign_net <= -80000
      ? '⚠️ 外資期貨淨空單處於極端避險高檔（>8萬口），需縮回 6–7 萬口內才代表避險鬆綁。'
      : f.tx_foreign_net <= -50000
        ? '🟡 外資維持中度避險空單，反彈上檔仍有壓。'
        : '✅ 外資期貨避險壓力已明顯減輕。';

  // Retail Ratio
  const mtxEl = document.getElementById('mtx-ratio');
  mtxEl.textContent = fmtSigned(f.mtx_retail_ratio, 2, '%');
  mtxEl.style.color = f.mtx_retail_ratio >= 15 ? '#ef4444' : f.mtx_retail_ratio <= 0 ? '#22c55e' : '#f5c451';

  const tmfEl = document.getElementById('tmf-ratio');
  tmfEl.textContent = fmtSigned(f.tmf_retail_ratio, 2, '%');
  tmfEl.style.color = f.tmf_retail_ratio >= 15 ? '#ef4444' : f.tmf_retail_ratio <= 0 ? '#22c55e' : '#f5c451';

  const rBadge = document.getElementById('retail-status-badge');
  if (f.mtx_retail_ratio >= 15) {
    rBadge.textContent = '🔴 散戶過度摸底警戒';
    rBadge.className = 'badge-pill';
  } else if (f.mtx_retail_ratio <= -10) {
    rBadge.textContent = '🟢 散戶絕望翻空（抄底訊號）';
    rBadge.className = 'badge-pill ok';
  } else {
    rBadge.textContent = '🟡 散戶多空拉鋸';
    rBadge.className = 'badge-pill warn';
  }

  const clamped = Math.max(-30, Math.min(30, f.mtx_retail_ratio || 0));
  const markerPct = ((clamped + 30) / 60) * 100;
  document.getElementById('retail-marker').style.left = `${markerPct}%`;
  document.getElementById('retail-note').textContent =
    f.mtx_retail_ratio >= 15
      ? '散戶仍在積極抄底做多，歷史上容易引發主力再殺破低點洗出停損盤。'
      : f.mtx_retail_ratio <= 0
        ? '散戶已轉為保守翻空，籌碼流向法人，有利左側分批佈局。'
        : '散戶多空比位於中性區，請搭配 K 線位階觀察。';

  // Options P/C & Margin
  document.getElementById('pc-ratio').textContent = `${f.pc_ratio}%`;
  document.getElementById('pc-oi-detail').textContent = `Put ${fmtInt(f.put_oi)} / Call ${fmtInt(f.call_oi)}`;
  const pcBadge = document.getElementById('pc-status-badge');
  if (f.pc_ratio >= 100) {
    pcBadge.textContent = '🟢 偏多支撐';
    pcBadge.className = 'badge-pill ok';
  } else {
    pcBadge.textContent = '🔴 空方壓制 (<100%)';
    pcBadge.className = 'badge-pill';
  }

  document.getElementById('margin-bal').textContent = `${f.margin_balance_yi.toLocaleString()} 億`;
  document.getElementById('margin-maint').textContent = `維持率 ${f.margin_maintenance_pct}%（追繳 130%）`;

  const mClamped = Math.max(130, Math.min(170, f.margin_maintenance_pct || 155));
  const mPct = ((mClamped - 130) / 40) * 100;
  document.getElementById('maint-marker').style.left = `${mPct}%`;
}

function renderMacro(d) {
  const m = d.macro;
  const vixLamp = m.vix.value >= 30 ? 'red' : m.vix.value >= 20 ? 'yellow' : 'green';
  const vixDesc = m.vix.value >= 30 ? '紅燈：極端恐慌' : m.vix.value >= 20 ? '黃燈：波動升溫' : '綠燈：恐慌降溫 (<20)';

  const items = [
    { name: 'VIX 恐慌指數', val: m.vix.value, sub: vixDesc, lamp: vixLamp },
    { name: '美債 10Y 殖利率', val: `${m.us10y.value}%`, sub: m.us10y.value >= 4.8 ? '高利率壓抑科技估值' : '利率壓力緩解', lamp: m.us10y.value >= 4.8 ? 'red' : 'green' },
    { name: '美國核心 PCE (YoY)', val: `${m.core_pce.value}%`, sub: `數據月份 ${m.core_pce.date.slice(0, 7)}`, lamp: m.core_pce.value >= 3.0 ? 'red' : 'yellow' },
    { name: '聯邦基金利率 EFFR', val: `${m.effr.value}%`, sub: '高利率緊縮週期', lamp: m.effr.value >= 4.0 ? 'red' : 'yellow' },
    { name: '高收益債利差 HY', val: `${m.hy_spread.value}%`, sub: m.hy_spread.value >= 4.0 ? '信用風險警戒' : '信用利差溫和', lamp: m.hy_spread.value >= 4.0 ? 'red' : 'yellow' },
    { name: '美元指數 DXY', val: m.dxy.value, sub: `日變動 ${fmtSigned(m.dxy.change_pct, 2, '%')}`, lamp: m.dxy.value >= 104 ? 'red' : 'green' },
    { name: '美元 / 台幣', val: m.usdtwd.value, sub: m.usdtwd.value >= 33 ? '外資匯出警戒 (≥33)' : '台幣相對回穩', lamp: m.usdtwd.value >= 33 ? 'red' : 'yellow' },
    { name: '費城半導體 SOX', val: m.sox.value.toLocaleString(), sub: `日變動 ${fmtSigned(m.sox.change_pct, 2, '%')}`, lamp: m.sox.change_pct >= 0 ? 'green' : 'yellow' },
    { name: '台積電 ADR (TSM)', val: `$${m.tsm.value}`, sub: `日變動 ${fmtSigned(m.tsm.change_pct, 2, '%')}`, lamp: m.tsm.change_pct >= 0 ? 'green' : 'yellow' },
    { name: '黃金期貨 GC', val: `$${m.gold.value.toLocaleString()}`, sub: 'Cowen 領先止穩指標', lamp: m.gold.change_pct >= 0 ? 'green' : 'yellow' },
  ];

  document.getElementById('macro-grid').innerHTML = items
    .map(
      (it) => `
      <div class="macro-card">
        <div class="macro-head">
          <span class="macro-name">${it.name}</span>
          <span class="lamp ${it.lamp}"></span>
        </div>
        <div class="macro-val mono">${it.val}</div>
        <div class="macro-sub">${it.sub}</div>
      </div>`
    )
    .join('');
}

function syncToolbarUI() {
  document.querySelectorAll('#series-btns .seg-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.series === STATE.series);
  });
  document.querySelectorAll('#gran-btns .seg-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.gran === STATE.gran);
  });
  document.querySelectorAll('#range-btns .seg-btn').forEach((b) => {
    b.classList.toggle('active', Number(b.dataset.range) === STATE.range);
  });
}

function renderAll() {
  if (!RAW_DATA) return;
  const upd = new Date(RAW_DATA.updated_at).toLocaleString('zh-TW', { hour12: false });
  document.getElementById('data-date-badge').textContent = `資料基準：${RAW_DATA.data_date} ｜ 同步：${upd}`;
  renderSection1(RAW_DATA);
  renderKpiCards(RAW_DATA);
  if (STATE.page === 'institutional') {
    requestAnimationFrame(() => renderInstChart(RAW_DATA));
  }
  renderInstTable(RAW_DATA);
  renderFuturesAndRetail(RAW_DATA);
  renderMacro(RAW_DATA);
}

async function loadData() {
  const res = await fetch(`data/market_data.json?t=${Date.now()}`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  RAW_DATA = await res.json();
  renderAll();
}

function bindEvents() {
  document.querySelectorAll('#page-nav .nav-pill').forEach((el) => {
    el.addEventListener('click', (e) => {
      e.preventDefault();
      switchPage(el.dataset.page, true);
    });
  });

  window.addEventListener('hashchange', () => {
    const h = window.location.hash.replace('#', '');
    switchPage(h || 'bottom', false);
  });

  const initHash = window.location.hash.replace('#', '');
  switchPage(initHash || 'bottom', false);

  document.getElementById('color-scheme-select').addEventListener('change', (e) => {
    STATE.scheme = e.target.value;
    document.body.className = STATE.scheme === 'tw' ? 'scheme-tw' : 'scheme-intl';
    renderAll();
  });

  document.getElementById('reload-btn').addEventListener('click', () => loadData());

  document.getElementById('chk-taiex').addEventListener('change', (e) => {
    STATE.showTaiex = e.target.checked;
    renderInstChart(RAW_DATA);
  });
  document.getElementById('chk-cum').addEventListener('change', (e) => {
    STATE.showCum = e.target.checked;
    renderInstChart(RAW_DATA);
  });

  document.querySelectorAll('#series-btns .seg-btn').forEach((b) => {
    b.addEventListener('click', () => {
      STATE.series = b.dataset.series;
      syncToolbarUI();
      renderKpiCards(RAW_DATA);
      renderInstChart(RAW_DATA);
    });
  });

  document.querySelectorAll('#gran-btns .seg-btn').forEach((b) => {
    b.addEventListener('click', () => {
      STATE.gran = b.dataset.gran;
      syncToolbarUI();
      renderInstChart(RAW_DATA);
      renderInstTable(RAW_DATA);
    });
  });

  document.querySelectorAll('#range-btns .seg-btn').forEach((b) => {
    b.addEventListener('click', () => {
      STATE.range = Number(b.dataset.range);
      syncToolbarUI();
      renderInstChart(RAW_DATA);
    });
  });

  document.getElementById('btn-axis-mode').addEventListener('click', (e) => {
    const order = ['xy', 'x', 'y'];
    const next = order[(order.indexOf(STATE.zoomMode) + 1) % order.length];
    STATE.zoomMode = next;
    e.currentTarget.textContent = next.toUpperCase();
    renderInstChart(RAW_DATA);
  });

  document.getElementById('btn-zoom-in').addEventListener('click', () => {
    if (INST_CHART && INST_CHART.zoom) {
      const z = STATE.zoomMode === 'xy' ? { x: 1.35, y: 1.35 } : STATE.zoomMode === 'x' ? { x: 1.35, y: 1 } : { x: 1, y: 1.35 };
      INST_CHART.zoom(z);
    }
  });
  document.getElementById('btn-zoom-out').addEventListener('click', () => {
    if (INST_CHART && INST_CHART.zoom) {
      const z = STATE.zoomMode === 'xy' ? { x: 0.74, y: 0.74 } : STATE.zoomMode === 'x' ? { x: 0.74, y: 1 } : { x: 1, y: 0.74 };
      INST_CHART.zoom(z);
    }
  });
  document.getElementById('btn-y-in').addEventListener('click', () => {
    if (INST_CHART && INST_CHART.zoom) INST_CHART.zoom({ x: 1, y: 1.35 });
  });
  document.getElementById('btn-y-out').addEventListener('click', () => {
    if (INST_CHART && INST_CHART.zoom) INST_CHART.zoom({ x: 1, y: 0.74 });
  });
  document.getElementById('btn-zoom-reset').addEventListener('click', () => {
    if (INST_CHART) {
      delete INST_CHART.options.scales.y.min;
      delete INST_CHART.options.scales.y.max;
      delete INST_CHART.options.scales.y1.min;
      delete INST_CHART.options.scales.y1.max;
      if (INST_CHART.resetZoom) INST_CHART.resetZoom();
      INST_CHART.update();
    }
  });
  document.getElementById('inst-chart').addEventListener('dblclick', () => {
    if (INST_CHART) {
      delete INST_CHART.options.scales.y.min;
      delete INST_CHART.options.scales.y.max;
      delete INST_CHART.options.scales.y1.min;
      delete INST_CHART.options.scales.y1.max;
      if (INST_CHART.resetZoom) INST_CHART.resetZoom();
      INST_CHART.update();
    }
  });

  // TradingView-style direct vertical-axis drag & wheel scaling on left (y) / right (y1) axis gutters
  const chartCanvas = document.getElementById('inst-chart');
  let yDrag = null;
  chartCanvas.addEventListener('mousedown', (e) => {
    if (!INST_CHART || !INST_CHART.chartArea) return;
    const rect = chartCanvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const area = INST_CHART.chartArea;
    let axisId = null;
    if (x < area.left) axisId = 'y';
    else if (x > area.right && STATE.showTaiex) axisId = 'y1';
    if (!axisId) return;
    const scale = INST_CHART.scales[axisId];
    if (!scale) return;
    yDrag = { axisId, startY: e.clientY, origMin: scale.min, origMax: scale.max };
    e.stopPropagation();
  }, true);

  window.addEventListener('mousemove', (e) => {
    if (!yDrag || !INST_CHART) return;
    const dy = e.clientY - yDrag.startY;
    const factor = Math.exp(dy * 0.008);
    const { origMin, origMax, axisId } = yDrag;
    if (axisId === 'y1' && STATE.logScale && origMin > 0) {
      const mid = Math.sqrt(origMin * origMax);
      const halfLog = (Math.log(origMax) - Math.log(origMin)) * 0.5 * factor;
      INST_CHART.options.scales[axisId].min = mid / Math.exp(halfLog);
      INST_CHART.options.scales[axisId].max = mid * Math.exp(halfLog);
    } else {
      const mid = (origMin + origMax) / 2;
      const half = ((origMax - origMin) / 2) * factor;
      INST_CHART.options.scales[axisId].min = mid - half;
      INST_CHART.options.scales[axisId].max = mid + half;
    }
    INST_CHART.update('none');
  });

  window.addEventListener('mouseup', () => {
    yDrag = null;
  });

  chartCanvas.addEventListener('mousemove', (e) => {
    if (!INST_CHART || !INST_CHART.chartArea || yDrag) return;
    const rect = chartCanvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const area = INST_CHART.chartArea;
    chartCanvas.style.cursor = (x < area.left || (x > area.right && STATE.showTaiex)) ? 'ns-resize' : 'grab';
  });
  document.getElementById('btn-log-scale').addEventListener('click', (e) => {
    STATE.logScale = !STATE.logScale;
    e.currentTarget.classList.toggle('active', STATE.logScale);
    renderInstChart(RAW_DATA);
  });
  document.getElementById('btn-fullscreen').addEventListener('click', () => {
    const card = document.querySelector('.chart-card');
    if (!document.fullscreenElement) {
      card.requestFullscreen?.();
    } else {
      document.exitFullscreen?.();
    }
  });
  document.addEventListener('fullscreenchange', () => {
    const btn = document.getElementById('btn-fullscreen');
    if (btn) btn.textContent = document.fullscreenElement ? '✕ 退出全螢幕' : '⛶ 全螢幕';
    if (INST_CHART) setTimeout(() => INST_CHART.resize(), 120);
  });
}

bindEvents();
loadData().catch((err) => {
  document.getElementById('data-date-badge').textContent = `載入失敗: ${err.message}`;
});
