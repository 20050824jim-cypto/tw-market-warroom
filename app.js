// =====================================================================
// v29: Universal TradingView Measure Tool & Interactive Chart Enhancer
// Automatically attaches to EVERY cartesian ECharts chart (Desktop & Mobile)
// =====================================================================
(function installUniversalTradingViewEngine() {
  if (typeof window === 'undefined' || typeof window.echarts === 'undefined') return;
  if (window.echarts.__tvWrapped) return;
  const origInit = window.echarts.init.bind(window.echarts);
  window.echarts.__tvWrapped = true;

  function pickPrimarySeries(opt) {
    const series = Array.isArray(opt?.series) ? opt.series : [];
    if (!series.length) return -1;
    const priorityRe = /加權指數|BTC|ETH|收盤|價格|DIX|恐慌|指數|殖利率|匯率|黃金|VIX|SOX|TSM|PCE|EFFR|DXY|COT|OI|淨流入|AUM|買賣超/i;
    // Prefer line series matching priority keywords
    for (let i = 0; i < series.length; i++) {
      const s = series[i];
      if (s && s.type === 'line' && priorityRe.test(String(s.name || ''))) return i;
    }
    // Prefer any line series with numeric data
    for (let i = 0; i < series.length; i++) {
      const s = series[i];
      if (s && s.type === 'line' && Array.isArray(s.data) && s.data.length >= 2) return i;
    }
    // Fallback to first bar/line series
    for (let i = 0; i < series.length; i++) {
      const s = series[i];
      if (s && (s.type === 'bar' || s.type === 'line') && Array.isArray(s.data) && s.data.length >= 2) return i;
    }
    return -1;
  }

  function extractVal(d) {
    if (d === null || d === undefined) return null;
    if (typeof d === 'number') return Number.isFinite(d) ? d : null;
    if (Array.isArray(d)) {
      const v = Number(d[1]);
      return Number.isFinite(v) ? v : null;
    }
    if (typeof d === 'object' && d.value !== undefined) {
      const v = Array.isArray(d.value) ? Number(d.value[1]) : Number(d.value);
      return Number.isFinite(v) ? v : null;
    }
    const v = Number(d);
    return Number.isFinite(v) ? v : null;
  }

  function fmtTvVal(v) {
    if (v === null || v === undefined || !Number.isFinite(v)) return '--';
    const abs = Math.abs(v);
    if (abs >= 1e9) return (v / 1e9).toFixed(2) + 'B';
    if (abs >= 1e6) return (v / 1e6).toFixed(2) + 'M';
    if (abs >= 1000) return v.toLocaleString('en-US', { maximumFractionDigits: 2 });
    if (abs >= 10) return v.toFixed(2);
    return v.toFixed(3).replace(/0+$/, '').replace(/\.$/, '');
  }

  function attachTvControls(chart, dom) {
    if (!dom || dom.__tvAttached) return;
    dom.__tvAttached = true;
    dom.classList.add('tv-chart-host');

    const bar = document.createElement('div');
    bar.className = 'tv-mini-bar';
    bar.innerHTML =
      '<button type="button" class="tv-mini-btn tv-btn-measure" title="TradingView 尺規測量 (快捷鍵 Shift+點擊)">📏 測量</button>' +
      '<button type="button" class="tv-mini-btn tv-btn-reset" title="重置縮放 (雙擊圖表)">↺</button>';
    dom.appendChild(bar);

    const overlay = document.createElement('div');
    overlay.className = 'tv-measure-overlay';
    overlay.innerHTML = '<svg class="tv-measure-svg" xmlns="http://www.w3.org/2000/svg"></svg>';
    dom.appendChild(overlay);
    const svg = overlay.querySelector('svg');

    const btnMeasure = bar.querySelector('.tv-btn-measure');
    const btnReset = bar.querySelector('.tv-btn-reset');

    const st = { active: false, p1: null, p2: null, locked: false, tipEl: null, boxEl: null };

    function setTip(txt) {
      if (!txt) {
        if (st.tipEl) { st.tipEl.remove(); st.tipEl = null; }
        return;
      }
      if (!st.tipEl) {
        st.tipEl = document.createElement('div');
        st.tipEl.className = 'tv-measure-tip';
        dom.appendChild(st.tipEl);
      }
      st.tipEl.textContent = txt;
    }

    function clearDrawing() {
      svg.innerHTML = '';
      if (st.boxEl) { st.boxEl.remove(); st.boxEl = null; }
      st.p1 = null;
      st.p2 = null;
      st.locked = false;
    }

    function setActive(on) {
      st.active = !!on;
      btnMeasure.classList.toggle('active', st.active);
      overlay.classList.toggle('capturing', st.active);
      if (st.active) {
        clearDrawing();
        setTip('點選起點 A');
      } else {
        setTip('');
        clearDrawing();
      }
    }

    function getPointAtClient(clientX, clientY) {
      const rect = dom.getBoundingClientRect();
      const px = clientX - rect.left;
      const py = clientY - rect.top;
      const opt = chart.getOption();
      const sIdx = pickPrimarySeries(opt);
      if (sIdx < 0) return null;
      const series = opt.series[sIdx];
      const xAxis = Array.isArray(opt.xAxis) ? opt.xAxis[0] : opt.xAxis;
      const xData = Array.isArray(xAxis?.data) ? xAxis.data : [];
      const sData = Array.isArray(series?.data) ? series.data : [];
      if (!sData.length) return null;

      let idx = -1;
      try {
        const coord = chart.convertFromPixel({ seriesIndex: sIdx }, [px, py]);
        if (Array.isArray(coord) && Number.isFinite(coord[0])) {
          idx = Math.round(coord[0]);
        }
      } catch {
        return null;
      }
      if (idx < 0) idx = 0;
      if (idx >= sData.length) idx = sData.length - 1;

      // Find nearest non-null value around idx
      let val = extractVal(sData[idx]);
      if (val === null) {
        for (let step = 1; step < 15; step++) {
          if (idx + step < sData.length && extractVal(sData[idx + step]) !== null) { idx += step; val = extractVal(sData[idx]); break; }
          if (idx - step >= 0 && extractVal(sData[idx - step]) !== null) { idx -= step; val = extractVal(sData[idx]); break; }
        }
      }
      if (val === null) return null;

      let snapPx = [px, py];
      try {
        const sp = chart.convertToPixel({ seriesIndex: sIdx }, [idx, val]);
        if (Array.isArray(sp) && Number.isFinite(sp[0]) && Number.isFinite(sp[1])) snapPx = sp;
      } catch {}

      const label = xData[idx] !== undefined ? String(xData[idx]) : `#${idx}`;
      return {
        idx,
        val,
        label,
        x: snapPx[0],
        y: snapPx[1],
        seriesName: series.name || '數值',
      };
    }

    function renderMeasure(a, b) {
      if (!a) { svg.innerHTML = ''; return; }
      const rect = dom.getBoundingClientRect();
      if (!b) {
        svg.innerHTML =
          `<circle cx="${a.x}" cy="${a.y}" r="5" fill="#f5c451" stroke="#0b0e14" stroke-width="2" />` +
          `<line x1="${a.x}" y1="0" x2="${a.x}" y2="${rect.height}" stroke="rgba(245,196,81,0.45)" stroke-dasharray="4 3" />`;
        return;
      }
      const delta = b.val - a.val;
      const isUp = delta >= 0;
      const stroke = isUp ? '#22c55e' : '#ef4444';
      const fill = isUp ? 'rgba(34, 197, 94, 0.14)' : 'rgba(239, 68, 68, 0.14)';
      const rx = Math.min(a.x, b.x);
      const ry = Math.min(a.y, b.y);
      const rw = Math.max(2, Math.abs(b.x - a.x));
      const rh = Math.max(2, Math.abs(b.y - a.y));

      svg.innerHTML =
        `<rect x="${rx}" y="${ry}" width="${rw}" height="${rh}" fill="${fill}" stroke="${stroke}" stroke-width="1.2" stroke-dasharray="4 3" rx="3" />` +
        `<line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" stroke="${stroke}" stroke-width="1.8" />` +
        `<circle cx="${a.x}" cy="${a.y}" r="4.5" fill="#f5c451" stroke="#0b0e14" stroke-width="1.8" />` +
        `<circle cx="${b.x}" cy="${b.y}" r="4.5" fill="${stroke}" stroke="#0b0e14" stroke-width="1.8" />`;

      const pct = Math.abs(a.val) > 1e-9 ? (delta / Math.abs(a.val)) * 100 : null;
      const sign = delta >= 0 ? '+' : '';
      const pctStr = pct !== null ? ` (${sign}${pct.toFixed(2)}%)` : '';
      const bars = Math.abs(b.idx - a.idx);
      let daysTxt = '';
      const tA = Date.parse(a.label);
      const tB = Date.parse(b.label);
      if (Number.isFinite(tA) && Number.isFinite(tB)) {
        daysTxt = ` · ${Math.round(Math.abs(tB - tA) / 86400000)} 天`;
      }

      if (!st.boxEl) {
        st.boxEl = document.createElement('div');
        st.boxEl.className = 'tv-measure-box';
        dom.appendChild(st.boxEl);
      }
      st.boxEl.className = `tv-measure-box ${isUp ? 'up' : 'down'}`;
      st.boxEl.innerHTML =
        `<div class="tv-measure-box-head">` +
          `<span class="tv-measure-series">${a.seriesName}</span>` +
          `<button type="button" class="tv-measure-close" title="關閉測量">✕</button>` +
        `</div>` +
        `<div class="tv-measure-pct">${sign}${fmtTvVal(delta)}${pctStr}</div>` +
        `<div class="tv-measure-meta">${fmtTvVal(a.val)} → ${fmtTvVal(b.val)}</div>` +
        `<div class="tv-measure-meta">${a.label} → ${b.label}</div>` +
        `<div class="tv-measure-meta">${bars} 根資料${daysTxt}</div>`;

      const closeBtn = st.boxEl.querySelector('.tv-measure-close');
      if (closeBtn) closeBtn.addEventListener('click', (ev) => { ev.stopPropagation(); setActive(false); });

      // Smart clamp position inside chart viewport
      const bw = st.boxEl.offsetWidth || 190;
      const bh = st.boxEl.offsetHeight || 96;
      let left = Math.max(a.x, b.x) + 10;
      if (left + bw > rect.width - 8) left = Math.min(a.x, b.x) - bw - 10;
      if (left < 8) left = Math.max(8, Math.min(rect.width - bw - 8, (a.x + b.x) / 2 - bw / 2));
      let top = Math.min(a.y, b.y) - 6;
      if (top + bh > rect.height - 8) top = rect.height - bh - 8;
      if (top < 38) top = 38;
      st.boxEl.style.left = `${Math.round(left)}px`;
      st.boxEl.style.top = `${Math.round(top)}px`;
    }

    btnMeasure.addEventListener('click', (e) => {
      e.stopPropagation();
      setActive(!st.active);
    });

    btnReset.addEventListener('click', (e) => {
      e.stopPropagation();
      setActive(false);
      try { chart.dispatchAction({ type: 'dataZoom', start: 0, end: 100 }); } catch {}
    });

    // Double-click chart to reset zoom
    dom.addEventListener('dblclick', () => {
      if (st.active) return;
      try { chart.dispatchAction({ type: 'dataZoom', start: 0, end: 100 }); } catch {}
    });

    // Desktop Shift+Click shortcut to immediately start measuring
    dom.addEventListener('mousedown', (e) => {
      if (!e.shiftKey || st.active) return;
      if (e.target.closest('.tv-mini-bar')) return;
      e.preventDefault();
      setActive(true);
      const pt = getPointAtClient(e.clientX, e.clientY);
      if (pt) {
        st.p1 = pt;
        renderMeasure(st.p1, null);
        setTip('移動滑鼠並點擊終點 B');
      }
    });

    overlay.addEventListener('pointerdown', (e) => {
      if (!st.active) return;
      e.preventDefault();
      e.stopPropagation();
      const pt = getPointAtClient(e.clientX, e.clientY);
      if (!pt) return;
      if (!st.p1 || st.locked) {
        clearDrawing();
        st.p1 = pt;
        renderMeasure(st.p1, null);
        setTip('點選終點 B');
      } else {
        st.p2 = pt;
        st.locked = true;
        renderMeasure(st.p1, st.p2);
        setTip('');
      }
    });

    overlay.addEventListener('pointermove', (e) => {
      if (!st.active || !st.p1 || st.locked || e.pointerType === 'touch') return;
      const pt = getPointAtClient(e.clientX, e.clientY);
      if (pt) renderMeasure(st.p1, pt);
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && st.active) setActive(false);
    });
  }

  window.echarts.init = function wrappedEchartsInit(dom, theme, opts) {
    const chart = origInit(dom, theme, opts);
    if (!dom) return chart;
    const id = dom.id || '';
    const isSkip =
      dom.classList.contains('mkt-spark-chart') ||
      dom.classList.contains('cs-g') ||
      /gauge|donut|spark/i.test(id);
    if (isSkip) return chart;

    const origSetOption = chart.setOption.bind(chart);
    chart.setOption = function wrappedSetOption(option, ...rest) {
      try {
        const hasCartesian =
          option &&
          option.xAxis &&
          Array.isArray(option.series) &&
          option.series.some((s) => s && (s.type === 'line' || s.type === 'bar' || s.type === 'candlestick'));
        if (hasCartesian) {
          // Ensure TradingView-style crosshair axisPointer
          if (option.tooltip && typeof option.tooltip === 'object' && !option.tooltip.axisPointer) {
            option.tooltip.axisPointer = {
              type: 'cross',
              lineStyle: { color: 'rgba(245, 196, 81, 0.55)', type: 'dashed' },
              crossStyle: { color: 'rgba(245, 196, 81, 0.45)' },
              label: { backgroundColor: '#1e293b', color: '#f5c451' },
            };
          }
          // Ensure inside zoom/pan on any time-series chart with >= 15 points
          const xArr = Array.isArray(option.xAxis) ? option.xAxis[0]?.data : option.xAxis?.data;
          if (!option.dataZoom && Array.isArray(xArr) && xArr.length >= 15) {
            option.dataZoom = [{ type: 'inside', xAxisIndex: 0, zoomOnMouseWheel: true, moveOnMouseMove: true }];
          }
          attachTvControls(chart, dom);
        }
      } catch {}
      return origSetOption(option, ...rest);
    };
    return chart;
  };
})();

let RAW_DATA = null;
let INST_CHART = null;
let FUT_CHART = null;
let MACRO_CHART = null;
let FED_CURRENT_CHART = null;
let FED_COMPARE_CHART = null;
let FED_HIST_CHART = null;
let FED_PRIOR_CHART = null;
let FED_DOT_CHART = null;
let CBC_HIST_CHART = null;
let CBC_PATH_CHART = null;
let CBC_PROBS_CHART = null;
let CHART_ROWS = [];
let yBounds = [null, null, null];

const STATE = {
  page: 'home',        // home | bottom | institutional | futures | cbc | macro | fed
  probTab: 'short',    // short | major | long
  newsCat: 'all',      // all | 台股 | 美股總經
  vipCat: 'all',       // all | trump | musk | fed | tech
  featuredIdx: 0,      // active slide index in Featured News Carousel
  stripPage: 0,        // active page index in 2-col News Strip
  series: 'total',     // foreign | trust | dealer_total | total
  gran: 'day',         // day | week | month
  range: 132,          // number of daily bars before aggregation
  showTaiex: true,
  showCum: false,
  logScale: false,     // logarithmic right axis for multi-decade view
  scheme: 'intl',      // locked to international green-up / red-down
  futMode: 'split',    // split | net | chg
  futRange: 132,       // number of trading days for futures chart
  showFutTaiex: true,
  macroKey: 'vix',     // active indicator on #macro chart
  macroRange: 'ALL',   // 3M | 6M | 1Y | 5Y | 10Y | ALL
  fgRange: 0,          // 0 = ALL | 90 | 180 | 250 | 750 | 1250
  btcEtfAsset: 'btc',    // btc | eth
  btcEtfMetric: 'flow',  // flow | aum | mcap | vol
  btcEtfRange: 'all',    // all | 1y | 90d | 30d
  btcHistRange: 'ALL',   // 1Y | 3Y | 5Y | ALL
  csRange: 'ALL',        // 1Y | 3Y | ALL
  usCotSym: 'spx',     // spx | nq
  usDixMode: 'dix',    // dix | gex
  usCalCat: 'all',     // all | fomc | infl | jobs | gdp | earn
  usCalUpcoming: true, // hide past events by default
  dcaCapital: 1000000, // TWD capital for DCA calculator
  dcaMode: 'etf',      // etf | tmf
  ccLog: true,         // BTC cycle chart log scale
  fomcMeetingIdx: 0,   // selected meeting index on #fed
  cbcMeetingIdx: 0,    // selected quarter index on #cbc
  fedTab: 'current',   // current | compare | probabilities | aggregated | historical | downloads | prior_hikes | dot_chart | dot_table
};

const VALID_PAGES = ['home', 'bottom', 'institutional', 'futures', 'cbc', 'fear', 'tw-news', 'macro', 'us-chips', 'fed', 'us-calendar', 'us-news', 'crypto-etf', 'crypto-deriv', 'crypto-cycle', 'crypto-score', 'crypto-news'];
const MARKET_MAP = {
  home: 'home',
  bottom: 'tw',
  institutional: 'tw',
  futures: 'tw',
  cbc: 'tw',
  fear: 'tw',
  'tw-news': 'tw',
  'crypto-etf': 'crypto',
  'crypto-deriv': 'crypto',
  'crypto-cycle': 'crypto',
  'crypto-score': 'crypto',
  'crypto-news': 'crypto',
  macro: 'us',
  'us-chips': 'us',
  fed: 'us',
  'us-calendar': 'us',
  'us-news': 'us',
};

function switchPage(page, updateHash = true) {
  let req = (page || '').trim().toLowerCase();
  let redirectedFromRates = false;
  if (req === 'rates') {
    req = 'fed';
    redirectedFromRates = true;
  } else if (req === 'tw') {
    req = 'bottom';
  } else if (req === 'us') {
    req = 'us-chips';
  } else if (req === 'crypto') {
    req = 'crypto-etf';
  }
  const target = VALID_PAGES.includes(req) ? req : 'home';
  const market = MARKET_MAP[target] || 'home';
  STATE.page = target;

  // 1. Primary nav (desktop topbar + mobile bottom tab bar)
  document.querySelectorAll('#primary-nav .primary-pill, #mobile-bottom-nav .mbn-item').forEach((el) => {
    el.classList.toggle('active', el.dataset.market === market);
  });

  // 2. Contextual sub-nav (hidden on #home, shown only in TW / US)
  const subNav = document.getElementById('sub-nav');
  if (subNav) {
    if (market === 'home') {
      subNav.hidden = true;
    } else {
      subNav.hidden = false;
      subNav.querySelectorAll('.sub-nav-group').forEach((grp) => {
        grp.classList.toggle('active', grp.dataset.group === market);
      });
      subNav.querySelectorAll('.nav-pill').forEach((el) => {
        el.classList.toggle('active', el.dataset.page === target);
      });
    }
  }

  // 3. Active page section
  document.querySelectorAll('.panel-section[data-page]').forEach((sec) => {
    sec.classList.toggle('page-active', sec.dataset.page === target);
  });

  // 4. Hash sync
  if (redirectedFromRates) {
    history.replaceState(null, '', '#fed');
  } else if (updateHash && window.location.hash !== `#${target}`) {
    history.pushState(null, '', `#${target}`);
  }
  window.scrollTo({ top: 0, behavior: 'instant' });

  // 5. Render & resize ECharts cleanly after section becomes visible
  if (target === 'home' && RAW_DATA) {
    requestAnimationFrame(() => {
      renderHomeMarkets(RAW_DATA);
      setTimeout(() => resizeHomeSparkCharts(), 60);
    });
  }
  if (target === 'institutional' && RAW_DATA) {
    requestAnimationFrame(() => {
      renderInstChart(RAW_DATA);
      drawTwBreadthChart(RAW_DATA);
      setTimeout(() => { INST_CHART && INST_CHART.resize(); resizeFearCryptoCharts(); }, 60);
    });
  }
  if (target === 'futures' && RAW_DATA) {
    requestAnimationFrame(() => {
      renderFuturesTxChart(RAW_DATA);
      setTimeout(() => FUT_CHART && FUT_CHART.resize(), 60);
    });
  }
  if (target === 'macro' && RAW_DATA) {
    requestAnimationFrame(() => {
      renderMacroChart(RAW_DATA);
      setTimeout(() => MACRO_CHART && MACRO_CHART.resize(), 60);
    });
  }
  if (target === 'fed' && RAW_DATA) {
    requestAnimationFrame(() => {
      renderFedActiveView(RAW_DATA);
      setTimeout(() => {
        [FED_CURRENT_CHART, FED_COMPARE_CHART, FED_HIST_CHART, FED_PRIOR_CHART, FED_DOT_CHART].forEach((c) => c && c.resize());
      }, 60);
    });
  }
  if ((target === 'fear' || target === 'crypto-etf' || target === 'crypto-deriv' || target === 'crypto-cycle' || target === 'crypto-score' || target === 'us-chips') && RAW_DATA) {
    requestAnimationFrame(() => {
      if (target === 'us-chips') drawUsChipsCharts(RAW_DATA);
      else if (target === 'crypto-cycle') drawCryptoCycleChart(RAW_DATA);
      else renderFearCryptoCharts(RAW_DATA, target);
      setTimeout(() => resizeFearCryptoCharts(), 60);
    });
  }
  if (target === 'cbc' && RAW_DATA) {
    requestAnimationFrame(() => {
      renderCbcCharts(RAW_DATA);
      setTimeout(() => {
        [CBC_HIST_CHART, CBC_PATH_CHART, CBC_PROBS_CHART].forEach((c) => c && c.resize());
      }, 60);
    });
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
  const longProb = bm.long_bottom_prob ?? 20;
  const longEl = document.getElementById('long-prob');
  const longBar = document.getElementById('long-prob-bar');
  const longSub = document.getElementById('long-prob-sub');
  if (longEl) longEl.textContent = `${longProb}%`;
  if (longBar) longBar.style.width = `${longProb}%`;
  if (longSub && bm.long_bottom_note) longSub.textContent = bm.long_bottom_note;

  const passedCount = bm.checklist.filter((c) => c.passed).length;
  const totalCount = bm.checklist.length || 6;
  const badge = document.getElementById('regime-badge');
  if (passedCount >= 4) {
    badge.textContent = `黃金左側抄底區 (${passedCount}/${totalCount} 達標)`;
  } else if (passedCount >= 2) {
    badge.textContent = `左側磨底觀察 (${passedCount}/${totalCount} 達標)`;
  } else {
    badge.textContent = `尚未見底・嚴守現金紀律 (${passedCount}/${totalCount} 達標)`;
  }

  // 3-Layer SOP Awakening Box
  const sop = bm.sop_awakening;
  const sopBox = document.getElementById('sop-awake-box');
  if (sop && sopBox) {
    sopBox.className = `sop-awake-box ${sop.level || 'sleep'}`;
    const sopBadge = document.getElementById('sop-awake-badge');
    sopBadge.textContent = sop.status_text;
    sopBadge.className = `sop-awake-badge ${sop.level || 'sleep'}`;
    document.getElementById('sop-awake-summary').textContent = sop.summary_text;

    const grid = document.getElementById('sop-layers-grid');
    grid.innerHTML = (sop.layers || [])
      .map((l) => {
        const icon = l.status === 'pass' ? '🟢' : l.status === 'partial' ? '🟡' : '🔴';
        return `
          <div class="sop-layer-pill ${l.status}" data-jump="${l.target_page}" title="點擊跳轉至對應分頁檢視明細">
            <div class="sop-layer-top">
              <span>${l.step}. ${l.title}</span>
              <span>${icon}</span>
            </div>
            <div class="sop-layer-detail mono">${l.detail}</div>
          </div>`;
      })
      .join('');
    grid.querySelectorAll('.sop-layer-pill').forEach((el) => {
      el.addEventListener('click', () => {
        const pg = el.dataset.jump;
        if (pg && pg !== 'bottom') switchPage(pg, true);
      });
    });
  }

  // Switchable probability breakdown checklist (Short / Major / Long)
  renderProbChecklist(d);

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

  // Verified 26-Year Left-Side Dip Systems & Extra Indicators
  const indEl = document.getElementById('adv-dip-indicators');
  const sysEl = document.getElementById('verified-dip-systems');
  if (indEl && sysEl) {
    const t = d.technicals || {};
    const vixNow = d.macro?.vix?.value ?? '--';
    const vixPeak = t.vix_peak10 ?? vixNow;
    const bias200 = t.bias200_pct ?? (t.sma200 ? Number((((cur - t.sma200) / t.sma200) * 100).toFixed(2)) : 0);
    const dist60 = t.sma60 && cur ? Number((((t.sma60 - cur) / cur) * 100).toFixed(1)) : 0;
    const rsi2 = t.rsi2 ?? '--';
    const macdDif = t.macd_dif ?? '--';
    const macdHist = t.macd_hist ?? '--';
    const macdNote = typeof macdDif === 'number'
      ? (macdDif < 0 ? (macdHist > 0 ? '零軸下紅柱反彈' : '零軸下空頭') : (macdHist > 0 ? '零軸上多頭' : '零軸上整理'))
      : '--';

    const pills = [
      { k: '200MA 年線乖離', v: `${bias200 >= 0 ? '+' : ''}${bias200}%`, d: bias200 <= -10 ? '✅ 已進便宜區 (≤ -10%)' : '門檻 ≤ -10%', hit: bias200 <= -10 },
      { k: 'VIX 恐慌共振 (10日高)', v: `${vixPeak}`, d: vixPeak >= 30 ? '✅ 全球恐慌達標 (≥ 30)' : `現 ${vixNow}｜未恐慌 (< 30)`, hit: vixPeak >= 30 },
      { k: '60MA 季線右側確認', v: `${fmtInt(t.sma60)}`, d: cur > (t.sma60 || 999999) ? '✅ 已站上季線' : `尚差 +${dist60}%`, hit: cur > (t.sma60 || 999999) },
      { k: 'Connors RSI(2)', v: `${rsi2}`, d: typeof rsi2 === 'number' && rsi2 <= 5 ? '✅ 極端超賣 (≤ 5)' : '牛市急殺門檻 ≤ 5', hit: typeof rsi2 === 'number' && rsi2 <= 5 && bias200 > 0 },
      { k: 'MACD (12,26,9)', v: typeof macdHist === 'number' ? `${macdHist >= 0 ? '+' : ''}${macdHist}` : '--', d: `DIF ${macdDif}｜${macdNote}`, hit: false },
    ];
    indEl.innerHTML = pills
      .map(
        (p) => `
        <div class="adv-pill ${p.hit ? 'hit' : ''}">
          <div class="k">${p.k}</div>
          <div class="v mono">${p.v}</div>
          <div class="d mono">${p.d}</div>
        </div>`
      )
      .join('');

    const systems = d.verified_dip_systems || [];
    sysEl.innerHTML = systems
      .map(
        (s) => `
        <div class="dip-sys-box ${s.triggered ? 'triggered' : ''}">
          <div class="dip-sys-head">
            <div class="dip-sys-title">${s.name}</div>
            <span class="dip-sys-status ${s.triggered ? 'active' : ''}">${s.triggered ? '🔥 觸發進場' : '⬜ 等待條件'}</span>
          </div>
          <div class="dip-sys-metrics mono">26Y PF ${s.pf} ｜ 勝率 ${s.win_rate}% ｜ 累計 +${s.total_return_pct}% ｜ ${s.trades} 筆</div>
          <ul class="dip-sys-conds">
            ${s.conditions
              .map(
                (c) => `<li><span>${c.passed ? '✅' : '❌'} ${c.label}</span><span class="mono" style="color:var(--text-dim)">${c.current}</span></li>`
              )
              .join('')}
          </ul>
          <div class="dip-sys-exit">出場紀律：${s.exit_rule}</div>
        </div>`
      )
      .join('');
  }
}

function buildProbBreakdowns(d) {
  const technicals = d.technicals || {};
  const weekly_emas = d.weekly_emas || {};
  const futures_chips = d.futures_chips || {};
  const macro = d.macro || {};

  const dd30MinVal = technicals.dd30_min_pct ?? technicals.drawdown_pct ?? 0;
  const priceCheap = dd30MinVal <= -20 || (technicals.close ?? 999999) <= (weekly_emas.ema100 ?? 34800) * 1.03;
  const nearEma200 = (technicals.close ?? 40000) <= (weekly_emas.ema200 ?? 28606) * 1.05;
  const rsi14Now = technicals.rsi14 ?? 50;
  const rsi14Min15 = technicals.rsi14_min15 ?? rsi14Now;
  const rsiWashOk = rsi14Min15 <= 35;

  const twFg = d.fear_greed?.taiwan || {};
  const fgHist15 = (twFg.history_90d || []).slice(-15).map((r) => r.score).filter(Number.isFinite);
  const fgNow = Number.isFinite(twFg.score) ? twFg.score : 50;
  const fgMin15 = fgHist15.length ? roundVal(Math.min(...fgHist15, fgNow), 1) : fgNow;
  const fgWashOk = fgMin15 <= 18;

  const vixNow = macro.vix?.value ?? 15;
  const vixPeak10 = technicals.vix_peak10 ?? vixNow;
  const vixPanicOk = vixPeak10 >= 28;

  const mtxRatio = futures_chips.mtx_retail_ratio ?? 0;
  const retailOk = mtxRatio <= 0;
  const retailOverheated = mtxRatio >= 15;

  const curBias200 = technicals.bias200_pct ?? 0;
  const marginPct = futures_chips.margin_maintenance_pct ?? 165;
  const leverageWashOk = marginPct <= 145 || curBias200 <= -10;

  const fed = d.rates?.fed;
  const nextFedM = fed?.meetings?.[0];
  let nextHikeProb = 0;
  if (nextFedM && Array.isArray(fed?.current_range_bps)) {
    const curLow = fed.current_range_bps[0];
    for (const [bk, pv] of Object.entries(nextFedM.probs || {})) {
      if (parseInt(String(bk).split('-')[0], 10) > curLow) nextHikeProb += Number(pv) || 0;
    }
  }
  const us10yV = macro.us10y?.value ?? 5.0;
  const pceV = macro.core_pce?.value ?? 3.4;
  const dxyV = macro.dxy?.value ?? 106;
  const hyV = macro.hy_spread?.value ?? 3.5;
  const goldV = macro.gold?.value ?? 3500;
  const geoHits = (Array.isArray(d.vip_feed) ? d.vip_feed : []).filter((v) => /戰|伊朗|俄烏|關稅|制裁|核|中東|衝突|台海/.test(v.title || '')).length;
  const geoHigh = geoHits >= 2 || goldV >= 3200;

  return {
    short: {
      title: '短線波段底（2–4週）參考指標｜基準 10%',
      items: [
        { label: '價格位階便宜區（近30日回撤 ≤ -20%）', current: `回撤 ${dd30MinVal}%`, passed: priceCheap, impact: priceCheap ? '+15%' : '0%' },
        { label: '技術面深洗超賣（近15日最低 RSI14 ≤ 35）', current: `最低 ${rsi14Min15} (現 ${rsi14Now})`, passed: rsiWashOk, impact: rsiWashOk ? '+15%' : '0%' },
        { label: '台股恐慌貪婪極度恐慌（近15日最低 ≤ 18）', current: `最低 ${fgMin15} (現 ${fgNow})`, passed: fgWashOk, impact: fgWashOk ? '+25%' : (fgMin15 <= 25 ? '+8%' : '0%') },
        { label: '美股 VIX 恐慌共振（近10日最高 ≥ 28）', current: `最高 ${vixPeak10} (現 ${vixNow})`, passed: vixPanicOk, impact: vixPanicOk ? '+15%' : '0%' },
        { label: '散戶認賠籌碼洗淨（小台多空比 ≤ 0%）', current: `${mtxRatio >= 0 ? '+' : ''}${mtxRatio}%`, passed: retailOk, impact: retailOk ? '+15%' : (retailOverheated ? '-10%' : '0%') },
      ],
    },
    major: {
      title: '中線趨勢大底（3–6月）參考指標｜基準 10%',
      items: [
        { label: '價格位階便宜區（近30日回撤 ≤ -20% 或近週線EMA100）', current: `回撤 ${dd30MinVal}%`, passed: priceCheap, impact: priceCheap ? '+15%' : '0%' },
        { label: '逼近週線 EMA 200 黃金鐵板帶（現價 ≤ EMA200 × 1.05）', current: `EMA200 ${fmtInt(weekly_emas.ema200)}`, passed: nearEma200, impact: nearEma200 ? '+15%' : '0%' },
        { label: '恐慌貪婪極度恐慌（≤ 18 加20%／≤ 15 再加10%）', current: `最低 ${fgMin15} (現 ${fgNow})`, passed: fgWashOk, impact: fgMin15 <= 15 ? '+30%' : (fgWashOk ? '+20%' : '0%') },
        { label: '跨市場美股 VIX 恐慌共振（近10日最高 ≥ 28）', current: `最高 ${vixPeak10} (現 ${vixNow})`, passed: vixPanicOk, impact: vixPanicOk ? '+10%' : '0%' },
        { label: '散戶認賠籌碼洗淨（小台多空比 ≤ 0%）', current: `${mtxRatio >= 0 ? '+' : ''}${mtxRatio}%`, passed: retailOk, impact: retailOk ? '+15%' : (retailOverheated ? '-5%' : '0%') },
        { label: '槓桿斷頭或深跌年線（維持率 ≤ 145% 或年線乖離 ≤ -10%）', current: `維持率 ${marginPct}% ｜ 乖離 ${curBias200}%`, passed: leverageWashOk, impact: leverageWashOk ? '+15%' : '0%' },
      ],
    },
    long: {
      title: '長線總經地緣底（6–18月）參考指標｜基準 45%',
      items: [
        { label: 'Fed 利率週期（升息機率 ≤ 15% 寬鬆 ／ ≥ 50% 緊縮壓抑）', current: `下次升息機率 ${Math.round(nextHikeProb)}%`, passed: nextHikeProb <= 15, impact: nextHikeProb <= 15 ? '+15%' : (nextHikeProb >= 50 ? '-15%' : '0%') },
        { label: '美債 10Y 殖利率（≤ 4.2% 友善 ／ ≥ 4.8% 壓抑估值）', current: `${us10yV}%`, passed: us10yV <= 4.2, impact: us10yV <= 4.2 ? '+12%' : (us10yV >= 4.8 ? '-10%' : '0%') },
        { label: '美國核心 PCE 通膨（≤ 2.5% 受控 ／ ≥ 3.0% 頑固）', current: `${pceV}%`, passed: pceV <= 2.5, impact: pceV <= 2.5 ? '+12%' : (pceV >= 3.0 ? '-10%' : '0%') },
        { label: '美元指數 DXY（≤ 100 資金回流 ／ ≥ 105 強美元抽資）', current: `${dxyV}`, passed: dxyV <= 100, impact: dxyV <= 100 ? '+10%' : (dxyV >= 105 ? '-8%' : '0%') },
        { label: '高收益債信用利差 HY（≥ 4.8% 代表景氣衰退已充分定價）', current: `${hyV}%`, passed: hyV >= 4.8, impact: hyV >= 4.8 ? '+12%' : '0%' },
        { label: '地緣政治與關稅避險（黃金 < $3,200 且戰事/關稅降溫）', current: `黃金 $${goldV} ｜ 風險新聞 ${geoHits} 則`, passed: !geoHigh, impact: !geoHigh ? '+8%' : '-10%' },
      ],
    },
  };
}

function renderProbChecklist(d) {
  const listEl = document.getElementById('bottom-checklist');
  if (!listEl || !d) return;
  const tab = STATE.probTab || 'short';
  const bk = buildProbBreakdowns(d)[tab] || buildProbBreakdowns(d).short;
  const titleEl = document.getElementById('checklist-title');
  if (titleEl) titleEl.textContent = bk.title;

  document.querySelectorAll('.prob-box[data-prob-tab]').forEach((el) => {
    el.classList.toggle('active', el.dataset.probTab === tab);
  });
  document.querySelectorAll('#prob-tab-btns .seg-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.probTab === tab);
  });

  listEl.innerHTML = bk.items
    .map((c) => {
      const impCls = c.impact.startsWith('+') ? 'pos' : c.impact.startsWith('-') ? 'neg' : '';
      return `
      <li class="${c.passed ? 'chk-pass' : ''}">
        <span class="chk-status">
          <span class="chk-icon">${c.passed ? '✅' : '❌'}</span>
          <span>${c.label}</span>
        </span>
        <span class="chk-val mono">${c.current}<span class="chk-weight ${impCls}">${c.impact}</span></span>
      </li>`;
    })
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

function getRangeZoom(rows) {
  if (!rows.length) return { start: 0, end: 100 };
  const lastIdx = rows.length - 1;
  if (STATE.range >= 99999) return { startValue: 0, endValue: lastIdx };
  const approxPerDay = STATE.gran === 'month' ? 21 : STATE.gran === 'week' ? 5 : 1;
  const bars = Math.max(8, Math.round(STATE.range / approxPerDay));
  const startIdx = Math.max(0, lastIdx - bars + 1);
  return { startValue: startIdx, endValue: lastIdx };
}

function renderInstChart(d, keepZoom = false) {
  const chartEl = document.getElementById('inst-chart');
  if (!chartEl || typeof echarts === 'undefined') return;
  if (!INST_CHART) {
    INST_CHART = echarts.init(chartEl);
    window.addEventListener('resize', () => INST_CHART && INST_CHART.resize());
  }

  const rows = aggregateRows(d.institutional_daily, STATE.gran);
  CHART_ROWS = rows;
  const labels = rows.map((r) => r.date);
  const vals = rows.map((r) => r[STATE.series] || 0);
  const taiexVals = rows.map((r) => r.taiex);
  const colors = getColors();

  let cum = 0;
  const cumVals = vals.map((v) => {
    cum += v;
    return Math.round(cum * 100) / 100;
  });

  let zoom = {};
  if (keepZoom) {
    const dz = INST_CHART.getOption()?.dataZoom?.[0];
    if (dz) zoom = { start: dz.start, end: dz.end };
  } else {
    zoom = getRangeZoom(rows);
  }

  INST_CHART.setOption(
    {
      backgroundColor: 'transparent',
      animation: false,
      legend: {
        top: 0,
        textStyle: { color: '#9aa0ad' },
        data: ['買超', '賣超', ...(STATE.showTaiex ? ['加權指數'] : []), ...(STATE.showCum ? ['累計買賣超'] : [])],
      },
      grid: { left: 70, right: 82, top: 48, bottom: 80 },
      tooltip: {
        trigger: 'axis',
        axisPointer: {
          type: 'cross',
          lineStyle: { color: 'rgba(245, 196, 81, 0.55)', type: 'dashed' },
          crossStyle: { color: 'rgba(245, 196, 81, 0.45)', type: 'dashed' },
          label: { backgroundColor: '#1e293b', borderColor: '#f5c451', borderWidth: 1, color: '#f8fafc', fontFamily: 'JetBrains Mono, monospace', fontSize: 11 },
        },
        formatter: (ps) => {
          if (!ps?.length) return '';
          updateTvHud(ps[0].dataIndex);
          return ''; // TradingView mode: live values pinned in top-left HUD bar without blocking chart
        },
      },
      xAxis: {
        type: 'category',
        data: labels,
        axisLine: { lineStyle: { color: '#222b3d' } },
        axisLabel: { color: colors.text },
      },
      yAxis: [
        {
          type: 'value',
          name: '億元',
          nameTextStyle: { color: colors.text },
          min: yBounds[0] ? yBounds[0][0] : null,
          max: yBounds[0] ? yBounds[0][1] : null,
          axisLabel: { color: colors.text, formatter: (v) => Math.round(v).toLocaleString() },
          splitLine: { lineStyle: { color: 'rgba(139, 151, 173, 0.12)' } },
        },
        {
          type: STATE.logScale ? 'log' : 'value',
          scale: true,
          show: STATE.showTaiex,
          position: 'right',
          min: yBounds[1] ? yBounds[1][0] : null,
          max: yBounds[1] ? yBounds[1][1] : null,
          axisLabel: { color: colors.gold, formatter: (v) => Math.round(v).toLocaleString() },
          splitLine: { show: false },
        },
        {
          type: 'value',
          show: false,
          scale: false,
          min: yBounds[2] ? yBounds[2][0] : null,
          max: yBounds[2] ? yBounds[2][1] : null,
        },
      ],
      dataZoom: [
        { type: 'inside', minValueSpan: 8, zoomOnMouseWheel: true, moveOnMouseMove: true, moveOnMouseWheel: false, ...zoom },
        {
          type: 'slider',
          height: 24,
          bottom: 20,
          minValueSpan: 8,
          borderColor: '#222b3d',
          textStyle: { color: colors.text },
          fillerColor: 'rgba(245, 196, 81, 0.12)',
          dataBackground: { lineStyle: { color: '#3a4152' }, areaStyle: { color: '#171e2d' } },
          ...zoom,
        },
      ],
      series: [
        {
          name: '買超',
          type: 'bar',
          stack: 'v',
          large: true,
          barMaxWidth: 14,
          itemStyle: { color: colors.pos },
          data: vals.map((v) => (v > 0 ? +v.toFixed(2) : '-')),
        },
        {
          name: '賣超',
          type: 'bar',
          stack: 'v',
          large: true,
          barMaxWidth: 14,
          itemStyle: { color: colors.neg },
          data: vals.map((v) => (v < 0 ? +v.toFixed(2) : '-')),
        },
        ...(STATE.showTaiex
          ? [{
              name: '加權指數',
              type: 'line',
              yAxisIndex: 1,
              showSymbol: false,
              smooth: false,
              lineStyle: { color: colors.gold, width: 1.8 },
              itemStyle: { color: colors.gold },
              connectNulls: true,
              data: taiexVals,
            }]
          : []),
        ...(STATE.showCum
          ? [{
              name: '累計買賣超',
              type: 'line',
              yAxisIndex: 2,
              showSymbol: false,
              lineStyle: { color: colors.cyan, width: 1.6, type: 'dashed' },
              itemStyle: { color: colors.cyan },
              data: cumVals,
            }]
          : []),
      ],
    },
    { notMerge: true }
  );
  INST_CHART.resize();
  syncAxisUi();
  updateTvHud(CHART_ROWS.length - 1);
}

function updateTvHud(idx) {
  const hud = document.getElementById('tv-inst-hud');
  if (!hud || !CHART_ROWS.length) return;
  const r = CHART_ROWS[Math.max(0, Math.min(CHART_ROWS.length - 1, idx))];
  if (!r) return;
  const colors = getColors();
  const v = r[STATE.series] ?? 0;
  const vCol = v >= 0 ? colors.pos : colors.neg;
  const txTxt = r.taiex
    ? `<span>加權 <b style="color:#f5c451">${r.taiex.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</b> <span style="color:${(r.taiex_change || 0) >= 0 ? colors.pos : colors.neg}">(${fmtSigned(r.taiex_change, 2)})</span></span>`
    : '';
  const detail = STATE.series === 'total'
    ? `<span style="color:#8b97ad">外 ${fmtSigned(r.foreign, 1)} ｜ 投 ${fmtSigned(r.trust, 1)} ｜ 自 ${fmtSigned(r.dealer_total, 1)}</span>`
    : '';
  hud.innerHTML = `<span class="tv-hud-date">${r.date}</span><span>${SERIES_LABELS[STATE.series]} <b style="color:${vCol}">${fmtSigned(v, 2, '億')}</b></span>${detail}${txTxt}`;
}

function syncAxisUi() {
  const btnLog = document.getElementById('btnLog');
  const btnAuto = document.getElementById('btnAuto');
  const yRight = document.getElementById('yAxisRight');
  if (!btnLog || !btnAuto || !yRight) return;
  const isAuto = !yBounds[0] && !yBounds[1] && !yBounds[2];
  btnAuto.classList.toggle('active', isAuto);
  btnLog.classList.toggle('active', !!STATE.logScale);
  yRight.style.display = STATE.showTaiex ? '' : 'none';
  btnLog.style.display = STATE.showTaiex ? '' : 'none';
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

function fmtSignedInt(v) {
  if (v === null || v === undefined || !Number.isFinite(v)) return '--';
  const r = Math.round(v);
  return `${r > 0 ? '+' : ''}${r.toLocaleString('en-US')}`;
}

function renderFuturesTxChart(d) {
  const el = document.getElementById('fut-tx-chart');
  if (!el) return;
  const rows = Array.isArray(d.foreign_tx_daily) ? d.foreign_tx_daily : [];
  if (rows.length === 0) return;

  if (!FUT_CHART) {
    FUT_CHART = echarts.init(el);
    window.addEventListener('resize', () => FUT_CHART && FUT_CHART.resize());
  }

  const colors = getColors();
  const dates = rows.map((r) => r.date);
  const taiexVals = rows.map((r) => (r.taiex !== null && r.taiex !== undefined ? r.taiex : null));

  const totalLen = rows.length;
  const want = Math.min(STATE.futRange, totalLen);
  const startPct = totalLen > 0 ? Math.max(0, ((totalLen - want) / totalLen) * 100) : 0;

  let series = [];
  let yLeftName = '口數 (口)';

  if (STATE.futMode === 'split') {
    series = [
      {
        name: '外資多單',
        type: 'bar',
        stack: 'oi',
        large: true,
        barMaxWidth: 14,
        itemStyle: { color: colors.pos },
        data: rows.map((r) => r.long_oi),
      },
      {
        name: '外資空單',
        type: 'bar',
        stack: 'oi',
        large: true,
        barMaxWidth: 14,
        itemStyle: { color: colors.neg },
        data: rows.map((r) => -Math.abs(r.short_oi)),
      },
      {
        name: '淨未平倉',
        type: 'line',
        showSymbol: false,
        smooth: false,
        lineStyle: { color: colors.cyan, width: 1.8 },
        itemStyle: { color: colors.cyan },
        data: rows.map((r) => r.net_oi),
      },
    ];
  } else if (STATE.futMode === 'net') {
    yLeftName = '淨未平倉 (口)';
    series = [
      {
        name: '淨多單',
        type: 'bar',
        stack: 'net',
        large: true,
        barMaxWidth: 14,
        itemStyle: { color: colors.pos },
        data: rows.map((r) => (r.net_oi >= 0 ? r.net_oi : '-')),
      },
      {
        name: '淨空單',
        type: 'bar',
        stack: 'net',
        large: true,
        barMaxWidth: 14,
        itemStyle: { color: colors.neg },
        data: rows.map((r) => (r.net_oi < 0 ? r.net_oi : '-')),
      },
    ];
  } else {
    yLeftName = '單日淨增減 (口)';
    series = [
      {
        name: '偏多增減 (+)',
        type: 'bar',
        stack: 'chg',
        large: true,
        barMaxWidth: 14,
        itemStyle: { color: colors.pos },
        data: rows.map((r) => (r.net_change >= 0 ? r.net_change : '-')),
      },
      {
        name: '偏空增減 (-)',
        type: 'bar',
        stack: 'chg',
        large: true,
        barMaxWidth: 14,
        itemStyle: { color: colors.neg },
        data: rows.map((r) => (r.net_change < 0 ? r.net_change : '-')),
      },
    ];
  }

  if (STATE.showFutTaiex) {
    series.push({
      name: '加權指數',
      type: 'line',
      yAxisIndex: 1,
      showSymbol: false,
      smooth: false,
      lineStyle: { color: colors.gold, width: 1.8 },
      itemStyle: { color: colors.gold },
      connectNulls: true,
      data: taiexVals,
    });
  }

  FUT_CHART.setOption(
    {
      backgroundColor: 'transparent',
      animationDuration: 260,
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'cross', lineStyle: { color: 'rgba(245,196,81,0.5)' } },
        backgroundColor: 'rgba(13, 17, 26, 0.95)',
        borderColor: '#2a354b',
        textStyle: { color: '#e6ecf5', fontSize: 12, fontFamily: 'JetBrains Mono, monospace' },
        formatter: (params) => {
          if (!params || !params.length) return '';
          const idx = params[0].dataIndex;
          const r = rows[idx];
          if (!r) return '';
          const netColor = r.net_oi >= 0 ? colors.pos : colors.neg;
          const chgColor = r.net_change >= 0 ? colors.pos : colors.neg;
          let html = `<div style="font-weight:700;margin-bottom:5px;color:#f5c451">${r.date}</div>`;
          html += `<div>外資多單：<span style="color:${colors.pos};font-weight:700">${fmtInt(r.long_oi)} 口</span> <span style="color:#8b97ad">(${fmtSignedInt(r.long_change)})</span></div>`;
          html += `<div>外資空單：<span style="color:${colors.neg};font-weight:700">${fmtInt(r.short_oi)} 口</span> <span style="color:#8b97ad">(${fmtSignedInt(r.short_change)})</span></div>`;
          html += `<div>淨未平倉：<span style="color:${netColor};font-weight:700">${fmtSignedInt(r.net_oi)} 口</span></div>`;
          html += `<div>單日淨增減：<span style="color:${chgColor};font-weight:700">${fmtSignedInt(r.net_change)} 口</span></div>`;
          if (r.taiex !== null && r.taiex !== undefined) {
            html += `<div style="margin-top:4px;border-top:1px solid #222b3d;padding-top:4px">加權指數：<span style="color:${colors.gold};font-weight:700">${r.taiex.toLocaleString('en-US', { minimumFractionDigits: 2 })}</span></div>`;
          }
          return html;
        },
      },
      legend: {
        top: 2,
        left: 'center',
        textStyle: { color: '#b4c0d4', fontSize: 12 },
        itemWidth: 14,
        itemHeight: 8,
      },
      grid: { left: 68, right: STATE.showFutTaiex ? 72 : 24, top: 40, bottom: 72 },
      xAxis: {
        type: 'category',
        data: dates,
        axisLine: { lineStyle: { color: colors.grid } },
        axisLabel: { color: colors.text, fontSize: 11 },
      },
      yAxis: [
        {
          type: 'value',
          name: yLeftName,
          nameTextStyle: { color: colors.text, fontSize: 11 },
          axisLabel: {
            color: colors.text,
            fontSize: 11,
            formatter: (v) => {
              const abs = Math.abs(v);
              if (abs >= 10000) return `${(v / 10000).toFixed(abs % 10000 === 0 ? 0 : 1)}萬`;
              return `${v}`;
            },
          },
          splitLine: { lineStyle: { color: colors.grid } },
        },
        {
          type: 'value',
          name: '加權指數',
          show: STATE.showFutTaiex,
          scale: true,
          nameTextStyle: { color: colors.gold, fontSize: 11 },
          axisLabel: { color: colors.gold, fontSize: 11 },
          splitLine: { show: false },
        },
      ],
      dataZoom: [
        { type: 'inside', start: startPct, end: 100 },
        {
          type: 'slider',
          height: 22,
          bottom: 14,
          start: startPct,
          end: 100,
          borderColor: '#222b3d',
          backgroundColor: '#0d111a',
          fillerColor: 'rgba(245, 196, 81, 0.16)',
          handleStyle: { color: '#f5c451' },
          textStyle: { color: '#8b97ad', fontSize: 10 },
        },
      ],
      series,
    },
    { notMerge: true }
  );
  FUT_CHART.resize();
}

function renderFuturesTxTable(d) {
  const tbody = document.getElementById('fut-tx-table-body');
  if (!tbody) return;
  const rows = Array.isArray(d.foreign_tx_daily) ? d.foreign_tx_daily : [];
  const recent = rows.slice(-30).reverse();
  const hint = document.getElementById('fut-table-row-hint');
  if (hint) hint.textContent = `顯示最近 ${recent.length} 個交易日（共收錄 ${rows.length.toLocaleString('en-US')} 日）`;

  tbody.innerHTML = recent
    .map(
      (r) => `
      <tr>
        <td>${r.date}</td>
        <td class="pos">${fmtInt(r.long_oi)}</td>
        <td class="neg">${fmtInt(r.short_oi)}</td>
        <td class="${valClass(r.net_oi)}"><strong>${fmtSignedInt(r.net_oi)}</strong></td>
        <td class="${valClass(r.net_change)}">${fmtSignedInt(r.net_change)}</td>
        <td>${r.taiex !== null && r.taiex !== undefined ? r.taiex.toLocaleString('en-US', { minimumFractionDigits: 2 }) : '--'}</td>
      </tr>`
    )
    .join('');
}

const MACRO_CONFIG = {
  vix: {
    name: 'VIX 恐慌指數',
    unit: '',
    decimals: 2,
    color: '#f5c451',
    thresholds: [
      { value: 20, label: '波動升溫 20', level: 'warn' },
      { value: 30, label: '極端恐慌 30', level: 'danger' },
    ],
  },
  us10y: {
    name: '美債 10Y 殖利率',
    unit: '%',
    decimals: 2,
    color: '#38bdf8',
    thresholds: [{ value: 4.8, label: '高利率警戒 4.8%', level: 'danger' }],
  },
  core_pce: {
    name: '美國核心 PCE (YoY)',
    unit: '%',
    decimals: 2,
    color: '#fb923c',
    thresholds: [
      { value: 2.0, label: 'Fed 目標 2.0%', level: 'warn' },
      { value: 3.0, label: '通膨警戒 3.0%', level: 'danger' },
    ],
  },
  effr: {
    name: '聯邦基金利率 EFFR',
    unit: '%',
    decimals: 2,
    color: '#c084fc',
    thresholds: [{ value: 4.0, label: '高利率緊縮 4.0%', level: 'warn' }],
  },
  hy_spread: {
    name: '高收益債利差 HY',
    unit: '%',
    decimals: 2,
    color: '#f472b6',
    thresholds: [{ value: 4.0, label: '信用風險 4.0%', level: 'danger' }],
  },
  dxy: {
    name: '美元指數 DXY',
    unit: '',
    decimals: 2,
    color: '#60a5fa',
    thresholds: [{ value: 104.39, label: '強勢美元 104.39', level: 'danger' }],
  },
  usdtwd: {
    name: '美元 / 台幣',
    unit: '',
    decimals: 2,
    color: '#34d399',
    thresholds: [{ value: 33.0, label: '外資匯出警戒 33.0', level: 'danger' }],
  },
  sox: {
    name: '費城半導體 SOX',
    unit: '',
    decimals: 1,
    color: '#f5c451',
    thresholds: [],
  },
  tsm: {
    name: '台積電 ADR (TSM)',
    unit: '',
    prefix: '$',
    decimals: 2,
    color: '#38bdf8',
    thresholds: [],
  },
  gold: {
    name: '黃金期貨 GC',
    unit: '',
    prefix: '$',
    decimals: 1,
    color: '#fbbf24',
    thresholds: [],
  },
};

function formatMacroVal(key, val) {
  if (val === null || val === undefined || !Number.isFinite(val)) return '--';
  const cfg = MACRO_CONFIG[key] || { unit: '', prefix: '', decimals: 2 };
  const numStr = val.toLocaleString('en-US', {
    minimumFractionDigits: cfg.decimals,
    maximumFractionDigits: cfg.decimals,
  });
  return `${cfg.prefix || ''}${numStr}${cfg.unit || ''}`;
}

function renderMacro(d) {
  const m = d.macro;
  const vixLamp = m.vix.value >= 30 ? 'red' : m.vix.value >= 20 ? 'yellow' : 'green';
  const vixDesc = m.vix.value >= 30 ? '紅燈：極端恐慌' : m.vix.value >= 20 ? '黃燈：波動升溫' : '綠燈：恐慌降溫 (<20)';

  const items = [
    { key: 'vix', name: 'VIX 恐慌指數', val: m.vix.value, sub: vixDesc, lamp: vixLamp },
    { key: 'us10y', name: '美債 10Y 殖利率', val: `${m.us10y.value}%`, sub: m.us10y.value >= 4.8 ? '高利率壓抑科技估值' : '利率壓力緩解', lamp: m.us10y.value >= 4.8 ? 'red' : 'green' },
    { key: 'core_pce', name: '美國核心 PCE (YoY)', val: `${m.core_pce.value}%`, sub: `數據月份 ${m.core_pce.date.slice(0, 7)}`, lamp: m.core_pce.value >= 3.0 ? 'red' : 'yellow' },
    { key: 'effr', name: '聯邦基金利率 EFFR', val: `${m.effr.value}%`, sub: '高利率緊縮週期', lamp: m.effr.value >= 4.0 ? 'red' : 'yellow' },
    { key: 'hy_spread', name: '高收益債利差 HY', val: `${m.hy_spread.value}%`, sub: m.hy_spread.value >= 4.0 ? '信用風險警戒' : '信用利差溫和', lamp: m.hy_spread.value >= 4.0 ? 'red' : 'yellow' },
    { key: 'dxy', name: '美元指數 DXY', val: m.dxy.value, sub: `日變動 ${fmtSigned(m.dxy.change_pct, 2, '%')}`, lamp: m.dxy.value >= 104 ? 'red' : 'green' },
    { key: 'usdtwd', name: '美元 / 台幣', val: m.usdtwd.value, sub: m.usdtwd.value >= 33 ? '外資匯出警戒 (≥33)' : '台幣相對回穩', lamp: m.usdtwd.value >= 33 ? 'red' : 'yellow' },
    { key: 'sox', name: '費城半導體 SOX', val: m.sox.value.toLocaleString(), sub: `日變動 ${fmtSigned(m.sox.change_pct, 2, '%')}`, lamp: m.sox.change_pct >= 0 ? 'green' : 'yellow' },
    { key: 'tsm', name: '台積電 ADR (TSM)', val: `$${m.tsm.value}`, sub: `日變動 ${fmtSigned(m.tsm.change_pct, 2, '%')}`, lamp: m.tsm.change_pct >= 0 ? 'green' : 'yellow' },
    { key: 'gold', name: '黃金期貨 GC', val: `$${m.gold.value.toLocaleString()}`, sub: 'Cowen 領先止穩指標', lamp: m.gold.change_pct >= 0 ? 'green' : 'yellow' },
  ];

  const grid = document.getElementById('macro-grid');
  grid.innerHTML = items
    .map(
      (it) => `
      <div class="macro-card ${STATE.macroKey === it.key ? 'active' : ''}" data-macro-key="${it.key}" title="點擊檢視 ${it.name} 歷史走勢圖">
        <div class="macro-head">
          <span class="macro-name">${it.name}</span>
          <span class="lamp ${it.lamp}"></span>
        </div>
        <div class="macro-val mono">${it.val}</div>
        <div class="macro-sub">${it.sub}</div>
      </div>`
    )
    .join('');

  grid.querySelectorAll('[data-macro-key]').forEach((el) => {
    el.addEventListener('click', () => {
      STATE.macroKey = el.dataset.macroKey;
      renderMacro(RAW_DATA);
      renderMacroChart(RAW_DATA);
    });
  });
}

function getMacroRangeZoom(rows, rangeKey) {
  if (!rows.length || rangeKey === 'ALL') return { startValue: 0, endValue: Math.max(0, rows.length - 1) };
  const daysMap = { '1M': 31, '3M': 92, '6M': 183, '1Y': 366, '5Y': 1826, '10Y': 3652 };
  const lookbackDays = daysMap[rangeKey] || 183;
  const lastDate = new Date(rows[rows.length - 1].date + 'T00:00:00');
  const cutoff = new Date(lastDate.getTime() - lookbackDays * 86400000);
  let startIdx = rows.findIndex((r) => new Date(r.date + 'T00:00:00') >= cutoff);
  if (startIdx < 0) startIdx = 0;
  // Ensure monthly series like core_pce still show a readable window (>= 6 points)
  const minBars = Math.min(rows.length, 6);
  if (rows.length - startIdx < minBars) {
    startIdx = Math.max(0, rows.length - minBars);
  }
  return { startValue: startIdx, endValue: rows.length - 1 };
}

function renderMacroChart(d) {
  const chartEl = document.getElementById('macro-history-chart');
  if (!chartEl || typeof echarts === 'undefined') return;
  const key = MACRO_CONFIG[STATE.macroKey] ? STATE.macroKey : 'vix';
  const cfg = MACRO_CONFIG[key];
  const hist = Array.isArray(d.macro_history?.[key]) ? d.macro_history[key] : [];
  const latestVal = d.macro?.[key]?.value ?? (hist.length ? hist[hist.length - 1].value : null);

  const badgeEl = document.getElementById('macro-active-badge');
  const titleEl = document.getElementById('macro-chart-title');
  const valEl = document.getElementById('macro-chart-val');
  const threshEl = document.getElementById('macro-chart-thresh');
  if (badgeEl) badgeEl.textContent = `${cfg.name} (${hist.length} 筆)`;
  if (titleEl) titleEl.textContent = `${cfg.name}・歷史走勢`;
  if (valEl) valEl.textContent = formatMacroVal(key, latestVal);
  if (threshEl) {
    threshEl.innerHTML = cfg.thresholds.length
      ? cfg.thresholds
          .map((t) => `<span class="thresh-chip ${t.level}">${t.level === 'danger' ? '🔴' : '🟡'} ${t.label}</span>`)
          .join('')
      : '<span class="card-hint">無固定警戒線・滾輪或下方滑桿可自由縮放</span>';
  }

  if (!MACRO_CHART) {
    MACRO_CHART = echarts.init(chartEl);
    window.addEventListener('resize', () => MACRO_CHART && MACRO_CHART.resize());
  }

  const dates = hist.map((r) => r.date);
  const vals = hist.map((r) => r.value);
  const zoom = getMacroRangeZoom(hist, STATE.macroRange);

  const markLineData = cfg.thresholds.map((t) => ({
    yAxis: t.value,
    name: t.label,
    lineStyle: {
      color: t.level === 'danger' ? '#ef4444' : '#f5c451',
      type: 'dashed',
      width: 1.5,
    },
    label: {
      formatter: t.label,
      position: 'insideEndTop',
      color: t.level === 'danger' ? '#fca5a5' : '#fde68a',
      backgroundColor: 'rgba(11, 14, 20, 0.85)',
      padding: [2, 6],
      borderRadius: 4,
      fontSize: 11,
      fontFamily: 'JetBrains Mono, monospace',
    },
  }));

  const threshVals = cfg.thresholds.map((t) => t.value);
  const yMinFn = (ext) => {
    const lo = threshVals.length ? Math.min(ext.min, ...threshVals) : ext.min;
    const hi = threshVals.length ? Math.max(ext.max, ...threshVals) : ext.max;
    const pad = Math.max((hi - lo) * 0.08, 0.05);
    return Number((lo - pad).toFixed(2));
  };
  const yMaxFn = (ext) => {
    const lo = threshVals.length ? Math.min(ext.min, ...threshVals) : ext.min;
    const hi = threshVals.length ? Math.max(ext.max, ...threshVals) : ext.max;
    const pad = Math.max((hi - lo) * 0.1, 0.05);
    return Number((hi + pad).toFixed(2));
  };

  MACRO_CHART.setOption(
    {
      backgroundColor: 'transparent',
      animationDuration: 260,
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'cross', lineStyle: { color: 'rgba(245, 196, 81, 0.5)' } },
        backgroundColor: 'rgba(13, 17, 26, 0.96)',
        borderColor: '#2a354b',
        textStyle: { color: '#e8edf5', fontSize: 12, fontFamily: 'JetBrains Mono, monospace' },
        formatter: (params) => {
          if (!params?.length) return '';
          const p = params[0];
          const dt = p.axisValue;
          const v = p.data;
          let html = `<div style="font-weight:700;color:#f5c451;margin-bottom:4px">${dt}</div>`;
          html += `<div>${cfg.name}：<strong style="color:#fff">${formatMacroVal(key, v)}</strong></div>`;
          for (const t of cfg.thresholds) {
            const over = v >= t.value;
            html += `<div style="font-size:11px;color:${over ? '#f87171' : '#8b97ad'};margin-top:2px">${t.label}：${over ? '已高於警戒線' : '低於門檻'}</div>`;
          }
          return html;
        },
      },
      grid: { left: 62, right: 28, top: 26, bottom: 70 },
      xAxis: {
        type: 'category',
        data: dates,
        boundaryGap: false,
        axisLine: { lineStyle: { color: '#222b3d' } },
        axisLabel: { color: '#8b97ad', fontSize: 11 },
      },
      yAxis: {
        type: 'value',
        scale: true,
        min: yMinFn,
        max: yMaxFn,
        axisLabel: {
          color: '#8b97ad',
          fontSize: 11,
          formatter: (v) => `${cfg.prefix || ''}${v}${cfg.unit || ''}`,
        },
        splitLine: { lineStyle: { color: 'rgba(139, 151, 173, 0.12)' } },
      },
      dataZoom: [
        { type: 'inside', minValueSpan: 5, zoomOnMouseWheel: true, moveOnMouseMove: true, ...zoom },
        {
          type: 'slider',
          height: 22,
          bottom: 14,
          minValueSpan: 5,
          borderColor: '#222b3d',
          backgroundColor: '#0d111a',
          fillerColor: 'rgba(245, 196, 81, 0.15)',
          handleStyle: { color: '#f5c451' },
          textStyle: { color: '#8b97ad', fontSize: 10 },
          ...zoom,
        },
      ],
      series: [
        {
          name: cfg.name,
          type: 'line',
          showSymbol: hist.length <= 40,
          symbolSize: 5,
          smooth: false,
          lineStyle: { color: cfg.color, width: 2.2 },
          itemStyle: { color: cfg.color },
          areaStyle: {
            color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
              { offset: 0, color: `${cfg.color}38` },
              { offset: 1, color: `${cfg.color}02` },
            ]),
          },
          markLine: markLineData.length
            ? {
                symbol: ['none', 'none'],
                silent: true,
                data: markLineData,
              }
            : undefined,
          data: vals,
        },
      ],
    },
    { notMerge: true }
  );
  MACRO_CHART.resize();
}

/* ==================== SECTION 5: US FEDWATCH (CME FEDWATCH) ==================== */
function getTopProbBucket(probs, buckets) {
  let bestB = buckets[0] || '';
  let bestP = -1;
  for (const b of buckets) {
    const p = Number(probs?.[b] ?? 0);
    if (p > bestP) {
      bestP = p;
      bestB = b;
    }
  }
  return { bucket: bestB, prob: bestP };
}

function formatBucketPct(bucket) {
  if (!bucket || !bucket.includes('-')) return bucket || '--';
  return bucket
    .split('-')
    .map((x) => `${(Number(x) / 100).toFixed(2)}%`)
    .join(' - ');
}

function switchFedTab(tab) {
  STATE.fedTab = tab;
  document.querySelectorAll('#fed-sidebar .fed-nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.fedtab === tab);
  });
  document.querySelectorAll('#sec-fed .fed-view').forEach((v) => {
    v.classList.toggle('active', v.dataset.fedview === tab);
  });
  const meetingBar = document.getElementById('fed-meeting-bar');
  if (meetingBar) {
    meetingBar.style.display = tab === 'current' || tab === 'compare' ? '' : 'none';
  }
  if (RAW_DATA && STATE.page === 'fed') {
    requestAnimationFrame(() => renderFedActiveView(RAW_DATA));
  }
}

function renderFedPage(d) {
  const fed = d?.rates?.fed;
  if (!fed) return;
  const meetings = Array.isArray(fed.meetings) ? fed.meetings : [];
  if (STATE.fomcMeetingIdx >= meetings.length) STATE.fomcMeetingIdx = 0;

  // Source badge
  const srcBadge = document.getElementById('fed-source-badge');
  if (srcBadge) {
    srcBadge.textContent =
      fed.source === 'yahoo_zq_futures_live'
        ? '⚡ Yahoo ZQ 聯邦基金期貨即時推算'
        : '📊 CME FedWatch 基準數據';
  }

  // 13-contract FED FUND FUTURES ticker strip
  const zqStrip = document.getElementById('fed-zq-strip');
  if (zqStrip) {
    const quotes = Array.isArray(fed.zq_quotes) ? fed.zq_quotes : [];
    zqStrip.innerHTML = quotes
      .map(
        (q) => `
        <div class="zq-item" title="${q.symbol} ｜ 期貨價 ${q.price} ｜ 隱含利率 ${q.implied_rate}%">
          <span class="zq-code mono">${q.code}</span>
          <span class="zq-price mono">${Number(q.price).toFixed(3)}</span>
          <span class="zq-implied mono">${Number(q.implied_rate).toFixed(3)}%</span>
        </div>`
      )
      .join('');
  }

  // Compact Fed KPI Bar
  const rangeEl = document.getElementById('kpi-fed-range');
  const effrEl = document.getElementById('kpi-fed-effr');
  if (rangeEl) rangeEl.textContent = fed.current_range_label || '--';
  if (effrEl) effrEl.textContent = `EFFR ${fed.effr ?? '--'}%`;

  const nextDateStr = fed.next_meeting_date || meetings[0]?.date || '';
  const todayBase = new Date(new Date().toISOString().slice(0, 10) + 'T00:00:00');
  const nextDateObj = nextDateStr ? new Date(nextDateStr + 'T00:00:00') : null;
  const daysLeft = nextDateObj ? Math.max(0, Math.round((nextDateObj - todayBase) / 86400000)) : null;
  const cdEl = document.getElementById('kpi-fomc-countdown');
  const ndEl = document.getElementById('kpi-fomc-next-date');
  if (cdEl) cdEl.textContent = daysLeft !== null ? `${daysLeft} 天` : '-- 天';
  if (ndEl) ndEl.textContent = `下次會議：${nextDateStr || '--'}`;

  const dotMedEl = document.getElementById('kpi-fed-dot-median');
  const dotSubEl = document.getElementById('kpi-fed-dot-sub');
  if (dotMedEl) dotMedEl.textContent = `${fed.dot_plot_2027_median ?? '--'}%`;
  if (dotSubEl && fed.dot_plot?.as_of) {
    dotSubEl.textContent = `${fed.dot_plot.as_of} SEP ｜ ${fed.dot_plot.participants || 19} 位官員`;
  }

  const yeMeeting = meetings.length ? meetings[meetings.length - 1] : null;
  const yeImplied = yeMeeting ? yeMeeting.implied_rate : fed.effr;
  const yeDiffBps = yeImplied != null && fed.effr != null ? Math.round((yeImplied - fed.effr) * 100) : null;
  const yeEl = document.getElementById('kpi-fed-ye-implied');
  const yeDiffEl = document.getElementById('kpi-fed-ye-diff');
  if (yeEl) yeEl.textContent = yeImplied != null ? `${yeImplied.toFixed(3)}%` : '--%';
  if (yeDiffEl) {
    yeDiffEl.textContent = yeDiffBps !== null ? `較目前 ${yeDiffBps >= 0 ? '+' : ''}${yeDiffBps} bps` : '--';
  }

  // Meeting Selector Pills
  const pillsEl = document.getElementById('fomc-meeting-pills');
  if (pillsEl) {
    pillsEl.innerHTML = meetings
      .map(
        (m, idx) => `
        <button class="meeting-pill ${idx === STATE.fomcMeetingIdx ? 'active' : ''}" data-fomc-idx="${idx}">
          <span class="mp-date">${m.label}</span>
          <span class="mp-rate">隱含 ${Number(m.implied_rate).toFixed(2)}%</span>
        </button>`
      )
      .join('');
    pillsEl.querySelectorAll('[data-fomc-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        STATE.fomcMeetingIdx = Number(btn.dataset.fomcIdx);
        renderFedPage(RAW_DATA);
      });
    });
  }

  // Keep meeting bar visibility in sync
  const meetingBar = document.getElementById('fed-meeting-bar');
  if (meetingBar) {
    meetingBar.style.display = STATE.fedTab === 'current' || STATE.fedTab === 'compare' ? '' : 'none';
  }

  // Pre-render static tables so switching is instant
  renderFedMatrix(d, 'probabilities');
  renderFedMatrix(d, 'aggregated');
  renderFedDotTable(d);

  if (STATE.page === 'fed') {
    requestAnimationFrame(() => renderFedActiveView(d));
  }
}

function renderFedActiveView(d) {
  if (!d?.rates?.fed) return;
  const tab = STATE.fedTab;
  if (tab === 'current') renderFedCurrentView(d);
  else if (tab === 'compare') renderFedCompareView(d);
  else if (tab === 'probabilities') renderFedMatrix(d, 'probabilities');
  else if (tab === 'aggregated') renderFedMatrix(d, 'aggregated');
  else if (tab === 'historical') renderFedHistoricalView(d);
  else if (tab === 'prior_hikes') renderFedPriorHikesView(d);
  else if (tab === 'dot_chart') renderFedDotChart(d);
  else if (tab === 'dot_table') renderFedDotTable(d);
}

function updateFedMeetingSummary(fed, m, buckets) {
  const top = getTopProbBucket(m.probs, buckets);
  const diffBps = Math.round((m.implied_rate - (fed.effr || 4.14)) * 100);
  const sumEl = document.getElementById('fedwatch-summary-pills');
  if (sumEl) {
    sumEl.innerHTML = `
      <span class="fw-pill gold">主流區間 ${top.bucket} bps (${top.prob.toFixed(1)}%)</span>
      <span class="fw-pill">隱含利率 ${m.implied_rate.toFixed(3)}% (${diffBps >= 0 ? '+' : ''}${diffBps} bps)</span>
      <span class="fw-pill">1D ${fmtSigned(m.change_1d ?? 0, 1, 'bp')} ｜ 1W ${fmtSigned(m.change_1w ?? 0, 1, 'bp')}</span>
    `;
  }
  return top;
}

function renderFedCurrentView(d) {
  const el = document.getElementById('fed-current-chart');
  if (!el || typeof echarts === 'undefined' || !d?.rates?.fed) return;
  const fed = d.rates.fed;
  const meetings = fed.meetings || [];
  const m = meetings[STATE.fomcMeetingIdx] || meetings[0];
  if (!m) return;

  const buckets = fed.buckets || Object.keys(m.probs || {});
  const curBucket = Array.isArray(fed.current_range_bps)
    ? `${fed.current_range_bps[0]}-${fed.current_range_bps[1]}`
    : '400-425';
  const top = updateFedMeetingSummary(fed, m, buckets);

  const metaEl = document.getElementById('fedwatch-meeting-meta');
  if (metaEl) {
    metaEl.textContent = `會議日期 ${m.date}（${m.label}）｜目前目標區間 ${curBucket} bps`;
  }

  if (!FED_CURRENT_CHART) {
    FED_CURRENT_CHART = echarts.init(el);
    window.addEventListener('resize', () => FED_CURRENT_CHART && FED_CURRENT_CHART.resize());
  }

  const barData = buckets.map((b) => {
    const val = Number(m.probs?.[b] ?? 0);
    const isTop = b === top.bucket && val > 0;
    const isCur = b === curBucket;
    return {
      value: val,
      itemStyle: {
        color: isTop
          ? new echarts.graphic.LinearGradient(0, 0, 0, 1, [
              { offset: 0, color: '#fde07b' },
              { offset: 1, color: '#d49a24' },
            ])
          : isCur
            ? new echarts.graphic.LinearGradient(0, 0, 0, 1, [
                { offset: 0, color: '#38bdf8' },
                { offset: 1, color: '#0284c7' },
              ])
            : 'rgba(245, 196, 81, 0.35)',
        borderRadius: [6, 6, 0, 0],
        borderColor: isTop ? '#f5c451' : isCur ? '#38bdf8' : 'rgba(245, 196, 81, 0.45)',
        borderWidth: isTop || isCur ? 1.5 : 1,
      },
    };
  });

  FED_CURRENT_CHART.setOption(
    {
      backgroundColor: 'transparent',
      animationDuration: 280,
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        backgroundColor: 'rgba(13, 17, 26, 0.96)',
        borderColor: '#2a354b',
        textStyle: { color: '#e8edf5', fontSize: 12, fontFamily: 'JetBrains Mono, monospace' },
        formatter: (ps) => {
          if (!ps?.length) return '';
          const b = buckets[ps[0].dataIndex];
          const val = Number(m.probs?.[b] ?? 0);
          const p1d = Number(m.probs_1d_ago?.[b] ?? 0);
          const p1w = Number(m.probs_1w_ago?.[b] ?? 0);
          return `<div style="font-weight:700;color:#f5c451;margin-bottom:4px">${m.label}</div>
            <div>目標利率：<b>${formatBucketPct(b)}</b> (${b} bps)</div>
            <div>目前機率：<b style="color:#f5c451">${val.toFixed(1)}%</b></div>
            <div>1 日前：<b>${p1d.toFixed(1)}%</b> ｜ 1 週前：<b>${p1w.toFixed(1)}%</b></div>
            ${b === curBucket ? '<div style="color:#38bdf8;margin-top:2px">★ 目前聯準會目標區間</div>' : ''}`;
        },
      },
      grid: { left: 54, right: 24, top: 34, bottom: 52 },
      xAxis: {
        type: 'category',
        data: buckets.map((b) => (b === curBucket ? `${b}\n(現況)` : b)),
        axisLine: { lineStyle: { color: '#222b3d' } },
        axisLabel: { color: '#c6d0e0', fontSize: 11.5, fontFamily: 'JetBrains Mono, monospace', interval: 0 },
      },
      yAxis: {
        type: 'value',
        name: '機率 (%)',
        max: 100,
        nameTextStyle: { color: '#8b97ad', fontSize: 11 },
        axisLabel: { color: '#8b97ad', formatter: '{value}%' },
        splitLine: { lineStyle: { color: 'rgba(139, 151, 173, 0.12)' } },
      },
      series: [
        {
          name: '目標利率機率',
          type: 'bar',
          barMaxWidth: 56,
          label: {
            show: true,
            position: 'top',
            color: '#e8edf5',
            fontFamily: 'JetBrains Mono, monospace',
            fontWeight: 700,
            fontSize: 12,
            formatter: ({ value }) => (value > 0 ? `${Number(value).toFixed(1)}%` : '0.0%'),
          },
          data: barData,
        },
      ],
    },
    { notMerge: true }
  );
  FED_CURRENT_CHART.resize();

  // Breakdown table
  const tb = document.getElementById('fed-current-table-body');
  if (tb) {
    tb.innerHTML = buckets
      .map((b) => {
        const cur = Number(m.probs?.[b] ?? 0);
        const d1 = Number(m.probs_1d_ago?.[b] ?? 0);
        const w1 = Number(m.probs_1w_ago?.[b] ?? 0);
        const chg1d = cur - d1;
        const chg1w = cur - w1;
        const isTop = b === top.bucket && cur > 0;
        return `
          <tr class="${isTop ? 'active-row' : ''}">
            <td><strong>${b}${b === curBucket ? ' ★' : ''}</strong></td>
            <td style="color:var(--text-dim)">${formatBucketPct(b)}</td>
            <td style="color:${isTop ? 'var(--gold)' : '#fff'};font-weight:700">${cur.toFixed(1)}%</td>
            <td>${d1.toFixed(1)}%</td>
            <td>${w1.toFixed(1)}%</td>
            <td class="${chg1d > 0 ? 'pos' : chg1d < 0 ? 'neg' : ''}">${fmtSigned(chg1d, 1, '%')}</td>
            <td class="${chg1w > 0 ? 'pos' : chg1w < 0 ? 'neg' : ''}">${fmtSigned(chg1w, 1, '%')}</td>
          </tr>`;
      })
      .join('');
  }
}

function renderFedCompareView(d) {
  const el = document.getElementById('fed-compare-chart');
  if (!el || typeof echarts === 'undefined' || !d?.rates?.fed) return;
  const fed = d.rates.fed;
  const meetings = fed.meetings || [];
  const m = meetings[STATE.fomcMeetingIdx] || meetings[0];
  if (!m) return;

  const buckets = fed.buckets || Object.keys(m.probs || {});
  const curBucket = Array.isArray(fed.current_range_bps)
    ? `${fed.current_range_bps[0]}-${fed.current_range_bps[1]}`
    : '400-425';
  updateFedMeetingSummary(fed, m, buckets);

  const metaEl = document.getElementById('fed-compare-meta');
  if (metaEl) {
    metaEl.textContent = `${m.label}（${m.date}）｜比較最新即時機率 vs 1 日前 vs 1 週前`;
  }

  if (!FED_COMPARE_CHART) {
    FED_COMPARE_CHART = echarts.init(el);
    window.addEventListener('resize', () => FED_COMPARE_CHART && FED_COMPARE_CHART.resize());
  }

  FED_COMPARE_CHART.setOption(
    {
      backgroundColor: 'transparent',
      animationDuration: 280,
      legend: {
        top: 0,
        textStyle: { color: '#c6d0e0', fontSize: 12 },
        data: ['目前 (Current)', '1 日前 (1D Ago)', '1 週前 (1W Ago)'],
      },
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        backgroundColor: 'rgba(13, 17, 26, 0.96)',
        borderColor: '#2a354b',
        textStyle: { color: '#e8edf5', fontSize: 12, fontFamily: 'JetBrains Mono, monospace' },
      },
      grid: { left: 54, right: 24, top: 40, bottom: 50 },
      xAxis: {
        type: 'category',
        data: buckets.map((b) => (b === curBucket ? `${b}\n(現況)` : b)),
        axisLine: { lineStyle: { color: '#222b3d' } },
        axisLabel: { color: '#c6d0e0', fontSize: 11.5, fontFamily: 'JetBrains Mono, monospace', interval: 0 },
      },
      yAxis: {
        type: 'value',
        name: '機率 (%)',
        max: 100,
        nameTextStyle: { color: '#8b97ad', fontSize: 11 },
        axisLabel: { color: '#8b97ad', formatter: '{value}%' },
        splitLine: { lineStyle: { color: 'rgba(139, 151, 173, 0.12)' } },
      },
      series: [
        {
          name: '目前 (Current)',
          type: 'bar',
          barMaxWidth: 24,
          itemStyle: { color: '#f5c451', borderRadius: [4, 4, 0, 0] },
          data: buckets.map((b) => Number(m.probs?.[b] ?? 0)),
        },
        {
          name: '1 日前 (1D Ago)',
          type: 'bar',
          barMaxWidth: 24,
          itemStyle: { color: '#38bdf8', borderRadius: [4, 4, 0, 0] },
          data: buckets.map((b) => Number(m.probs_1d_ago?.[b] ?? 0)),
        },
        {
          name: '1 週前 (1W Ago)',
          type: 'bar',
          barMaxWidth: 24,
          itemStyle: { color: '#94a3b8', borderRadius: [4, 4, 0, 0] },
          data: buckets.map((b) => Number(m.probs_1w_ago?.[b] ?? 0)),
        },
      ],
    },
    { notMerge: true }
  );
  FED_COMPARE_CHART.resize();

  const tb = document.getElementById('fed-compare-table-body');
  if (tb) {
    tb.innerHTML = buckets
      .map((b) => {
        const cur = Number(m.probs?.[b] ?? 0);
        const d1 = Number(m.probs_1d_ago?.[b] ?? 0);
        const w1 = Number(m.probs_1w_ago?.[b] ?? 0);
        const chg1d = cur - d1;
        const chg1w = cur - w1;
        return `
          <tr>
            <td><strong>${b}${b === curBucket ? ' ★' : ''}</strong></td>
            <td style="color:var(--gold);font-weight:700">${cur.toFixed(1)}%</td>
            <td>${d1.toFixed(1)}%</td>
            <td class="${chg1d > 0 ? 'pos' : chg1d < 0 ? 'neg' : ''}">${fmtSigned(chg1d, 1, '%')}</td>
            <td>${w1.toFixed(1)}%</td>
            <td class="${chg1w > 0 ? 'pos' : chg1w < 0 ? 'neg' : ''}">${fmtSigned(chg1w, 1, '%')}</td>
          </tr>`;
      })
      .join('');
  }
}

function renderFedMatrix(d, mode) {
  const isAgg = mode === 'aggregated';
  const headEl = document.getElementById(isAgg ? 'fed-agg-matrix-head' : 'fed-prob-matrix-head');
  const bodyEl = document.getElementById(isAgg ? 'fed-agg-matrix-body' : 'fed-prob-matrix-body');
  if (!headEl || !bodyEl || !d?.rates?.fed) return;

  const fed = d.rates.fed;
  const buckets = fed.buckets || [];
  const meetings = isAgg ? (fed.aggregated_meetings || fed.meetings || []) : (fed.meetings || []);
  const curBucket = Array.isArray(fed.current_range_bps)
    ? `${fed.current_range_bps[0]}-${fed.current_range_bps[1]}`
    : '400-425';

  headEl.innerHTML = `
    <tr>
      <th>FOMC 會議日期</th>
      <th>隱含利率</th>
      ${buckets
        .map((b) => `<th class="${b === curBucket ? 'current-bucket-th' : ''}">${b}${b === curBucket ? ' ★' : ''}</th>`)
        .join('')}
      <th>主流定價</th>
    </tr>`;

  bodyEl.innerHTML = meetings
    .map((m, idx) => {
      const top = getTopProbBucket(m.probs, buckets);
      const cells = buckets
        .map((b) => {
          const val = Number(m.probs?.[b] ?? 0);
          const isTop = b === top.bucket && val > 0;
          const alpha = val > 0 ? Math.min(0.65, 0.08 + (val / 100) * 0.62) : 0;
          const bg = val > 0 ? `rgba(245, 196, 81, ${alpha.toFixed(2)})` : 'transparent';
          return `<td class="prob-cell ${val <= 0 ? 'zero' : ''} ${isTop ? 'top-prob' : ''}" style="background:${bg}">${val.toFixed(1)}%</td>`;
        })
        .join('');
      return `
        <tr class="${idx === STATE.fomcMeetingIdx ? 'active-row' : ''}" data-matrix-idx="${idx}">
          <td><strong>${m.label}</strong></td>
          <td style="color:var(--gold)">${Number(m.implied_rate).toFixed(3)}%</td>
          ${cells}
          <td style="color:var(--cyan)">${top.bucket} (${top.prob.toFixed(1)}%)</td>
        </tr>`;
    })
    .join('');

  bodyEl.querySelectorAll('[data-matrix-idx]').forEach((tr) => {
    tr.addEventListener('click', () => {
      STATE.fomcMeetingIdx = Number(tr.dataset.matrixIdx);
      renderFedPage(RAW_DATA);
      switchFedTab('current');
    });
  });
}

function renderFedHistoricalView(d) {
  const el = document.getElementById('fed-historical-chart');
  if (!el || typeof echarts === 'undefined' || !d?.rates?.fed) return;
  const hist = Array.isArray(d.rates.fed.historical_implied) ? d.rates.fed.historical_implied : [];
  if (!hist.length) return;

  const latest = hist[hist.length - 1];
  const pill = document.getElementById('fed-hist-latest-pill');
  if (pill && latest) {
    pill.textContent = `${latest.date} ｜ 升息機率 ${latest.hike_prob_pct}% ｜ 隱含 ${latest.implied_rate}%`;
  }

  if (!FED_HIST_CHART) {
    FED_HIST_CHART = echarts.init(el);
    window.addEventListener('resize', () => FED_HIST_CHART && FED_HIST_CHART.resize());
  }

  FED_HIST_CHART.setOption(
    {
      backgroundColor: 'transparent',
      animationDuration: 300,
      tooltip: {
        trigger: 'axis',
        backgroundColor: 'rgba(13, 17, 26, 0.96)',
        borderColor: '#2a354b',
        textStyle: { color: '#e8edf5', fontSize: 12, fontFamily: 'JetBrains Mono, monospace' },
        formatter: (ps) => {
          if (!ps?.length) return '';
          const r = hist[ps[0].dataIndex];
          if (!r) return '';
          return `<div style="font-weight:700;color:#f5c451;margin-bottom:4px">${r.date}</div>
            <div>ZQG7 期貨價：<b>${Number(r.price).toFixed(3)}</b></div>
            <div>隱含利率：<b style="color:#38bdf8">${Number(r.implied_rate).toFixed(3)}%</b></div>
            <div>1月會議升息1碼機率：<b style="color:#f5c451">${Number(r.hike_prob_pct).toFixed(1)}%</b></div>`;
        },
      },
      legend: {
        top: 0,
        textStyle: { color: '#c6d0e0', fontSize: 12 },
        data: ['1月會議升息1碼機率 (%)', 'ZQG7 隱含利率 (%)'],
      },
      grid: { left: 54, right: 60, top: 40, bottom: 44 },
      xAxis: {
        type: 'category',
        data: hist.map((r) => r.date),
        boundaryGap: false,
        axisLine: { lineStyle: { color: '#222b3d' } },
        axisLabel: { color: '#8b97ad', fontSize: 11 },
      },
      yAxis: [
        {
          type: 'value',
          name: '升息機率 (%)',
          min: 0,
          max: 100,
          nameTextStyle: { color: '#f5c451', fontSize: 11 },
          axisLabel: { color: '#f5c451', formatter: '{value}%' },
          splitLine: { lineStyle: { color: 'rgba(139, 151, 173, 0.12)' } },
        },
        {
          type: 'value',
          name: '隱含利率 (%)',
          scale: true,
          nameTextStyle: { color: '#38bdf8', fontSize: 11 },
          axisLabel: { color: '#38bdf8', formatter: (v) => `${Number(v).toFixed(2)}%` },
          splitLine: { show: false },
        },
      ],
      series: [
        {
          name: '1月會議升息1碼機率 (%)',
          type: 'line',
          yAxisIndex: 0,
          smooth: false,
          symbol: 'circle',
          symbolSize: 5,
          lineStyle: { color: '#f5c451', width: 2.3 },
          itemStyle: { color: '#f5c451' },
          areaStyle: {
            color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
              { offset: 0, color: 'rgba(245, 196, 81, 0.28)' },
              { offset: 1, color: 'rgba(245, 196, 81, 0.02)' },
            ]),
          },
          data: hist.map((r) => r.hike_prob_pct),
        },
        {
          name: 'ZQG7 隱含利率 (%)',
          type: 'line',
          yAxisIndex: 1,
          smooth: false,
          symbol: 'none',
          lineStyle: { color: '#38bdf8', width: 1.8, type: 'dashed' },
          itemStyle: { color: '#38bdf8' },
          data: hist.map((r) => r.implied_rate),
        },
      ],
    },
    { notMerge: true }
  );
  FED_HIST_CHART.resize();
}

function downloadFedCsv(kind) {
  const fed = RAW_DATA?.rates?.fed;
  if (!fed) return;
  const dateTag = RAW_DATA.data_date || new Date().toISOString().slice(0, 10);
  const buckets = fed.buckets || [];
  let filename = `fedwatch_${kind}_${dateTag}.csv`;
  let rows = [];

  if (kind === 'zq') {
    rows.push(['合約代碼', 'Yahoo代號', '期貨報價', '隱含利率(%)']);
    for (const q of fed.zq_quotes || []) {
      rows.push([q.code, q.symbol, q.price, q.implied_rate]);
    }
  } else if (kind === 'conditional' || kind === 'aggregated') {
    const src = kind === 'aggregated' ? (fed.aggregated_meetings || []) : (fed.meetings || []);
    rows.push(['FOMC會議日期', '標籤', '隱含利率(%)', '1D變動(bp)', '1W變動(bp)', ...buckets.map((b) => `${b} bps (%)`)]);
    for (const m of src) {
      rows.push([
        m.date,
        m.label,
        m.implied_rate,
        m.change_1d ?? 0,
        m.change_1w ?? 0,
        ...buckets.map((b) => Number(m.probs?.[b] ?? 0).toFixed(1)),
      ]);
    }
  } else if (kind === 'historical') {
    rows.push(['日期', 'ZQG7期貨價', '隱含利率(%)', '1月會議升息1碼機率(%)']);
    for (const r of fed.historical_implied || []) {
      rows.push([r.date, r.price, r.implied_rate, r.hike_prob_pct]);
    }
  }

  const csv = '\uFEFF' + rows.map((r) => r.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\r\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function renderFedPriorHikesView(d) {
  const el = document.getElementById('fed-prior-chart');
  const tb = document.getElementById('fed-prior-table-body');
  const list = Array.isArray(d?.rates?.fed?.prior_hikes) ? d.rates.fed.prior_hikes : [];
  if (!list.length) return;

  if (el && typeof echarts !== 'undefined') {
    if (!FED_PRIOR_CHART) {
      FED_PRIOR_CHART = echarts.init(el);
      window.addEventListener('resize', () => FED_PRIOR_CHART && FED_PRIOR_CHART.resize());
    }
    FED_PRIOR_CHART.setOption(
      {
        backgroundColor: 'transparent',
        animationDuration: 300,
        tooltip: {
          trigger: 'axis',
          backgroundColor: 'rgba(13, 17, 26, 0.96)',
          borderColor: '#2a354b',
          textStyle: { color: '#e8edf5', fontSize: 12, fontFamily: 'JetBrains Mono, monospace' },
          formatter: (ps) => {
            if (!ps?.length) return '';
            const r = list[ps[0].dataIndex];
            if (!r) return '';
            const act = r.change_bps > 0 ? `升息 +${r.change_bps} bps` : r.change_bps < 0 ? `降息 ${r.change_bps} bps` : '維持不變';
            return `<div style="font-weight:700;color:#f5c451;margin-bottom:4px">${r.date}</div>
              <div>決議：<b>${act}</b></div>
              <div>目標區間：<b>${r.range}</b></div>
              <div>中位利率：<b style="color:#f5c451">${r.mid}%</b></div>`;
          },
        },
        grid: { left: 54, right: 24, top: 30, bottom: 44 },
        xAxis: {
          type: 'category',
          data: list.map((r) => r.date),
          axisLine: { lineStyle: { color: '#222b3d' } },
          axisLabel: { color: '#8b97ad', fontSize: 11 },
        },
        yAxis: {
          type: 'value',
          name: '中位利率 (%)',
          min: 0,
          max: 6,
          nameTextStyle: { color: '#8b97ad', fontSize: 11 },
          axisLabel: { color: '#8b97ad', formatter: (v) => `${v.toFixed(1)}%` },
          splitLine: { lineStyle: { color: 'rgba(139, 151, 173, 0.12)' } },
        },
        series: [
          {
            name: 'Fed 目標利率中位 (%)',
            type: 'line',
            step: 'end',
            symbol: 'circle',
            symbolSize: 6,
            lineStyle: { color: '#f5c451', width: 2.5 },
            itemStyle: { color: '#f5c451' },
            areaStyle: {
              color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
                { offset: 0, color: 'rgba(245, 196, 81, 0.25)' },
                { offset: 1, color: 'rgba(245, 196, 81, 0.02)' },
              ]),
            },
            data: list.map((r) => r.mid),
          },
        ],
      },
      { notMerge: true }
    );
    FED_PRIOR_CHART.resize();
  }

  if (tb) {
    tb.innerHTML = [...list]
      .reverse()
      .map((r) => {
        const cls = r.change_bps > 0 ? 'hike' : r.change_bps < 0 ? 'cut' : 'hold';
        const actText = r.change_bps > 0 ? '升息' : r.change_bps < 0 ? '降息' : '按兵不動';
        const bpsText = r.change_bps > 0 ? `+${r.change_bps}` : `${r.change_bps}`;
        return `
          <tr>
            <td><strong>${r.date}</strong></td>
            <td><span class="prior-chg-badge ${cls}">${actText}</span></td>
            <td style="color:${r.change_bps > 0 ? '#f87171' : r.change_bps < 0 ? '#4ade80' : 'var(--text-dim)'}">${bpsText} bps</td>
            <td>${r.range}</td>
            <td style="color:var(--gold);font-weight:700">${Number(r.mid).toFixed(3)}%</td>
          </tr>`;
      })
      .join('');
  }
}

function renderFedDotChart(d) {
  const el = document.getElementById('fed-dot-chart');
  const dp = d?.rates?.fed?.dot_plot;
  if (!el || typeof echarts === 'undefined' || !dp) return;

  const asOfEl = document.getElementById('fed-dot-asof-pill');
  if (asOfEl) {
    asOfEl.textContent = `SEP 基準日 ${dp.as_of || '--'} ｜ 共 ${dp.participants || 19} 位官員`;
  }

  if (!FED_DOT_CHART) {
    FED_DOT_CHART = echarts.init(el);
    window.addEventListener('resize', () => FED_DOT_CHART && FED_DOT_CHART.resize());
  }

  const years = dp.years || ['2026', '2027', '2028', 'Longer Run'];
  const yearLabels = years.map((y) => (y === 'Longer Run' ? '長期 (Longer Run)' : `${y} 年底`));

  // Spread dots horizontally around each year's integer index
  const scatterData = [];
  let minRate = 99;
  let maxRate = 0;
  years.forEach((y, xIdx) => {
    const entries = dp.dots?.[y] || [];
    for (const item of entries) {
      const rate = Number(item.rate);
      const count = Number(item.count || 0);
      if (count <= 0) continue;
      if (rate < minRate) minRate = rate;
      if (rate > maxRate) maxRate = rate;
      const step = count > 8 ? 0.048 : 0.062;
      for (let i = 0; i < count; i++) {
        const offset = (i - (count - 1) / 2) * step;
        scatterData.push({
          value: [Number((xIdx + offset).toFixed(4)), rate],
          yearLabel: yearLabels[xIdx],
          count,
        });
      }
    }
  });

  const medianLineData = years.map((y, xIdx) => [xIdx, Number(dp.medians?.[y] ?? 0)]);

  FED_DOT_CHART.setOption(
    {
      backgroundColor: 'transparent',
      animationDuration: 300,
      legend: {
        top: 0,
        textStyle: { color: '#c6d0e0', fontSize: 12 },
        data: ['FOMC 官員預測 (共19位/年)', '點陣圖中位數 (Median)'],
      },
      tooltip: {
        trigger: 'item',
        backgroundColor: 'rgba(13, 17, 26, 0.96)',
        borderColor: '#2a354b',
        textStyle: { color: '#e8edf5', fontSize: 12, fontFamily: 'JetBrains Mono, monospace' },
        formatter: (p) => {
          if (p.seriesType === 'line') {
            const idx = Math.round(p.value[0]);
            return `<div style="font-weight:700;color:#f5c451">${yearLabels[idx]}</div>
              <div>點陣圖中位數：<b style="color:#f5c451">${Number(p.value[1]).toFixed(3)}%</b></div>`;
          }
          const dItem = p.data;
          return `<div style="font-weight:700;color:#38bdf8">${dItem.yearLabel}</div>
            <div>預測目標利率中位：<b>${Number(dItem.value[1]).toFixed(3)}%</b></div>
            <div>該檔位官員人數：<b style="color:#f5c451">${dItem.count} 位</b></div>`;
        },
      },
      grid: { left: 58, right: 30, top: 44, bottom: 44 },
      xAxis: {
        type: 'value',
        min: -0.5,
        max: years.length - 0.5,
        interval: 1,
        axisLine: { lineStyle: { color: '#222b3d' } },
        splitLine: { lineStyle: { color: 'rgba(139, 151, 173, 0.08)', type: 'dashed' } },
        axisLabel: {
          color: '#e8edf5',
          fontSize: 12,
          fontWeight: 600,
          formatter: (v) => (Number.isInteger(v) && yearLabels[v] ? yearLabels[v] : ''),
        },
      },
      yAxis: {
        type: 'value',
        name: '目標利率 (%)',
        min: Math.max(2, Math.floor((minRate - 0.35) * 4) / 4),
        max: Math.ceil((maxRate + 0.35) * 4) / 4,
        interval: 0.25,
        nameTextStyle: { color: '#8b97ad', fontSize: 11 },
        axisLabel: { color: '#8b97ad', formatter: (v) => `${Number(v).toFixed(2)}%` },
        splitLine: { lineStyle: { color: 'rgba(139, 151, 173, 0.12)' } },
      },
      series: [
        {
          name: 'FOMC 官員預測 (共19位/年)',
          type: 'scatter',
          symbolSize: 10,
          itemStyle: {
            color: '#38bdf8',
            borderColor: '#0b0e14',
            borderWidth: 1,
            shadowBlur: 6,
            shadowColor: 'rgba(56, 189, 248, 0.4)',
          },
          data: scatterData,
        },
        {
          name: '點陣圖中位數 (Median)',
          type: 'line',
          symbol: 'diamond',
          symbolSize: 11,
          lineStyle: { color: '#f5c451', width: 2.5 },
          itemStyle: { color: '#f5c451', borderColor: '#0b0e14', borderWidth: 1.5 },
          label: {
            show: true,
            position: 'top',
            distance: 8,
            color: '#f5c451',
            fontFamily: 'JetBrains Mono, monospace',
            fontWeight: 700,
            fontSize: 11.5,
            backgroundColor: 'rgba(11, 14, 20, 0.85)',
            padding: [2, 6],
            borderRadius: 4,
            formatter: ({ value }) => `${Number(value[1]).toFixed(3)}%`,
          },
          data: medianLineData,
          z: 5,
        },
      ],
    },
    { notMerge: true }
  );
  FED_DOT_CHART.resize();
}

function renderFedDotTable(d) {
  const headEl = document.getElementById('fed-dot-table-head');
  const bodyEl = document.getElementById('fed-dot-table-body');
  const dp = d?.rates?.fed?.dot_plot;
  if (!headEl || !bodyEl || !dp) return;

  const years = dp.years || ['2026', '2027', '2028', 'Longer Run'];
  const rateSet = new Set();
  const lookup = {};
  for (const y of years) {
    lookup[y] = new Map();
    for (const item of dp.dots?.[y] || []) {
      const r = Number(item.rate);
      rateSet.add(r);
      lookup[y].set(r, Number(item.count || 0));
    }
  }
  const sortedRates = Array.from(rateSet).sort((a, b) => b - a);

  headEl.innerHTML = `
    <tr>
      <th>目標利率中位 (%)</th>
      ${years.map((y) => `<th>${y === 'Longer Run' ? '長期 (Longer Run)' : `${y} 年底`}</th>`).join('')}
    </tr>`;

  const dataRows = sortedRates
    .map((r) => {
      const cells = years
        .map((y) => {
          const cnt = lookup[y].get(r) || 0;
          const isMed = Math.abs(Number(dp.medians?.[y] ?? -1) - r) < 0.001;
          return `<td class="${isMed ? 'dot-median-cell' : cnt === 0 ? 'prob-cell zero' : ''}">${cnt > 0 ? `${cnt} 人` : '—'}${isMed ? ' ★' : ''}</td>`;
        })
        .join('');
      return `<tr><td><strong>${r.toFixed(3)}%</strong></td>${cells}</tr>`;
    })
    .join('');

  const medianRow = `
    <tr class="dot-summary-row">
      <td>中位數 (Median)</td>
      ${years.map((y) => `<td>${Number(dp.medians?.[y] ?? 0).toFixed(3)}%</td>`).join('')}
    </tr>`;
  const totalRow = `
    <tr class="dot-summary-row">
      <td>參與投票人數 (Total)</td>
      ${years
        .map((y) => {
          const sum = (dp.dots?.[y] || []).reduce((acc, it) => acc + Number(it.count || 0), 0);
          return `<td style="color:var(--cyan)">${sum} 位</td>`;
        })
        .join('')}
    </tr>`;

  bodyEl.innerHTML = dataRows + medianRow + totalRow;
}

/* ==================== SECTION 6: TAIWAN CBC RATES ==================== */
function renderCbcPage(d) {
  const rates = d?.rates;
  if (!rates || !rates.taiwan || !rates.fed) return;
  const tw = rates.taiwan;
  const fed = rates.fed;

  // KPI 1: Taiwan Discount Rate
  const cbcRateEl = document.getElementById('kpi-cbc-rate');
  if (cbcRateEl) cbcRateEl.textContent = `${tw.current_rate}%`;

  // KPI 2: Last Decision
  const lastDecEl = document.getElementById('kpi-cbc-last-decision');
  const lastSubEl = document.getElementById('kpi-cbc-last-sub');
  if (lastDecEl) {
    const dt = (tw.last_decision_date || '2026-12-17').replace(/-/g, '/');
    lastDecEl.textContent = `${dt} 升息半碼`;
  }
  if (lastSubEl) {
    lastSubEl.textContent = '終結連 10 季凍漲・創 18 年新高';
  }

  // KPI 3: US-TW Spread
  const fedMid = Array.isArray(fed.current_range_bps)
    ? (fed.current_range_bps[0] + fed.current_range_bps[1]) / 200
    : fed.effr;
  const spreadBps = tw.us_tw_spread ?? Math.round((fedMid - tw.current_rate) * 100);
  const spreadEl = document.getElementById('kpi-us-tw-spread');
  const spreadSubEl = document.getElementById('kpi-spread-sub');
  if (spreadEl) spreadEl.textContent = `${spreadBps >= 0 ? '+' : ''}${spreadBps} bps`;
  if (spreadSubEl) spreadSubEl.textContent = `Fed 中位 ${fedMid.toFixed(3)}% vs 台灣 ${tw.current_rate}%`;

  // KPI 4: Next CBC Meeting
  const nextM = tw.meetings_2027?.[0];
  const nextEl = document.getElementById('kpi-cbc-next-meeting');
  const nextSubEl = document.getElementById('kpi-cbc-next-sub');
  if (nextEl) {
    const dt = (nextM?.date || '2027-03-18').replace(/-/g, '/');
    nextEl.textContent = dt;
  }
  if (nextSubEl && nextM?.date) {
    const todayBase = new Date(new Date().toISOString().slice(0, 10) + 'T00:00:00');
    const targetDate = new Date(nextM.date + 'T00:00:00');
    const days = Math.max(0, Math.round((targetDate - todayBase) / 86400000));
    nextSubEl.textContent = `${nextM.label}（倒數 ${days} 天）`;
  }

  const histPill = document.getElementById('cbc-hist-pill');
  if (histPill) histPill.textContent = `現行重貼現率 ${tw.current_rate}%`;

  renderCbcMeetingPills(d);
  renderCbcProbMatrix(d);
  renderCbcInsight(d);
  if (STATE.page === 'cbc') {
    requestAnimationFrame(() => renderCbcCharts(d));
  }
}

function selectCbcMeeting(idx) {
  STATE.cbcMeetingIdx = idx;
  if (!RAW_DATA) return;
  renderCbcMeetingPills(RAW_DATA);
  renderCbcProbMatrix(RAW_DATA);
  renderCbcProbsChart(RAW_DATA);
}

function renderCbcMeetingPills(d) {
  const pillsEl = document.getElementById('cbc-meeting-pills');
  const meetings = d?.rates?.taiwan?.meetings_2027 || [];
  if (!pillsEl || !meetings.length) return;
  if (STATE.cbcMeetingIdx >= meetings.length) STATE.cbcMeetingIdx = 0;

  pillsEl.innerHTML = meetings
    .map((m, idx) => `
      <button class="meeting-pill ${idx === STATE.cbcMeetingIdx ? 'active' : ''}" data-cbc-idx="${idx}">
        <span class="mp-date">${m.label}</span>
        <span class="mp-rate">預期 ${Number(m.expected_rate).toFixed(3)}%</span>
      </button>`)
    .join('');

  pillsEl.querySelectorAll('[data-cbc-idx]').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectCbcMeeting(Number(btn.dataset.cbcIdx));
    });
  });
}

function renderCbcProbMatrix(d) {
  const bodyEl = document.getElementById('cbc-prob-matrix-body');
  const meetings = d?.rates?.taiwan?.meetings_2027 || [];
  if (!bodyEl || !meetings.length) return;
  const outcomes = ['降息1碼', '維持不變', '升息半碼', '升息1碼'];

  bodyEl.innerHTML = meetings
    .map((m, idx) => {
      let topKey = outcomes[0];
      let topVal = -1;
      for (const k of outcomes) {
        const v = Number(m.probs?.[k] ?? 0);
        if (v > topVal) {
          topVal = v;
          topKey = k;
        }
      }
      const cells = outcomes
        .map((k) => {
          const val = Number(m.probs?.[k] ?? 0);
          const isTop = k === topKey && val > 0;
          const alpha = val > 0 ? Math.min(0.65, 0.08 + (val / 100) * 0.62) : 0;
          const bg = val > 0 ? `rgba(245, 196, 81, ${alpha.toFixed(2)})` : 'transparent';
          return `<td class="prob-cell ${val <= 0 ? 'zero' : ''} ${isTop ? 'top-prob' : ''}" style="background:${bg}">${val.toFixed(1)}%</td>`;
        })
        .join('');
      return `
        <tr class="${idx === STATE.cbcMeetingIdx ? 'active-row' : ''}" data-cbc-row-idx="${idx}">
          <td><strong>${m.label}</strong></td>
          <td style="color:var(--gold)">${Number(m.expected_rate).toFixed(3)}%</td>
          ${cells}
          <td style="color:var(--cyan)">${topKey} (${topVal.toFixed(1)}%)</td>
        </tr>`;
    })
    .join('');

  bodyEl.querySelectorAll('[data-cbc-row-idx]').forEach((tr) => {
    tr.addEventListener('click', () => {
      selectCbcMeeting(Number(tr.dataset.cbcRowIdx));
    });
  });
}

function renderCbcCharts(d) {
  renderCbcHistoryChart(d);
  renderCbcProbsChart(d);
  renderCbcPathChart(d);
}

function renderCbcHistoryChart(d) {
  const el = document.getElementById('cbc-history-chart');
  const hist = Array.isArray(d?.rates?.taiwan?.history) ? d.rates.taiwan.history : [];
  if (!el || typeof echarts === 'undefined' || !hist.length) return;

  if (!CBC_HIST_CHART) {
    CBC_HIST_CHART = echarts.init(el);
    window.addEventListener('resize', () => CBC_HIST_CHART && CBC_HIST_CHART.resize());
  }

  CBC_HIST_CHART.setOption(
    {
      backgroundColor: 'transparent',
      animationDuration: 300,
      tooltip: {
        trigger: 'axis',
        backgroundColor: 'rgba(13, 17, 26, 0.96)',
        borderColor: '#2a354b',
        textStyle: { color: '#e8edf5', fontSize: 12, fontFamily: 'JetBrains Mono, monospace' },
        formatter: (ps) => {
          if (!ps?.length) return '';
          const r = hist[ps[0].dataIndex];
          if (!r) return '';
          return `<div style="font-weight:700;color:#f5c451;margin-bottom:4px">${r.date}</div>
            <div>台灣重貼現率：<b style="color:#38bdf8">${Number(r.rate).toFixed(3)}%</b></div>`;
        },
      },
      grid: { left: 56, right: 28, top: 32, bottom: 42 },
      xAxis: {
        type: 'category',
        data: hist.map((r) => r.date),
        axisLine: { lineStyle: { color: '#222b3d' } },
        axisLabel: { color: '#c6d0e0', fontSize: 11.5 },
      },
      yAxis: {
        type: 'value',
        name: '重貼現率 (%)',
        min: 1.0,
        max: 2.5,
        nameTextStyle: { color: '#8b97ad', fontSize: 11 },
        axisLabel: { color: '#8b97ad', formatter: (v) => `${Number(v).toFixed(2)}%` },
        splitLine: { lineStyle: { color: 'rgba(139, 151, 173, 0.12)' } },
      },
      series: [
        {
          name: '台灣重貼現率 (%)',
          type: 'line',
          step: 'end',
          symbol: 'circle',
          symbolSize: 8,
          lineStyle: { color: '#38bdf8', width: 2.8 },
          itemStyle: { color: '#f5c451', borderColor: '#38bdf8', borderWidth: 2 },
          label: {
            show: true,
            position: 'top',
            color: '#e8edf5',
            fontFamily: 'JetBrains Mono, monospace',
            fontSize: 11,
            fontWeight: 700,
            formatter: ({ value }) => `${Number(value).toFixed(3)}%`,
          },
          areaStyle: {
            color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
              { offset: 0, color: 'rgba(56, 189, 248, 0.28)' },
              { offset: 1, color: 'rgba(56, 189, 248, 0.02)' },
            ]),
          },
          data: hist.map((r) => r.rate),
        },
      ],
    },
    { notMerge: true }
  );
  CBC_HIST_CHART.resize();
}

function renderCbcPathChart(d) {
  const el = document.getElementById('cbc-path-chart');
  if (!el || typeof echarts === 'undefined' || !d?.rates) return;
  const fed = d.rates.fed;
  const tw = d.rates.taiwan;
  const fedMeetings = fed.meetings || [];
  const cbcMeetings = tw.meetings_2027 || [];

  if (!CBC_PATH_CHART) {
    CBC_PATH_CHART = echarts.init(el);
    window.addEventListener('resize', () => CBC_PATH_CHART && CBC_PATH_CHART.resize());
  }

  const timeline = [
    { key: '2026-12', label: '目前\n(26/12)' },
    { key: '2027-01', label: '27/01' },
    { key: '2027-03', label: '27/03\n(Q1)' },
    { key: '2027-04', label: '27/04' },
    { key: '2027-06', label: '27/06\n(Q2)' },
    { key: '2027-07', label: '27/07' },
    { key: '2027-09', label: '27/09\n(Q3)' },
    { key: '2027-11', label: '27/11' },
    { key: '2027-12', label: '27/12\n(Q4)' },
  ];

  const fedMap = new Map([['2026-12', fed.effr]]);
  for (const m of fedMeetings) fedMap.set(m.date.slice(0, 7), m.implied_rate);

  const cbcMap = new Map([['2026-12', tw.current_rate]]);
  for (const m of cbcMeetings) cbcMap.set(m.date.slice(0, 7), m.expected_rate);

  const fedSeries = timeline.map((t) => (fedMap.has(t.key) ? fedMap.get(t.key) : null));
  const cbcSeries = timeline.map((t) => (cbcMap.has(t.key) ? cbcMap.get(t.key) : null));

  CBC_PATH_CHART.setOption(
    {
      backgroundColor: 'transparent',
      animationDuration: 300,
      tooltip: {
        trigger: 'axis',
        backgroundColor: 'rgba(13, 17, 26, 0.96)',
        borderColor: '#2a354b',
        textStyle: { color: '#e8edf5', fontSize: 12, fontFamily: 'JetBrains Mono, monospace' },
      },
      legend: {
        top: 0,
        textStyle: { color: '#b4c0d4', fontSize: 12 },
        data: ['Fed 市場預期利率 (%)', '台灣重貼現率預期 (%)'],
      },
      grid: { left: 54, right: 54, top: 40, bottom: 44 },
      xAxis: {
        type: 'category',
        data: timeline.map((t) => t.label),
        axisLine: { lineStyle: { color: '#222b3d' } },
        axisLabel: { color: '#8b97ad', fontSize: 11 },
      },
      yAxis: [
        {
          type: 'value',
          name: 'Fed (%)',
          scale: true,
          min: (v) => Number((Math.min(v.min, fed.dot_plot_2027_median || v.min) - 0.15).toFixed(2)),
          max: (v) => Number((Math.max(v.max, fed.dot_plot_2027_median || v.max) + 0.15).toFixed(2)),
          nameTextStyle: { color: '#f5c451', fontSize: 11 },
          axisLabel: { color: '#f5c451', formatter: (v) => `${v.toFixed(2)}%` },
          splitLine: { lineStyle: { color: 'rgba(139, 151, 173, 0.12)' } },
        },
        {
          type: 'value',
          name: '台灣 CBC (%)',
          scale: true,
          min: (v) => Number((v.min - 0.1).toFixed(2)),
          max: (v) => Number((v.max + 0.1).toFixed(2)),
          nameTextStyle: { color: '#38bdf8', fontSize: 11 },
          axisLabel: { color: '#38bdf8', formatter: (v) => `${v.toFixed(2)}%` },
          splitLine: { show: false },
        },
      ],
      series: [
        {
          name: 'Fed 市場預期利率 (%)',
          type: 'line',
          yAxisIndex: 0,
          connectNulls: true,
          symbol: 'circle',
          symbolSize: 7,
          lineStyle: { color: '#f5c451', width: 2.5 },
          itemStyle: { color: '#f5c451' },
          markLine: fed.dot_plot_2027_median
            ? {
                symbol: ['none', 'none'],
                silent: true,
                data: [
                  {
                    yAxis: fed.dot_plot_2027_median,
                    lineStyle: { color: '#fb923c', type: 'dashed', width: 1.4 },
                    label: {
                      formatter: `2027 點陣圖中位 ${fed.dot_plot_2027_median}%`,
                      position: 'insideEndTop',
                      color: '#fdba74',
                      backgroundColor: 'rgba(11, 14, 20, 0.85)',
                      padding: [2, 6],
                      borderRadius: 4,
                      fontSize: 10.5,
                    },
                  },
                ],
              }
            : undefined,
          data: fedSeries,
        },
        {
          name: '台灣重貼現率預期 (%)',
          type: 'line',
          yAxisIndex: 1,
          connectNulls: true,
          symbol: 'diamond',
          symbolSize: 8,
          lineStyle: { color: '#38bdf8', width: 2.5 },
          itemStyle: { color: '#38bdf8' },
          data: cbcSeries,
        },
      ],
    },
    { notMerge: true }
  );
  CBC_PATH_CHART.resize();
}

function renderCbcProbsChart(d) {
  const el = document.getElementById('cbc-probs-chart');
  if (!el || typeof echarts === 'undefined' || !d?.rates?.taiwan) return;
  const tw = d.rates.taiwan;
  const meetings = tw.meetings_2027 || [];
  const m = meetings[STATE.cbcMeetingIdx] || meetings[0];
  if (!m) return;

  const outcomes = [
    { key: '降息1碼', axisLabel: '降息1碼\n(-25bp)', targetRate: Number((tw.current_rate - 0.25).toFixed(3)) },
    { key: '維持不變', axisLabel: '維持不變\n(現況)', targetRate: Number(tw.current_rate.toFixed(3)) },
    { key: '升息半碼', axisLabel: '升息半碼\n(+12.5bp)', targetRate: Number((tw.current_rate + 0.125).toFixed(3)) },
    { key: '升息1碼', axisLabel: '升息1碼\n(+25bp)', targetRate: Number((tw.current_rate + 0.25).toFixed(3)) },
  ];

  let topKey = outcomes[0].key;
  let topVal = -1;
  for (const o of outcomes) {
    const v = Number(m.probs?.[o.key] ?? 0);
    if (v > topVal) {
      topVal = v;
      topKey = o.key;
    }
  }

  const metaEl = document.getElementById('cbc-probs-meta');
  if (metaEl) {
    metaEl.textContent = `${m.label}（${m.date}）｜主流共識：${topKey} (${topVal.toFixed(1)}%) ｜預期重貼現率 ${Number(m.expected_rate).toFixed(3)}%`;
  }

  if (!CBC_PROBS_CHART) {
    CBC_PROBS_CHART = echarts.init(el);
    window.addEventListener('resize', () => CBC_PROBS_CHART && CBC_PROBS_CHART.resize());
  }

  const barData = outcomes.map((o) => {
    const val = Number(m.probs?.[o.key] ?? 0);
    const isTop = o.key === topKey && val > 0;
    const isHold = o.key === '維持不變';
    return {
      value: val,
      itemStyle: {
        color: isTop
          ? new echarts.graphic.LinearGradient(0, 0, 0, 1, [
              { offset: 0, color: '#fde07b' },
              { offset: 1, color: '#d49a24' },
            ])
          : isHold
            ? new echarts.graphic.LinearGradient(0, 0, 0, 1, [
                { offset: 0, color: '#38bdf8' },
                { offset: 1, color: '#0284c7' },
              ])
            : 'rgba(245, 196, 81, 0.35)',
        borderRadius: [6, 6, 0, 0],
        borderColor: isTop ? '#f5c451' : isHold ? '#38bdf8' : 'rgba(245, 196, 81, 0.45)',
        borderWidth: isTop || isHold ? 1.5 : 1,
      },
    };
  });

  CBC_PROBS_CHART.setOption(
    {
      backgroundColor: 'transparent',
      animationDuration: 280,
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        backgroundColor: 'rgba(13, 17, 26, 0.96)',
        borderColor: '#2a354b',
        textStyle: { color: '#e8edf5', fontSize: 12, fontFamily: 'JetBrains Mono, monospace' },
        formatter: (ps) => {
          if (!ps?.length) return '';
          const o = outcomes[ps[0].dataIndex];
          const val = Number(m.probs?.[o.key] ?? 0);
          return `<div style="font-weight:700;color:#f5c451;margin-bottom:4px">${m.label}</div>
            <div>利率決議：<b>${o.key}</b></div>
            <div>對應利率：<b>${o.targetRate.toFixed(3)}%</b></div>
            <div>市場機率：<b style="color:#f5c451">${val.toFixed(1)}%</b></div>
            <div style="margin-top:4px;border-top:1px solid #222b3d;padding-top:4px;color:#38bdf8">預期重貼現率：<b>${Number(m.expected_rate).toFixed(3)}%</b></div>`;
        },
      },
      grid: { left: 50, right: 20, top: 32, bottom: 48 },
      xAxis: {
        type: 'category',
        data: outcomes.map((o) => o.axisLabel),
        axisLine: { lineStyle: { color: '#222b3d' } },
        axisLabel: { color: '#c6d0e0', fontSize: 11.5, interval: 0 },
      },
      yAxis: {
        type: 'value',
        name: '機率 (%)',
        max: 100,
        nameTextStyle: { color: '#8b97ad', fontSize: 11 },
        axisLabel: { color: '#8b97ad', formatter: '{value}%' },
        splitLine: { lineStyle: { color: 'rgba(139, 151, 173, 0.12)' } },
      },
      series: [
        {
          name: '理監事會機率',
          type: 'bar',
          barMaxWidth: 56,
          label: {
            show: true,
            position: 'top',
            color: '#e8edf5',
            fontFamily: 'JetBrains Mono, monospace',
            fontWeight: 700,
            fontSize: 12,
            formatter: ({ value }) => `${Number(value).toFixed(1)}%`,
          },
          data: barData,
        },
      ],
    },
    { notMerge: true }
  );
  CBC_PROBS_CHART.resize();
}

function renderCbcInsight(d) {
  const bodyEl = document.getElementById('cbc-insight-body');
  const badgeEl = document.getElementById('cbc-insight-badge');
  const topBadge = document.getElementById('cbc-stance-badge');
  if (!bodyEl || !d?.rates) return;

  const fed = d.rates.fed;
  const tw = d.rates.taiwan;
  const meetings = fed.meetings || [];
  const peakFed = meetings.reduce((mx, m) => Math.max(mx, m.implied_rate), fed.effr || 0);
  const twYe = tw.meetings_2027?.length ? tw.meetings_2027[tw.meetings_2027.length - 1].expected_rate : tw.current_rate;
  const spreadBps = tw.us_tw_spread ?? 200;

  const stanceText = twYe > tw.current_rate ? '🟡 溫和偏鷹・預防性緊縮' : '🟢 利率見頂・區間觀望';
  if (topBadge) topBadge.textContent = stanceText;
  if (badgeEl) {
    badgeEl.textContent = spreadBps >= 175 ? '🔴 美台利差高檔・留意匯率與外資' : '🟡 利差溫和・中性觀望';
    badgeEl.className = spreadBps >= 175 ? 'badge-pill' : 'badge-pill warn';
  }

  bodyEl.innerHTML = `
    <p>1. <strong>對台指期與權值股的影響</strong>：Fed 2027 隱含高峰利率約 <strong>${peakFed.toFixed(2)}%</strong>，台灣央行亦於 2026/12 預防性升息半碼至 <strong>${tw.current_rate}%</strong>（2027 年底市場預期溫和上探 <strong>${twYe}%</strong>）。高利率墊高折現率，壓抑電子權值股本益比擴張，台指期易呈現箱型震盪；操作上宜等待美債 10Y 回落與外資期貨空單收斂後再分批承接。</p>
    <p>2. <strong>對房貸與房市的影響</strong>：${tw.last_decision_note || `台灣重貼現率調升至 ${tw.current_rate}%`}。升息半碼約使千萬房貸（30 年期）每月還款增加約 600–650 元，雖央行同步微調第 2 戶房貸成數上限，但房貸地板利率站上高檔區，投資客槓桿成本上升，資金將偏向剛性自住與高股息防禦資產。</p>
    <p>3. <strong>對台幣匯率與外資籌碼的影響</strong>：目前美台利差維持 <strong>+${spreadBps} bps</strong> 高檔，若 2027 上半年 Fed 升息節奏快於台灣央行，利差擴大將推升美元指數並使台幣承壓（關注 USD/TWD 33.0 關卡），進而誘發外資現貨調節與台指期避險空單；反之若美台利差見頂收斂，將成為外資回補台股的重要催化劑。</p>
  `;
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
  document.querySelectorAll('#fut-mode-btns .seg-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.mode === STATE.futMode);
  });
  document.querySelectorAll('#fut-range-btns .seg-btn').forEach((b) => {
    b.classList.toggle('active', Number(b.dataset.range) === STATE.futRange);
  });
  document.querySelectorAll('#macro-range-btns .seg-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.mrange === STATE.macroRange);
  });
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatRelativeTime(isoStr) {
  if (!isoStr) return '';
  const ts = Date.parse(isoStr);
  if (!Number.isFinite(ts)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return '剛剛';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} 分鐘前`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} 小時前`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 7) return `${diffDay} 天前`;
  return new Date(ts).toLocaleDateString('zh-TW', { month: '2-digit', day: '2-digit' });
}

const HOME_SPARK_CHARTS = {};

function resizeHomeSparkCharts() {
  Object.values(HOME_SPARK_CHARTS).forEach((c) => c && c.resize());
}
window.addEventListener('resize', resizeHomeSparkCharts);

function renderHomeMarkets(d) {
  const list = Array.isArray(d?.home_markets) ? d.home_markets : [];
  const colors = getColors();
  for (const m of list) {
    const pxEl = document.getElementById(`mkt-px-${m.key}`);
    const chgEl = document.getElementById(`mkt-chg-${m.key}`);
    if (pxEl) {
      const isBtc = m.key === 'btc';
      pxEl.textContent = Number.isFinite(m.price)
        ? (isBtc ? `$${Math.round(m.price).toLocaleString('en-US')}` : m.price.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }))
        : '--';
    }
    if (chgEl) {
      const pct = m.change_pct;
      chgEl.textContent = Number.isFinite(pct) ? `${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%` : '--';
      chgEl.className = `mkt-spark-chg mono ${valClass(pct)}`;
    }
    const dom = document.getElementById(`spark-${m.key}`);
    if (!dom || typeof echarts === 'undefined' || !Array.isArray(m.spark) || m.spark.length < 2) continue;
    let ch = HOME_SPARK_CHARTS[m.key];
    if (ch && ch.getDom() !== dom) { ch.dispose(); ch = null; }
    if (!ch) { ch = echarts.init(dom); HOME_SPARK_CHARTS[m.key] = ch; }
    const firstV = m.spark[0].value;
    const lastV = m.spark[m.spark.length - 1].value;
    const lineColor = lastV >= firstV ? colors.pos : colors.neg;
    const areaTop = lastV >= firstV
      ? (STATE.scheme === 'tw' ? 'rgba(239, 68, 68, 0.28)' : 'rgba(34, 197, 94, 0.28)')
      : (STATE.scheme === 'tw' ? 'rgba(34, 197, 94, 0.25)' : 'rgba(239, 68, 68, 0.25)');
    ch.setOption({
      animation: false,
      grid: { left: 2, right: 2, top: 4, bottom: 2 },
      tooltip: {
        trigger: 'axis',
        confine: true,
        backgroundColor: '#121722',
        borderColor: '#222b3d',
        textStyle: { color: '#e8edf5', fontSize: 11 },
        formatter: (params) => {
          const p = params?.[0];
          if (!p) return '';
          const v = Number(p.value);
          const vTxt = m.key === 'btc' ? `$${Math.round(v).toLocaleString('en-US')}` : v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
          return `<span class="mono">${escapeHtml(p.name)}</span><br/><b>${vTxt}</b>`;
        },
      },
      xAxis: { type: 'category', show: false, boundaryGap: false, data: m.spark.map((r) => r.date) },
      yAxis: { type: 'value', show: false, scale: true },
      series: [{
        type: 'line',
        data: m.spark.map((r) => r.value),
        smooth: 0.25,
        showSymbol: false,
        lineStyle: { color: lineColor, width: 1.8 },
        areaStyle: {
          color: {
            type: 'linear', x: 0, y: 0, x2: 0, y2: 1,
            colorStops: [
              { offset: 0, color: areaTop },
              { offset: 1, color: 'rgba(11, 14, 20, 0)' },
            ],
          },
        },
      }],
    }, true);
  }
}

function renderVipFeed(d) {
  const listEl = document.getElementById('home-vip-list');
  const metaEl = document.getElementById('vip-feed-meta');
  if (!listEl) return;
  const all = Array.isArray(d?.vip_feed) ? d.vip_feed : [];
  const filtered = STATE.vipCat === 'all' ? all : all.filter((it) => it.cat === STATE.vipCat);
  if (metaEl) {
    metaEl.textContent = all.length > 0
      ? `Truth Social 宏觀直譯・馬斯克・Fed・科技巨頭（共 ${all.length} 則）`
      : 'Truth Social 宏觀直譯・馬斯克・Fed・科技巨頭';
  }
  if (filtered.length === 0) {
    listEl.innerHTML = '<div class="news-empty">此分類暫無最新大人物動態，請切換分類或稍後重新讀取。</div>';
    return;
  }
  listEl.innerHTML = filtered
    .map((it) => {
      const safeUrl = /^https?:\/\//i.test(it.url || '') ? it.url : '#';
      const relTime = formatRelativeTime(it.published_at) || formatNewsDate(it.published_at);
      const col = it.color || '#f5c451';
      return `
        <a class="vip-item" href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer">
          <div class="vip-item-top">
            <span class="vip-tag" style="color:${escapeHtml(col)};background:${escapeHtml(col)}1f;border:1px solid ${escapeHtml(col)}4d">${escapeHtml(it.tag || 'VIP')}</span>
            <span class="vip-time mono">${escapeHtml(relTime)}</span>
          </div>
          <div class="vip-title">${escapeHtml(it.title || '')}</div>
          <div class="vip-meta mono">
            <span>${escapeHtml(it.source || '')}</span>
            <span>原文 ↗</span>
          </div>
        </a>`;
    })
    .join('');
}

function renderHome(d) {
  if (!d) return;
  if (STATE.page === 'home') {
    requestAnimationFrame(() => renderHomeMarkets(d));
  }
  renderHomeSummaryStrip(d);
  renderHomeNews(d);
  renderVipFeed(d);
}

function renderHomeSummaryStrip(d) {
  const bm = d.bottom_model || {};
  const passed = (bm.checklist || []).filter((c) => c.passed).length;
  const total = (bm.checklist || []).length || 6;
  const twDot = document.getElementById('hsum-tw-dot');
  const twTxt = document.getElementById('hsum-tw-txt');
  if (twTxt) twTxt.textContent = passed >= 4 ? `黃金抄底區 (${passed}/${total})` : passed >= 2 ? `磨底觀察 (${passed}/${total} 達標)` : `保守觀望 (${passed}/${total})`;
  if (twDot) twDot.className = `hsum-dot ${passed >= 4 ? 'green' : passed >= 2 ? 'yellow' : 'red'}`;

  const lp = bm.long_bottom_prob ?? 10;
  const usDot = document.getElementById('hsum-us-dot');
  const usTxt = document.getElementById('hsum-us-txt');
  if (usTxt) usTxt.textContent = `長線總經地緣 ${lp}%・VIX ${d.macro?.vix?.value ?? '--'}`;
  if (usDot) usDot.className = `hsum-dot ${lp >= 60 ? 'green' : lp >= 35 ? 'yellow' : 'red'}`;

  const crScore = d.fear_greed?.crypto?.score;
  const crLbl = d.fear_greed?.crypto?.label || '--';
  const crDot = document.getElementById('hsum-cr-dot');
  const crTxt = document.getElementById('hsum-cr-txt');
  if (crTxt) crTxt.textContent = Number.isFinite(crScore) ? `恐慌貪婪 ${Math.round(crScore)} (${crLbl})` : '--';
  if (crDot) crDot.className = `hsum-dot ${crScore <= 20 ? 'green' : crScore >= 75 ? 'red' : 'yellow'}`;
}

let FEATURED_TIMER = null;
let STRIP_TIMER = null;
let FEATURED_PAUSED = false;
let STRIP_PAUSED = false;

function formatNewsDate(isoStr) {
  if (!isoStr) return '';
  const ts = Date.parse(isoStr);
  if (!Number.isFinite(ts)) return '';
  return new Date(ts).toLocaleString('zh-TW', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function calcNextFedHikeProb(fed) {
  if (!fed || !Array.isArray(fed.meetings) || fed.meetings.length === 0) return null;
  const nextM = fed.meetings[0];
  const curLow = Array.isArray(fed.current_range_bps) ? fed.current_range_bps[0] : 400;
  let hikeProb = 0;
  for (const [bKey, pVal] of Object.entries(nextM.probs || {})) {
    const bLow = parseInt(String(bKey).split('-')[0], 10);
    if (Number.isFinite(bLow) && bLow > curLow) {
      hikeProb += Number(pVal) || 0;
    }
  }
  return hikeProb;
}

function renderMarketMarquee(d) {
  const trackEl = document.getElementById('market-marquee-track');
  if (!trackEl || !d) return;

  const s = d.institutional_summary || {};
  const f = d.futures_chips || {};
  const m = d.macro || {};
  const fed = d.rates?.fed;
  const tw = d.rates?.taiwan;
  const taiexVal = s.taiex ?? d.technicals?.close;
  const fedHikeProb = calcNextFedHikeProb(fed);

  const items = [
    {
      name: '加權指數',
      val: Number.isFinite(taiexVal) ? taiexVal.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '--',
      chg: Number.isFinite(s.taiex_change) ? fmtSigned(s.taiex_change, 2) : null,
      cls: valClass(s.taiex_change),
      jump: 'institutional',
    },
    {
      name: '外資期貨淨空單',
      val: Number.isFinite(f.tx_foreign_net) ? `${fmtInt(f.tx_foreign_net)} 口` : '--',
      chg: Number.isFinite(f.tx_foreign_net) ? (f.tx_foreign_net <= -70000 ? '避險偏高' : '避險收斂') : null,
      cls: valClass(f.tx_foreign_net),
      jump: 'futures',
    },
    {
      name: '小台散戶多空比',
      val: Number.isFinite(f.mtx_retail_ratio) ? fmtSigned(f.mtx_retail_ratio, 2, '%') : '--',
      chg: Number.isFinite(f.mtx_retail_ratio) ? (f.mtx_retail_ratio >= 15 ? '散戶偏多' : f.mtx_retail_ratio <= 0 ? '散戶翻空' : '中性') : null,
      cls: Number.isFinite(f.mtx_retail_ratio) ? (f.mtx_retail_ratio <= 0 ? 'pos' : 'neg') : 'neutral',
      jump: 'futures',
    },
    {
      name: 'VIX',
      val: Number.isFinite(m.vix?.value) ? m.vix.value.toFixed(2) : '--',
      chg: Number.isFinite(m.vix?.change_pct) ? fmtSigned(m.vix.change_pct, 2, '%') : null,
      cls: valClass(m.vix?.change_pct),
      jump: 'macro',
    },
    {
      name: '美債 10Y',
      val: Number.isFinite(m.us10y?.value) ? `${m.us10y.value.toFixed(2)}%` : '--',
      chg: Number.isFinite(m.us10y?.change_pct) ? fmtSigned(m.us10y.change_pct, 2, '%') : null,
      cls: valClass(m.us10y?.change_pct),
      jump: 'macro',
    },
    {
      name: '美元指數 DXY',
      val: Number.isFinite(m.dxy?.value) ? m.dxy.value.toFixed(2) : '--',
      chg: Number.isFinite(m.dxy?.change_pct) ? fmtSigned(m.dxy.change_pct, 2, '%') : null,
      cls: valClass(m.dxy?.change_pct),
      jump: 'macro',
    },
    {
      name: '美元/台幣',
      val: Number.isFinite(m.usdtwd?.value) ? m.usdtwd.value.toFixed(2) : '--',
      chg: Number.isFinite(m.usdtwd?.change_pct) ? fmtSigned(m.usdtwd.change_pct, 2, '%') : null,
      cls: valClass(m.usdtwd?.change_pct),
      jump: 'macro',
    },
    {
      name: '費半 SOX',
      val: Number.isFinite(m.sox?.value) ? m.sox.value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '--',
      chg: Number.isFinite(m.sox?.change_pct) ? fmtSigned(m.sox.change_pct, 2, '%') : null,
      cls: valClass(m.sox?.change_pct),
      jump: 'macro',
    },
    {
      name: '台積電 ADR',
      val: Number.isFinite(m.tsm?.value) ? `$${m.tsm.value.toFixed(2)}` : '--',
      chg: Number.isFinite(m.tsm?.change_pct) ? fmtSigned(m.tsm.change_pct, 2, '%') : null,
      cls: valClass(m.tsm?.change_pct),
      jump: 'macro',
    },
    {
      name: '黃金',
      val: Number.isFinite(m.gold?.value) ? `$${m.gold.value.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}` : '--',
      chg: Number.isFinite(m.gold?.change_pct) ? fmtSigned(m.gold.change_pct, 2, '%') : null,
      cls: valClass(m.gold?.change_pct),
      jump: 'macro',
    },
    ...cryptoMarqueeItems(d),
    {
      name: 'Fed 1月升息機率',
      val: Number.isFinite(fedHikeProb) ? `${fedHikeProb.toFixed(1)}%` : '--',
      chg: fed?.current_range_label ? `現 ${fed.current_range_label}` : null,
      cls: 'neutral',
      jump: 'fed',
    },
    {
      name: '台灣重貼現率',
      val: Number.isFinite(tw?.current_rate) ? `${tw.current_rate.toFixed(3)}%` : '--',
      chg: Number.isFinite(tw?.us_tw_spread) ? `美台利差 +${tw.us_tw_spread}bp` : null,
      cls: 'neutral',
      jump: 'cbc',
    },
  ];

  const renderGroup = () =>
    items
      .map(
        (it) => `
        <div class="marquee-item" data-jump="${it.jump}" title="點擊前往對應戰情室">
          <span class="marquee-name">${escapeHtml(it.name)}</span>
          <span class="marquee-val mono">${escapeHtml(it.val)}</span>
          ${it.chg ? `<span class="marquee-chg mono ${it.cls || 'neutral'}">${escapeHtml(it.chg)}</span>` : ''}
        </div>`
      )
      .join('');

  // Duplicate track for seamless infinite CSS loop (-50%)
  trackEl.innerHTML = renderGroup() + renderGroup();

  trackEl.querySelectorAll('.marquee-item[data-jump]').forEach((el) => {
    el.addEventListener('click', () => {
      switchPage(el.dataset.jump, true);
    });
  });
}

function getFeaturedNewsList(d) {
  const all = Array.isArray(d?.news) ? d.news : [];
  const withCover = all.filter((it) => it && it.cover);
  const pool = withCover.length >= 3 ? withCover : all;
  return pool.slice(0, 6);
}

function getFilteredStripNews(d) {
  const all = Array.isArray(d?.news) ? d.news : [];
  return STATE.newsCat === 'all' ? all : all.filter((it) => it.category === STATE.newsCat);
}

function renderFeaturedSlide(d) {
  const stageEl = document.getElementById('featured-slide-stage');
  const dotsEl = document.getElementById('featured-dots');
  const counterEl = document.getElementById('featured-counter');
  if (!stageEl) return;

  const list = getFeaturedNewsList(d);
  if (list.length === 0) {
    stageEl.innerHTML = '<div class="news-empty">目前暫無熱門財經新聞，請稍後點擊右上角重新讀取。</div>';
    if (dotsEl) dotsEl.innerHTML = '';
    if (counterEl) counterEl.textContent = '0 / 0';
    return;
  }

  STATE.featuredIdx = ((STATE.featuredIdx % list.length) + list.length) % list.length;
  const it = list[STATE.featuredIdx];
  const safeUrl = /^https?:\/\//i.test(it.url || '') ? it.url : '#';
  const cat = it.category || '財經';
  const catCls = cat === '台股' ? 'tw' : 'us';
  const relTime = formatRelativeTime(it.published_at);
  const dateTxt = formatNewsDate(it.published_at);
  const safeCover = /^https?:\/\//i.test(it.cover || '') ? it.cover : null;

  stageEl.innerHTML = `
    <a class="featured-slide" href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer">
      <div class="featured-bg-fallback"></div>
      ${safeCover ? `<img class="featured-bg-img" src="${escapeHtml(safeCover)}" alt="${escapeHtml(it.title)}" loading="lazy" onerror="this.remove()" />` : ''}
      <div class="featured-overlay"></div>
      <div class="featured-content">
        <div class="featured-badges">
          <span class="featured-hot-badge">FEATURED</span>
          <span class="news-cat-pill ${catCls}">${escapeHtml(cat)}</span>
        </div>
        <h3 class="featured-headline">${escapeHtml(it.title)}</h3>
        ${it.summary ? `<p class="featured-summary">${escapeHtml(it.summary)}</p>` : ''}
        <div class="featured-meta mono">
          <span>${escapeHtml(it.source || '財經快訊')}</span>
          ${dateTxt ? `<span>· ${escapeHtml(dateTxt)}</span>` : ''}
          ${relTime ? `<span>(${escapeHtml(relTime)})</span>` : ''}
          <span class="featured-readmore">閱讀全文 ↗</span>
        </div>
      </div>
    </a>
  `;

  if (counterEl) {
    counterEl.textContent = `${STATE.featuredIdx + 1} / ${list.length}`;
  }

  if (dotsEl) {
    dotsEl.innerHTML = list
      .map(
        (_, idx) =>
          `<button type="button" class="carousel-dot ${idx === STATE.featuredIdx ? 'active' : ''}" data-fidx="${idx}" aria-label="第 ${idx + 1} 則新聞"></button>`
      )
      .join('');
    dotsEl.querySelectorAll('.carousel-dot').forEach((dot) => {
      dot.addEventListener('click', (e) => {
        e.stopPropagation();
        STATE.featuredIdx = Number(dot.dataset.fidx) || 0;
        renderFeaturedSlide(RAW_DATA);
        restartNewsTimers();
      });
    });
  }
}

function renderNewsStripPage(d) {
  const stripEl = document.getElementById('home-news-strip');
  const dotsEl = document.getElementById('news-strip-dots');
  if (!stripEl) return;

  const filtered = getFilteredStripNews(d);
  if (filtered.length === 0) {
    stripEl.innerHTML = '<div class="news-empty">此分類目前沒有最新財經快訊。</div>';
    if (dotsEl) dotsEl.innerHTML = '';
    return;
  }

  const perPage = 2;
  const totalPages = Math.max(1, Math.ceil(filtered.length / perPage));
  STATE.stripPage = ((STATE.stripPage % totalPages) + totalPages) % totalPages;
  const start = STATE.stripPage * perPage;
  const slice = filtered.slice(start, start + perPage);

  stripEl.innerHTML = slice
    .map((it) => {
      const safeUrl = /^https?:\/\//i.test(it.url || '') ? it.url : '#';
      const cat = it.category || '財經';
      const catCls = cat === '台股' ? 'tw' : 'us';
      const relTime = formatRelativeTime(it.published_at);
      const safeCover = /^https?:\/\//i.test(it.cover || '') ? it.cover : null;
      return `
        <a class="strip-news-card" href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer">
          <div class="strip-thumb-wrap">
            <div class="strip-thumb-fallback">S</div>
            ${safeCover ? `<img class="strip-thumb-img" src="${escapeHtml(safeCover)}" alt="" loading="lazy" onerror="this.remove()" />` : ''}
          </div>
          <div class="strip-card-body">
            <div class="strip-card-top">
              <span class="news-cat-pill ${catCls}">${escapeHtml(cat)}</span>
              <span class="news-ext mono">↗</span>
            </div>
            <div class="strip-card-title">${escapeHtml(it.title)}</div>
            ${it.summary ? `<div class="strip-card-summary">${escapeHtml(it.summary)}</div>` : ''}
            <div class="strip-card-meta mono">
              <span>${escapeHtml(it.source || '財經快訊')}</span>
              <span>${escapeHtml(relTime || formatNewsDate(it.published_at))}</span>
            </div>
          </div>
        </a>`;
    })
    .join('');

  if (dotsEl) {
    dotsEl.innerHTML = Array.from({ length: totalPages }, (_, idx) =>
      `<button type="button" class="strip-dot ${idx === STATE.stripPage ? 'active' : ''}" data-spage="${idx}" aria-label="第 ${idx + 1} 頁"></button>`
    ).join('');
    dotsEl.querySelectorAll('.strip-dot').forEach((dot) => {
      dot.addEventListener('click', () => {
        STATE.stripPage = Number(dot.dataset.spage) || 0;
        renderNewsStripPage(RAW_DATA);
        restartNewsTimers();
      });
    });
  }
}

function restartNewsTimers() {
  if (FEATURED_TIMER) clearInterval(FEATURED_TIMER);
  if (STRIP_TIMER) clearInterval(STRIP_TIMER);

  FEATURED_TIMER = setInterval(() => {
    if (!RAW_DATA || STATE.page !== 'home' || FEATURED_PAUSED) return;
    const list = getFeaturedNewsList(RAW_DATA);
    if (list.length <= 1) return;
    STATE.featuredIdx = (STATE.featuredIdx + 1) % list.length;
    renderFeaturedSlide(RAW_DATA);
  }, 6000);

  STRIP_TIMER = setInterval(() => {
    if (!RAW_DATA || STATE.page !== 'home' || STRIP_PAUSED) return;
    const list = getFilteredStripNews(RAW_DATA);
    const totalPages = Math.ceil(list.length / 2);
    if (totalPages <= 1) return;
    STATE.stripPage = (STATE.stripPage + 1) % totalPages;
    renderNewsStripPage(RAW_DATA);
  }, 7000);
}

function renderHomeNews(d) {
  const metaEl = document.getElementById('home-news-meta');
  const allItems = Array.isArray(d?.news) ? d.news : [];
  if (metaEl) {
    metaEl.textContent = allItems.length > 0
      ? `即時彙整 ${allItems.length} 則台美股與總經重點快訊`
      : '即時彙整台股與美股總經重點快訊';
  }
  renderFeaturedSlide(d);
  renderNewsStripPage(d);
  restartNewsTimers();
}

function renderAll() {
  if (!RAW_DATA) return;
  const upd = new Date(RAW_DATA.updated_at).toLocaleString('zh-TW', { hour12: false });
  const dateBadge = document.getElementById('data-date-badge');
  if (dateBadge) dateBadge.textContent = `資料基準：${RAW_DATA.data_date} ｜ 同步：${upd}`;
  const footDate = document.getElementById('footer-data-date');
  if (footDate) footDate.textContent = `資料基準：${RAW_DATA.data_date}`;
  renderMarketMarquee(RAW_DATA);
  renderHome(RAW_DATA);
  renderSection1(RAW_DATA);
  renderDcaCalculator(RAW_DATA);
  renderKpiCards(RAW_DATA);
  renderInstNews(RAW_DATA);
  if (STATE.page === 'institutional') {
    requestAnimationFrame(() => { renderInstChart(RAW_DATA); drawTwBreadthChart(RAW_DATA); });
  }
  renderInstTable(RAW_DATA);
  renderFuturesAndRetail(RAW_DATA);
  renderFuturesTxTable(RAW_DATA);
  if (STATE.page === 'futures') {
    requestAnimationFrame(() => renderFuturesTxChart(RAW_DATA));
  }
  renderMacro(RAW_DATA);
  if (STATE.page === 'macro') {
    requestAnimationFrame(() => renderMacroChart(RAW_DATA));
  }
  renderFedPage(RAW_DATA);
  renderCbcPage(RAW_DATA);
  renderFearCrypto(RAW_DATA);
  renderCryptoCycle(RAW_DATA);
  renderUsChips(RAW_DATA);
  renderUsCalendar(RAW_DATA);
  renderMarketNewsPages(RAW_DATA);
}

function roundVal(v, d = 2) {
  if (v === null || v === undefined || !Number.isFinite(v)) return null;
  const f = 10 ** d;
  return Math.round(v * f) / f;
}

function calcStreak(series, field) {
  if (!series.length) return { dir: 'flat', days: 0 };
  const lastVal = series[series.length - 1][field] || 0;
  const isBuy = lastVal >= 0;
  let days = 0;
  for (let i = series.length - 1; i >= 0; i--) {
    const v = series[i][field] || 0;
    if ((isBuy && v >= 0) || (!isBuy && v < 0)) days++;
    else break;
  }
  return { dir: isBuy ? 'buy' : 'sell', days };
}

function sumLast(series, field, n) {
  const slice = series.slice(-n);
  return roundVal(slice.reduce((acc, r) => acc + (r[field] || 0), 0), 2);
}

function mergeLiveData(data, live) {
  if (!data || !live || !live.ok) return data;

  // 1. Merge recent_institutional into institutional_daily (sorted ascending)
  const instMap = new Map();
  for (const r of data.institutional_daily || []) {
    instMap.set(r.date, { ...r });
  }
  let hasInstRows = false;
  if (Array.isArray(live.recent_institutional) && live.recent_institutional.length > 0) {
    for (const row of live.recent_institutional) {
      if (!row || !row.date) continue;
      hasInstRows = true;
      const prev = instMap.get(row.date) || {};
      instMap.set(row.date, {
        ...prev,
        ...row,
        taiex: row.taiex !== null && row.taiex !== undefined ? row.taiex : (prev.taiex ?? null),
        taiex_change: row.taiex_change !== null && row.taiex_change !== undefined ? row.taiex_change : (prev.taiex_change ?? null),
      });
    }
  }

  if (hasInstRows) {
    data.institutional_daily = Array.from(instMap.values()).sort((a, b) => a.date.localeCompare(b.date));
    const latestInst = data.institutional_daily[data.institutional_daily.length - 1];
    if (latestInst) {
      data.institutional_summary = {
        date: latestInst.date,
        taiex: latestInst.taiex ?? data.technicals?.close ?? data.institutional_summary?.taiex,
        taiex_change: latestInst.taiex_change ?? data.institutional_summary?.taiex_change ?? 0,
        foreign: {
          today: latestInst.foreign ?? 0,
          d5: sumLast(data.institutional_daily, 'foreign', 5),
          d20: sumLast(data.institutional_daily, 'foreign', 20),
          d60: sumLast(data.institutional_daily, 'foreign', 60),
          streak: calcStreak(data.institutional_daily, 'foreign'),
        },
        trust: {
          today: latestInst.trust ?? 0,
          d5: sumLast(data.institutional_daily, 'trust', 5),
          d20: sumLast(data.institutional_daily, 'trust', 20),
          d60: sumLast(data.institutional_daily, 'trust', 60),
          streak: calcStreak(data.institutional_daily, 'trust'),
        },
        dealer: {
          today: latestInst.dealer_total ?? 0,
          d5: sumLast(data.institutional_daily, 'dealer_total', 5),
          d20: sumLast(data.institutional_daily, 'dealer_total', 20),
          d60: sumLast(data.institutional_daily, 'dealer_total', 60),
          streak: calcStreak(data.institutional_daily, 'dealer_total'),
        },
        total: {
          today: latestInst.total ?? 0,
          d5: sumLast(data.institutional_daily, 'total', 5),
          d20: sumLast(data.institutional_daily, 'total', 20),
          d60: sumLast(data.institutional_daily, 'total', 60),
          streak: calcStreak(data.institutional_daily, 'total'),
        },
      };
      if (!data.data_date || latestInst.date >= data.data_date) {
        data.data_date = latestInst.date;
      }
    }
  }

  // 2. Merge technicals_patch (non-null fields)
  if (live.technicals_patch && typeof live.technicals_patch === 'object') {
    data.technicals = data.technicals || {};
    const tp = live.technicals_patch;
    if (tp.close !== null && tp.close !== undefined && Number.isFinite(tp.close)) {
      data.technicals.close = tp.close;
      if (data.technicals.high_250d) {
        data.technicals.high_250d = Math.max(data.technicals.high_250d, tp.close);
        data.technicals.drawdown_pct = roundVal(((tp.close - data.technicals.high_250d) / data.technicals.high_250d) * 100, 1);
        if (data.technicals.dd30_min_pct !== undefined && data.technicals.dd30_min_pct !== null) {
          data.technicals.dd30_min_pct = Math.min(data.technicals.dd30_min_pct, data.technicals.drawdown_pct);
        }
      }
      if (data.technicals.sma200 > 0) {
        data.technicals.bias200_pct = roundVal(((tp.close - data.technicals.sma200) / data.technicals.sma200) * 100, 2);
      }
    }
  }

  // 3. Merge futures_chips (only overwrite non-null fields if futures_chips.date >= existing date)
  const lf = live.futures_chips;
  if (lf && typeof lf === 'object') {
    data.futures_chips = data.futures_chips || {};
    const curDate = data.futures_chips.date || '';
    if (lf.date && (!curDate || lf.date >= curDate)) {
      for (const [k, v] of Object.entries(lf)) {
        if (v !== null && v !== undefined) {
          data.futures_chips[k] = v;
        }
      }
      // Also update foreign_tx_daily so charts, table, and bottom_model reflect same-day TX OI
      if (
        lf.tx_foreign_long !== null && lf.tx_foreign_long !== undefined &&
        lf.tx_foreign_short !== null && lf.tx_foreign_short !== undefined &&
        lf.tx_foreign_net !== null && lf.tx_foreign_net !== undefined
      ) {
        const txMap = new Map();
        for (const r of data.foreign_tx_daily || []) {
          txMap.set(r.date, { ...r });
        }
        const instPx = instMap.get(lf.date)?.taiex ?? (live.technicals_patch?.taiex_date === lf.date ? live.technicals_patch.close : null);
        const existingTx = txMap.get(lf.date) || {};
        txMap.set(lf.date, {
          ...existingTx,
          date: lf.date,
          long_oi: Math.round(lf.tx_foreign_long),
          short_oi: Math.round(lf.tx_foreign_short),
          net_oi: Math.round(lf.tx_foreign_net),
          taiex: instPx ?? existingTx.taiex ?? null,
        });
        const sortedTx = Array.from(txMap.values()).sort((a, b) => a.date.localeCompare(b.date));
        data.foreign_tx_daily = sortedTx.map((r, i) => {
          const prev = i > 0 ? sortedTx[i - 1] : null;
          return {
            ...r,
            long_change: prev ? r.long_oi - prev.long_oi : (r.long_change ?? 0),
            short_change: prev ? r.short_oi - prev.short_oi : (r.short_change ?? 0),
            net_change: prev ? r.net_oi - prev.net_oi : (r.net_change ?? 0),
          };
        });
      }
    }
  }

  // 4. Merge macro_patch (non-null fields)
  if (live.macro_patch && typeof live.macro_patch === 'object') {
    data.macro = data.macro || {};
    for (const [k, pt] of Object.entries(live.macro_patch)) {
      if (pt && pt.value !== null && pt.value !== undefined && Number.isFinite(pt.value)) {
        data.macro[k] = { ...(data.macro[k] || {}), ...pt };
        // Also keep macro_history tail in sync with live macro_patch
        if (pt.date && Array.isArray(data.macro_history?.[k]) && data.macro_history[k].length > 0) {
          const arr = data.macro_history[k];
          const last = arr[arr.length - 1];
          if (pt.date > last.date) arr.push({ date: pt.date, value: pt.value });
          else if (pt.date === last.date) last.value = pt.value;
        }
      }
    }
    if (data.macro.vix?.value != null && data.technicals) {
      data.technicals.vix_peak10 = roundVal(Math.max(data.technicals.vix_peak10 ?? 0, data.macro.vix.value), 2);
    }
  }

  // 4.5 Merge live rates_patch (FedWatch live ZQ futures)
  if (live.rates_patch?.fed && data.rates) {
    data.rates.fed = { ...(data.rates.fed || {}), ...live.rates_patch.fed };
    if (data.rates.taiwan && Array.isArray(data.rates.fed.current_range_bps)) {
      const fedMid = (data.rates.fed.current_range_bps[0] + data.rates.fed.current_range_bps[1]) / 200;
      data.rates.taiwan.us_tw_spread = Math.round((fedMid - data.rates.taiwan.current_rate) * 100);
    }
  }

  // 4.6 Merge live news_patch
  if (Array.isArray(live.news_patch) && live.news_patch.length > 0) {
    data.news = live.news_patch;
  }

  // 4.65 Merge live home_markets_patch & vip_patch
  if (Array.isArray(live.home_markets_patch) && live.home_markets_patch.length > 0) {
    data.home_markets = live.home_markets_patch;
  }
  if (Array.isArray(live.vip_patch) && live.vip_patch.length > 0) {
    data.vip_feed = live.vip_patch;
  }

  // 4.7 Merge live fear_crypto_patch (crypto F&G, majors, ETF quotes)
  const fcp = live.fear_crypto_patch;
  if (fcp && typeof fcp === 'object') {
    if (fcp.crypto_fng && Number.isFinite(fcp.crypto_fng.score)) {
      data.fear_greed = data.fear_greed || {};
      data.fear_greed.crypto = { ...(data.fear_greed.crypto || {}), ...fcp.crypto_fng };
    }
    if (data.crypto) {
      for (const [k, p] of Object.entries(fcp.prices || {})) {
        const m = data.crypto.majors?.[k];
        if (m && p && Number.isFinite(p.price)) {
          m.price = p.price;
          if (Number.isFinite(p.change_24h_pct)) m.change_24h_pct = p.change_24h_pct;
          if (Number.isFinite(m.high_52w) && m.high_52w > 0) m.drawdown_pct = roundVal((p.price / m.high_52w - 1) * 100, 1);
        }
      }
      if (Array.isArray(fcp.etf_quotes) && Array.isArray(data.crypto.etfs)) {
        for (const q of fcp.etf_quotes) {
          const e = data.crypto.etfs.find((x) => x.ticker === q.ticker);
          if (e && Number.isFinite(q.price)) Object.assign(e, q);
        }
      }
      if (fcp.eth_btc_ratio && typeof fcp.eth_btc_ratio === 'object' && data.crypto.eth_btc_ratio) {
        Object.assign(data.crypto.eth_btc_ratio, fcp.eth_btc_ratio);
      }
    }
  }

  // 5. Dynamically recalculate bottom_model (checklist, probabilities, SOP awakening) & verified_dip_systems
  recalcBottomModel(data);

  if (live.fetched_at) {
    data.updated_at = live.fetched_at;
  }
  return data;
}

function recalcBottomModel(d) {
  const technicals = d.technicals || {};
  const weekly_emas = d.weekly_emas || {};
  const futures_chips = d.futures_chips || {};
  const macro = d.macro || {};

  const dd30MinVal = technicals.dd30_min_pct ?? technicals.drawdown_pct ?? 0;
  const priceCheap = dd30MinVal <= -20 || (technicals.close ?? 999999) <= (weekly_emas.ema100 ?? 34800) * 1.03;

  const rsi14Now = technicals.rsi14 ?? 50;
  const rsi14Min15 = technicals.rsi14_min15 ?? rsi14Now;
  const rsiWashOk = rsi14Min15 <= 35;

  const twFg = d.fear_greed?.taiwan || {};
  const fgHist15 = (twFg.history_90d || []).slice(-15).map((r) => r.score).filter(Number.isFinite);
  const fgNow = Number.isFinite(twFg.score) ? twFg.score : 50;
  const fgMin15 = fgHist15.length ? roundVal(Math.min(...fgHist15, fgNow), 1) : fgNow;
  const fgWashOk = fgMin15 <= 18;

  const vixNow = macro.vix?.value ?? 15;
  const vixPeak10 = technicals.vix_peak10 ?? vixNow;
  const vixPanicOk = vixPeak10 >= 28;

  const mtxRatio = futures_chips.mtx_retail_ratio ?? 0;
  const retailOk = mtxRatio <= 0;
  const retailOverheated = mtxRatio >= 15;

  const curBias200Tmp = technicals.bias200_pct ?? 0;
  const marginPct = futures_chips.margin_maintenance_pct ?? 165;
  const leverageWashOk = marginPct <= 145 || curBias200Tmp <= -10;

  const leftFactorsPassed = [priceCheap, rsiWashOk, fgWashOk, vixPanicOk, retailOk, leverageWashOk].filter(Boolean).length;

  const sop1Status = leftFactorsPassed >= 4 ? 'pass' : (leftFactorsPassed >= 2 ? 'partial' : 'fail');
  const sop2Status = fgWashOk && vixPanicOk ? 'pass' : (fgWashOk || vixPanicOk || fgMin15 <= 25 ? 'partial' : 'fail');
  const sop3Status = retailOk && leverageWashOk ? 'pass' : (retailOk || leverageWashOk ? 'partial' : 'fail');

  const sopLayers = [
    {
      step: 1,
      title: '位階 × 6 大左側因子',
      status: sop1Status,
      detail: `近30日回撤 ${dd30MinVal}% ｜ 因子 ${leftFactorsPassed}/6`,
      target_page: 'bottom',
    },
    {
      step: 2,
      title: '情緒極值（恐慌貪婪 × VIX）',
      status: sop2Status,
      detail: `F&G 最低 ${fgMin15} ｜ VIX 10日高 ${vixPeak10}`,
      target_page: 'fear',
    },
    {
      step: 3,
      title: '散戶洗淨 × 槓桿出清',
      status: sop3Status,
      detail: `小台 ${mtxRatio >= 0 ? '+' : ''}${mtxRatio}% ｜ 維持率 ${marginPct}%`,
      target_page: 'futures',
    },
  ];

  const sopPassedCount = sopLayers.filter((l) => l.status === 'pass').length;
  const sopWeighted = sopLayers.reduce((acc, l) => acc + (l.status === 'pass' ? 1 : l.status === 'partial' ? 0.5 : 0), 0);
  const sopLevel = sopWeighted >= 2.5 ? 'awake' : (sopWeighted >= 1.5 ? 'warming' : 'sleep');
  const sopStatusText = sopLevel === 'awake'
    ? `🔥 左側大底喚醒（${sopPassedCount}/3 層達標・可分批抄底）`
    : sopLevel === 'warming'
      ? `🟡 左側磨底警戒（${sopPassedCount}/3 層達標・等待極端恐慌）`
      : `🧊 尚未見底（${sopPassedCount}/3 層達標・保留現金等恐慌）`;

  const missingHints = [];
  if (!priceCheap) missingHints.push(`近30日回撤 ${dd30MinVal}%（未達 ≤-20%）`);
  if (!rsiWashOk) missingHints.push(`近15日最低 RSI(14) 為 ${rsi14Min15}（未深洗至 ≤35）`);
  if (!fgWashOk) missingHints.push(`恐慌貪婪最低 ${fgMin15}（未觸及 ≤18 黃金線）`);
  if (!vixPanicOk) missingHints.push(`VIX 10日高 ${vixPeak10}（未飆破 ≥28）`);
  if (!retailOk) missingHints.push(`小台散戶仍偏多 (${mtxRatio >= 0 ? '+' : ''}${mtxRatio}%)`);
  if (!leverageWashOk) missingHints.push(`融資未斷頭 (${marginPct}%) 且未深跌年線 (${curBias200Tmp}%)`);
  const sopSummaryText = missingHints.length === 0
    ? '價格便宜、技術超賣、極度恐慌、VIX 飆升與散戶洗淨六大純左側因子全面到位，進入黃金抄底區！'
    : `距離極端左側抄底尚缺：${missingHints.join('、')}。`;

  let shortBottomProb = 10;
  if (priceCheap) shortBottomProb += 15;
  if (rsiWashOk) shortBottomProb += 15;
  if (fgWashOk) shortBottomProb += 25;
  else if (fgMin15 <= 25) shortBottomProb += 8;
  if (vixPanicOk) shortBottomProb += 15;
  if (retailOk) shortBottomProb += 15;
  else if (retailOverheated) shortBottomProb -= 10;
  shortBottomProb = Math.max(10, Math.min(95, shortBottomProb));

  let majorBottomProb = 10;
  if (priceCheap) majorBottomProb += 15;
  if ((technicals.close ?? 40000) <= (weekly_emas.ema200 ?? 28606) * 1.05) majorBottomProb += 15;
  if (fgWashOk) majorBottomProb += 20;
  if (fgMin15 <= 15) majorBottomProb += 10;
  if (vixPanicOk) majorBottomProb += 10;
  if (retailOk) majorBottomProb += 15;
  else if (retailOverheated) majorBottomProb -= 5;
  if (leverageWashOk) majorBottomProb += 15;
  majorBottomProb = Math.max(10, Math.min(95, majorBottomProb));

  // Long-term Macro + Geopolitical Bottom Probability (6-18M)
  const fed = d.rates?.fed;
  const nextFedM = fed?.meetings?.[0];
  let nextHikeProb = 0;
  if (nextFedM && Array.isArray(fed?.current_range_bps)) {
    const curLow = fed.current_range_bps[0];
    for (const [bk, pv] of Object.entries(nextFedM.probs || {})) {
      if (parseInt(String(bk).split('-')[0], 10) > curLow) nextHikeProb += Number(pv) || 0;
    }
  }
  const us10yV = macro.us10y?.value ?? 5.0;
  const pceV = macro.core_pce?.value ?? 3.4;
  const dxyV = macro.dxy?.value ?? 106;
  const hyV = macro.hy_spread?.value ?? 3.5;
  const goldV = macro.gold?.value ?? 3500;
  const geoHits = (Array.isArray(d.vip_feed) ? d.vip_feed : []).filter((v) => /戰|伊朗|俄烏|關稅|制裁|核|中東|衝突|台海/.test(v.title || '')).length;
  const geoHigh = geoHits >= 2 || goldV >= 3200;

  let longBottomProb = 45;
  if (nextHikeProb >= 50) longBottomProb -= 15;
  else if (nextHikeProb <= 15) longBottomProb += 15;
  if (us10yV >= 4.8) longBottomProb -= 10;
  else if (us10yV <= 4.2) longBottomProb += 12;
  if (pceV >= 3.0) longBottomProb -= 10;
  else if (pceV <= 2.5) longBottomProb += 12;
  if (dxyV >= 105) longBottomProb -= 8;
  else if (dxyV <= 100) longBottomProb += 10;
  if (hyV >= 4.8) longBottomProb += 12;
  if (geoHigh) longBottomProb -= 10;
  else longBottomProb += 8;
  longBottomProb = Math.max(10, Math.min(90, longBottomProb));

  const longReasons = [];
  if (nextHikeProb >= 50) longReasons.push(`Fed 升息機率 ${Math.round(nextHikeProb)}%`);
  if (us10yV >= 4.8) longReasons.push(`美債10Y ${us10yV}%`);
  if (pceV >= 3.0) longReasons.push(`PCE ${pceV}%`);
  if (dxyV >= 105) longReasons.push(`DXY ${dxyV}`);
  if (geoHigh) longReasons.push('地緣/關稅風險偏高');
  const longBottomNote = longReasons.length > 0
    ? `壓抑因子：${longReasons.slice(0, 3).join('・')}`
    : '總經轉寬鬆、地緣風險降溫，有利長線大底成形';

  d.bottom_model = {
    short_bottom_prob: shortBottomProb,
    major_bottom_prob: majorBottomProb,
    long_bottom_prob: longBottomProb,
    long_bottom_note: longBottomNote,
    sop_awakening: {
      level: sopLevel,
      passed_layers: sopPassedCount,
      status_text: sopStatusText,
      summary_text: sopSummaryText,
      layers: sopLayers,
    },
    checklist: [
      { label: '價格位階便宜區 (近30日回撤 ≤ -20% 或近週線EMA100)', current: `回撤 ${dd30MinVal}%`, passed: priceCheap },
      { label: '技術面深洗超賣 (近15日最低 RSI14 ≤ 35)', current: `最低 ${rsi14Min15} (現 ${rsi14Now})`, passed: rsiWashOk },
      { label: '恐慌貪婪極度恐慌 (近15日最低 ≤ 18・22年勝率85.7%)', current: `最低 ${fgMin15} (現 ${fgNow})`, passed: fgWashOk },
      { label: '跨市場美股 VIX 恐慌共振 (近10日最高 ≥ 28)', current: `最高 ${vixPeak10} (現 ${vixNow})`, passed: vixPanicOk },
      { label: '散戶認賠籌碼洗淨 (小台散戶多空比 ≤ 0%)', current: `${mtxRatio >= 0 ? '+' : ''}${mtxRatio}%`, passed: retailOk },
      { label: '槓桿斷頭或深跌年線 (維持率 ≤ 145% 或年線乖離 ≤ -10%)', current: `維持率 ${marginPct}% ｜ 乖離 ${curBias200Tmp}%`, passed: leverageWashOk },
    ],
  };

  // Keep verified_dip_systems in sync with live close / VIX
  if (Array.isArray(d.verified_dip_systems)) {
    const curClose = technicals.close ?? 0;
    const curSma60 = technicals.sma60 ?? 0;
    const curSma200 = technicals.sma200 ?? 0;
    const curBias200 = technicals.bias200_pct ?? (curSma200 ? roundVal(((curClose - curSma200) / curSma200) * 100, 2) : 0);
    const curDd30 = technicals.dd30_min_pct ?? technicals.drawdown_pct ?? 0;
    const curRsi2 = technicals.rsi2 ?? 50;
    const vixNow = macro.vix?.value ?? '--';
    const vixPeak10 = technicals.vix_peak10 ?? (typeof vixNow === 'number' ? vixNow : 0);
    const distTo60 = curClose > 0 && curSma60 > 0 ? roundVal(((curSma60 - curClose) / curClose) * 100, 1) : 0;

    for (const sys of d.verified_dip_systems) {
      if (sys.id === 'dd20_reclaim_60ma' && sys.conditions?.length >= 2) {
        const c1 = curDd30 <= -20.0;
        const c2 = curSma60 > 0 && curClose > curSma60;
        sys.conditions[0].current = `${curDd30}%`;
        sys.conditions[0].passed = c1;
        sys.conditions[1].current = `${fmtInt(curSma60)} (距 ${distTo60 >= 0 ? '+' : ''}${distTo60}%)`;
        sys.conditions[1].passed = c2;
        sys.triggered = c1 && c2;
      } else if (sys.id === 'vix30_bias200' && sys.conditions?.length >= 2) {
        const c1 = curBias200 <= -10.0;
        const c2 = vixPeak10 >= 30.0;
        sys.conditions[0].current = `${curBias200}%`;
        sys.conditions[0].passed = c1;
        sys.conditions[1].current = `最高 ${vixPeak10} (現 ${vixNow})`;
        sys.conditions[1].passed = c2;
        sys.triggered = c1 && c2;
      } else if (sys.id === 'connors_rsi2' && sys.conditions?.length >= 2) {
        const c1 = curSma200 > 0 && curClose > curSma200;
        const c2 = curRsi2 <= 5.0;
        sys.conditions[0].current = `${curBias200 >= 0 ? '+' : ''}${curBias200}%`;
        sys.conditions[0].passed = c1;
        sys.conditions[1].current = `${curRsi2}`;
        sys.conditions[1].passed = c2;
        sys.triggered = c1 && c2;
      }
    }
  }
}

async function fetchLiveOverlay(forceFresh = false) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 9000);
  try {
    const url = forceFresh ? `/api/live?fresh=1&t=${Date.now()}` : '/api/live';
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) return null;
    const json = await res.json();
    return json && json.ok ? json : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function loadData(forceFresh = false) {
  const reloadBtn = document.getElementById('reload-btn');
  if (reloadBtn && forceFresh) {
    reloadBtn.disabled = true;
    reloadBtn.textContent = '同步中...';
  }
  try {
    const res = await fetch(`data/market_data.json?t=${Date.now()}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const baseData = await res.json();
    const liveData = await fetchLiveOverlay(forceFresh);
    RAW_DATA = liveData ? mergeLiveData(baseData, liveData) : baseData;
    renderAll();
  } finally {
    if (reloadBtn && forceFresh) {
      reloadBtn.disabled = false;
      reloadBtn.textContent = '↻ 重新讀取';
    }
  }
}

function bindEvents() {
  const brandLink = document.getElementById('brand-home-link');
  if (brandLink) {
    brandLink.addEventListener('click', (e) => {
      e.preventDefault();
      switchPage('home', true);
    });
  }

  document.querySelectorAll('#primary-nav .primary-pill, #mobile-bottom-nav .mbn-item').forEach((el) => {
    el.addEventListener('click', (e) => {
      e.preventDefault();
      const m = el.dataset.market;
      const target = m === 'tw' ? 'bottom' : m === 'us' ? 'us-chips' : m === 'crypto' ? 'crypto-etf' : 'home';
      switchPage(target, true);
    });
  });

  document.querySelectorAll('#sub-nav .nav-pill').forEach((el) => {
    el.addEventListener('click', (e) => {
      e.preventDefault();
      switchPage(el.dataset.page, true);
    });
  });

  // Bottom probability breakdown tab switching (both cards and tab buttons)
  const setProbTab = (tab) => {
    STATE.probTab = tab || 'short';
    if (RAW_DATA) renderProbChecklist(RAW_DATA);
  };
  document.querySelectorAll('.prob-box[data-prob-tab], #prob-tab-btns .seg-btn').forEach((el) => {
    el.addEventListener('click', () => setProbTab(el.dataset.probTab));
  });

  // Homepage interactive jump cards & summary strip
  document.querySelectorAll('#sec-home .mkt-spark-card[data-jump], #home-summary-strip .hsum-pill[data-jump]').forEach((card) => {
    card.addEventListener('click', () => {
      switchPage(card.dataset.jump, true);
    });
    card.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        switchPage(card.dataset.jump, true);
      }
    });
  });

  // DCA Capital Calculator events
  const dcaInput = document.getElementById('dca-capital-input');
  if (dcaInput) {
    dcaInput.addEventListener('input', () => {
      STATE.dcaCapital = Math.max(10000, Number(dcaInput.value) || 1000000);
      if (RAW_DATA) renderDcaCalculator(RAW_DATA);
    });
  }
  document.querySelectorAll('#dca-preset-btns .seg-btn').forEach((b) => {
    b.addEventListener('click', () => {
      STATE.dcaCapital = Number(b.dataset.cap) || 1000000;
      if (dcaInput) dcaInput.value = STATE.dcaCapital;
      document.querySelectorAll('#dca-preset-btns .seg-btn').forEach((x) => x.classList.toggle('active', x === b));
      if (RAW_DATA) renderDcaCalculator(RAW_DATA);
    });
  });
  document.querySelectorAll('#dca-mode-btns .seg-btn').forEach((b) => {
    b.addEventListener('click', () => {
      STATE.dcaMode = b.dataset.dcamode || 'etf';
      document.querySelectorAll('#dca-mode-btns .seg-btn').forEach((x) => x.classList.toggle('active', x === b));
      if (RAW_DATA) renderDcaCalculator(RAW_DATA);
    });
  });

  // Homepage VIP feed filter pills
  document.querySelectorAll('#vip-filter-btns .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      STATE.vipCat = btn.dataset.vipCat || 'all';
      document.querySelectorAll('#vip-filter-btns .seg-btn').forEach((b) => {
        b.classList.toggle('active', b === btn);
      });
      if (RAW_DATA) renderVipFeed(RAW_DATA);
    });
  });

  // Homepage news filter pills & carousel/strip controls
  document.querySelectorAll('#news-filter-btns .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      STATE.newsCat = btn.dataset.newsCat || 'all';
      STATE.stripPage = 0;
      document.querySelectorAll('#news-filter-btns .seg-btn').forEach((b) => {
        b.classList.toggle('active', b === btn);
      });
      if (RAW_DATA) {
        renderNewsStripPage(RAW_DATA);
        restartNewsTimers();
      }
    });
  });

  const featuredCarousel = document.getElementById('featured-carousel');
  if (featuredCarousel) {
    featuredCarousel.addEventListener('mouseenter', () => { FEATURED_PAUSED = true; });
    featuredCarousel.addEventListener('mouseleave', () => { FEATURED_PAUSED = false; });
  }
  const featuredPrev = document.getElementById('featured-prev');
  const featuredNext = document.getElementById('featured-next');
  if (featuredPrev) {
    featuredPrev.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!RAW_DATA) return;
      STATE.featuredIdx -= 1;
      renderFeaturedSlide(RAW_DATA);
      restartNewsTimers();
    });
  }
  if (featuredNext) {
    featuredNext.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!RAW_DATA) return;
      STATE.featuredIdx += 1;
      renderFeaturedSlide(RAW_DATA);
      restartNewsTimers();
    });
  }

  const stripCard = document.getElementById('news-strip-card');
  if (stripCard) {
    stripCard.addEventListener('mouseenter', () => { STRIP_PAUSED = true; });
    stripCard.addEventListener('mouseleave', () => { STRIP_PAUSED = false; });
  }
  const stripPrev = document.getElementById('strip-prev');
  const stripNext = document.getElementById('strip-next');
  if (stripPrev) {
    stripPrev.addEventListener('click', () => {
      if (!RAW_DATA) return;
      STATE.stripPage -= 1;
      renderNewsStripPage(RAW_DATA);
      restartNewsTimers();
    });
  }
  if (stripNext) {
    stripNext.addEventListener('click', () => {
      if (!RAW_DATA) return;
      STATE.stripPage += 1;
      renderNewsStripPage(RAW_DATA);
      restartNewsTimers();
    });
  }

  window.addEventListener('hashchange', () => {
    const h = window.location.hash.replace('#', '');
    switchPage(h || 'home', false);
  });

  const initHash = window.location.hash.replace('#', '');
  switchPage(initHash || 'home', false);

  const schemeSel = document.getElementById('color-scheme-select');
  if (schemeSel) {
    schemeSel.addEventListener('change', (e) => {
      STATE.scheme = e.target.value;
      document.body.className = STATE.scheme === 'tw' ? 'scheme-tw' : 'scheme-intl';
      renderAll();
    });
  }

  const reloadEl = document.getElementById('reload-btn');
  if (reloadEl) {
    reloadEl.addEventListener('click', () => {
      loadData(true).catch((err) => {
        const db = document.getElementById('data-date-badge');
        if (db) db.textContent = `載入失敗: ${err.message}`;
      });
    });
  }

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

  const chkFutTaiex = document.getElementById('chk-fut-taiex');
  if (chkFutTaiex) {
    chkFutTaiex.addEventListener('change', (e) => {
      STATE.showFutTaiex = e.target.checked;
      if (RAW_DATA) renderFuturesTxChart(RAW_DATA);
    });
  }
  document.querySelectorAll('#fut-mode-btns .seg-btn').forEach((b) => {
    b.addEventListener('click', () => {
      STATE.futMode = b.dataset.mode;
      syncToolbarUI();
      if (RAW_DATA) renderFuturesTxChart(RAW_DATA);
    });
  });
  document.querySelectorAll('#fut-range-btns .seg-btn').forEach((b) => {
    b.addEventListener('click', () => {
      STATE.futRange = Number(b.dataset.range);
      syncToolbarUI();
      if (RAW_DATA) renderFuturesTxChart(RAW_DATA);
    });
  });

  document.querySelectorAll('#macro-range-btns .seg-btn').forEach((b) => {
    b.addEventListener('click', () => {
      STATE.macroRange = b.dataset.mrange;
      syncToolbarUI();
      if (RAW_DATA) renderMacroChart(RAW_DATA);
    });
  });

  document.querySelectorAll('#fg-range-btns .seg-btn').forEach((b) => {
    b.addEventListener('click', () => {
      STATE.fgRange = Number(b.dataset.fgrange) || 0;
      document.querySelectorAll('#fg-range-btns .seg-btn').forEach((x) => x.classList.toggle('active', x === b));
      if (RAW_DATA) drawFearCharts(RAW_DATA);
    });
  });

  document.querySelectorAll('#etf-asset-btns .seg-btn').forEach((b) => {
    b.addEventListener('click', () => {
      STATE.btcEtfAsset = b.dataset.etfasset || 'btc';
      document.querySelectorAll('#etf-asset-btns .seg-btn').forEach((x) => x.classList.toggle('active', x === b));
      if (RAW_DATA) {
        renderCryptoHtml(RAW_DATA);
        drawBtcEtfFlowChart(RAW_DATA);
        drawBtcEtfShareChart(RAW_DATA);
      }
    });
  });

  document.querySelectorAll('#btc-etf-metric-btns .seg-btn').forEach((b) => {
    b.addEventListener('click', () => {
      STATE.btcEtfMetric = b.dataset.etfmetric || 'flow';
      document.querySelectorAll('#btc-etf-metric-btns .seg-btn').forEach((x) => x.classList.toggle('active', x === b));
      if (RAW_DATA) drawBtcEtfFlowChart(RAW_DATA);
    });
  });

  const etfRangeSel = document.getElementById('btc-etf-range-select');
  if (etfRangeSel) {
    etfRangeSel.addEventListener('change', (e) => {
      STATE.btcEtfRange = e.target.value || 'all';
      if (RAW_DATA) drawBtcEtfFlowChart(RAW_DATA);
    });
  }

  document.querySelectorAll('#crypto-btc-range-btns .seg-btn').forEach((b) => {
    b.addEventListener('click', () => {
      STATE.btcHistRange = b.dataset.btcrange || 'ALL';
      document.querySelectorAll('#crypto-btc-range-btns .seg-btn').forEach((x) => x.classList.toggle('active', x === b));
      if (RAW_DATA) drawCryptoBtcChart(RAW_DATA);
    });
  });

  document.querySelectorAll('#cs-range-btns .seg-btn').forEach((b) => {
    b.addEventListener('click', () => {
      STATE.csRange = b.dataset.csrange || 'ALL';
      document.querySelectorAll('#cs-range-btns .seg-btn').forEach((x) => x.classList.toggle('active', x === b));
      if (RAW_DATA) drawCryptoScoreCharts(RAW_DATA);
    });
  });

  document.querySelectorAll('#uc-cot-btns .seg-btn').forEach((b) => {
    b.addEventListener('click', () => {
      STATE.usCotSym = b.dataset.cot || 'spx';
      document.querySelectorAll('#uc-cot-btns .seg-btn').forEach((x) => x.classList.toggle('active', x === b));
      if (RAW_DATA) drawUsCotChart(RAW_DATA);
    });
  });

  document.querySelectorAll('#uc-dix-btns .seg-btn').forEach((b) => {
    b.addEventListener('click', () => {
      STATE.usDixMode = b.dataset.dixmode || 'dix';
      document.querySelectorAll('#uc-dix-btns .seg-btn').forEach((x) => x.classList.toggle('active', x === b));
      if (RAW_DATA) drawUsDixChart(RAW_DATA);
    });
  });

  const chkCcLog = document.getElementById('chk-cc-log');
  if (chkCcLog) {
    chkCcLog.addEventListener('change', (e) => {
      STATE.ccLog = e.target.checked;
      if (RAW_DATA) drawCryptoCycleChart(RAW_DATA);
    });
  }

  document.querySelectorAll('#us-cal-cat-btns .seg-btn').forEach((b) => {
    b.addEventListener('click', () => {
      STATE.usCalCat = b.dataset.calcat || 'all';
      document.querySelectorAll('#us-cal-cat-btns .seg-btn').forEach((x) => x.classList.toggle('active', x === b));
      if (RAW_DATA) renderUsCalendar(RAW_DATA);
    });
  });
  const chkCalUp = document.getElementById('chk-cal-upcoming');
  if (chkCalUp) {
    chkCalUp.addEventListener('change', (e) => {
      STATE.usCalUpcoming = e.target.checked;
      if (RAW_DATA) renderUsCalendar(RAW_DATA);
    });
  }

  document.querySelectorAll('#fed-sidebar .fed-nav-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      switchFedTab(btn.dataset.fedtab);
    });
  });

  document.querySelectorAll('#fed-downloads-grid [data-dl]').forEach((btn) => {
    btn.addEventListener('click', () => {
      downloadFedCsv(btn.dataset.dl);
    });
  });

  // ---- TradingView-style Y-axis / X-axis drag & wheel scaling + 2D pan ----
  function getAxisExtent(idx) {
    if (yBounds[idx]) return [...yBounds[idx]];
    try {
      const ext = INST_CHART?.getModel()?.getComponent('yAxis', idx)?.axis?.scale?.getExtent();
      if (ext && Number.isFinite(ext[0]) && Number.isFinite(ext[1]) && ext[1] > ext[0]) return [ext[0], ext[1]];
    } catch {}
    return idx === 1 ? [10000, 50000] : [-3000, 3000];
  }

  function applyYBounds() {
    if (!INST_CHART) return;
    INST_CHART.setOption({
      yAxis: [
        yBounds[0] ? { min: yBounds[0][0], max: yBounds[0][1] } : { min: null, max: null },
        yBounds[1] ? { min: yBounds[1][0], max: yBounds[1][1] } : { min: null, max: null },
        yBounds[2] ? { min: yBounds[2][0], max: yBounds[2][1] } : { min: null, max: null },
      ],
    });
    syncAxisUi();
  }

  function scaleExtent(ext, factor, isLog) {
    if (isLog) {
      const a = Math.log(Math.max(ext[0], 100));
      const b = Math.log(Math.max(ext[1], 101));
      const mid = (a + b) / 2;
      const half = Math.max(0.02, ((b - a) / 2) * factor);
      return [Math.max(100, Math.exp(mid - half)), Math.exp(mid + half)];
    }
    const mid = (ext[0] + ext[1]) / 2;
    const half = Math.max(1, ((ext[1] - ext[0]) / 2) * factor);
    return [mid - half, mid + half];
  }

  function panExtent(ext, dy, plotH, isLog) {
    const ratio = dy / Math.max(plotH, 100);
    if (isLog) {
      const a = Math.log(Math.max(ext[0], 100));
      const b = Math.log(Math.max(ext[1], 101));
      const d = (b - a) * ratio;
      return [Math.max(100, Math.exp(a + d)), Math.exp(b + d)];
    }
    const d = (ext[1] - ext[0]) * ratio;
    return [ext[0] + d, ext[1] + d];
  }

  function bindYAxisControl(el, idx) {
    let drag = null;
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    el.addEventListener('pointerdown', (e) => {
      if ((e.button !== 0 && e.button !== 2) || !INST_CHART) return;
      e.preventDefault();
      el.setPointerCapture(e.pointerId);
      el.classList.add('dragging');
      drag = {
        y0: e.clientY,
        ext0: getAxisExtent(0),
        ext1: STATE.showTaiex ? getAxisExtent(1) : null,
        ext2: STATE.showCum ? getAxisExtent(2) : null,
        syncAll: idx === 1,
        pan: e.shiftKey || e.button === 2,
        h: el.clientHeight,
      };
    });
    el.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const dy = e.clientY - drag.y0;
      const factor = Math.exp(dy * 0.006);
      if (drag.syncAll) {
        if (drag.pan) {
          yBounds[0] = panExtent(drag.ext0, dy, drag.h, false);
          if (drag.ext1) yBounds[1] = panExtent(drag.ext1, dy, drag.h, STATE.logScale);
          if (drag.ext2) yBounds[2] = panExtent(drag.ext2, dy, drag.h, false);
        } else {
          yBounds[0] = scaleExtent(drag.ext0, factor, false);
          if (drag.ext1) yBounds[1] = scaleExtent(drag.ext1, factor, STATE.logScale);
          if (drag.ext2) yBounds[2] = scaleExtent(drag.ext2, factor, false);
        }
      } else {
        yBounds[0] = drag.pan ? panExtent(drag.ext0, dy, drag.h, false) : scaleExtent(drag.ext0, factor, false);
      }
      applyYBounds();
    });
    const endDrag = () => { drag = null; el.classList.remove('dragging'); };
    el.addEventListener('pointerup', endDrag);
    el.addEventListener('pointercancel', endDrag);
    el.addEventListener('wheel', (e) => {
      e.preventDefault();
      const factor = Math.exp(e.deltaY * 0.0012);
      if (idx === 1) {
        yBounds[0] = scaleExtent(getAxisExtent(0), factor, false);
        if (STATE.showTaiex) yBounds[1] = scaleExtent(getAxisExtent(1), factor, STATE.logScale);
        if (STATE.showCum) yBounds[2] = scaleExtent(getAxisExtent(2), factor, false);
      } else {
        yBounds[0] = scaleExtent(getAxisExtent(0), factor, false);
      }
      applyYBounds();
    }, { passive: false });
    el.addEventListener('dblclick', () => {
      yBounds = [null, null, null];
      applyYBounds();
    });
  }
  bindYAxisControl(document.getElementById('yAxisLeft'), 0);
  bindYAxisControl(document.getElementById('yAxisRight'), 1);

  const xAxisDragEl = document.getElementById('xAxisDrag');
  let xDrag = null;
  xAxisDragEl.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !INST_CHART) return;
    e.preventDefault();
    xAxisDragEl.setPointerCapture(e.pointerId);
    xAxisDragEl.classList.add('dragging');
    const dz = INST_CHART.getOption()?.dataZoom?.[0] || { start: 0, end: 100 };
    xDrag = { x0: e.clientX, start0: dz.start ?? 0, end0: dz.end ?? 100 };
  });
  xAxisDragEl.addEventListener('pointermove', (e) => {
    if (!xDrag || !INST_CHART) return;
    const dx = e.clientX - xDrag.x0;
    const factor = Math.exp(-dx * 0.004);
    const mid = (xDrag.start0 + xDrag.end0) / 2;
    const minSpan = (8 / Math.max(1, CHART_ROWS.length)) * 100;
    const half = Math.max(minSpan / 2, Math.min(50, ((xDrag.end0 - xDrag.start0) / 2) * factor));
    let s = mid - half, en = mid + half;
    if (s < 0) { en -= s; s = 0; }
    if (en > 100) { s = Math.max(0, s - (en - 100)); en = 100; }
    INST_CHART.dispatchAction({ type: 'dataZoom', start: s, end: en });
  });
  const endXDrag = () => { xDrag = null; xAxisDragEl.classList.remove('dragging'); };
  xAxisDragEl.addEventListener('pointerup', endXDrag);
  xAxisDragEl.addEventListener('pointercancel', endXDrag);
  xAxisDragEl.addEventListener('dblclick', () => {
    if (INST_CHART) INST_CHART.dispatchAction({ type: 'dataZoom', ...getRangeZoom(CHART_ROWS) });
  });

  // Main plot 2D pan + Double-click Reset
  const chartEl = document.getElementById('inst-chart');
  const resetViewBtn = document.getElementById('btnResetView');

  function resetInstView() {
    yBounds = [null, null, null];
    applyYBounds();
    if (INST_CHART) INST_CHART.dispatchAction({ type: 'dataZoom', ...getRangeZoom(CHART_ROWS) });
  }
  if (resetViewBtn) resetViewBtn.addEventListener('click', resetInstView);

  let chartPan = null;
  chartEl.addEventListener('dblclick', () => resetInstView());
  chartEl.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !INST_CHART) return;
    const rect = chartEl.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    if (x < 70 || x > rect.width - 82 || y < 40 || y > rect.height - 80) return;

    chartPan = {
      x0: e.clientX,
      y0: e.clientY,
      active: !!(yBounds[0] || yBounds[1] || yBounds[2]),
      ext0: getAxisExtent(0),
      ext1: STATE.showTaiex ? getAxisExtent(1) : null,
      ext2: STATE.showCum ? getAxisExtent(2) : null,
      h: rect.height - 120,
    };
  });
  window.addEventListener('pointermove', (e) => {
    if (!chartPan) return;
    const dx = e.clientX - chartPan.x0;
    const dy = e.clientY - chartPan.y0;
    if (!chartPan.active) {
      if (Math.abs(dy) < 28 || Math.abs(dy) < Math.abs(dx) * 1.35) return;
      chartPan.active = true;
      chartPan.y0 = e.clientY;
      chartPan.ext0 = getAxisExtent(0);
      chartPan.ext1 = STATE.showTaiex ? getAxisExtent(1) : null;
      chartPan.ext2 = STATE.showCum ? getAxisExtent(2) : null;
      return;
    }
    const moveY = e.clientY - chartPan.y0;
    if (Math.abs(moveY) < 2) return;
    yBounds[0] = panExtent(chartPan.ext0, moveY, chartPan.h, false);
    if (chartPan.ext1) yBounds[1] = panExtent(chartPan.ext1, moveY, chartPan.h, STATE.logScale);
    if (chartPan.ext2) yBounds[2] = panExtent(chartPan.ext2, moveY, chartPan.h, false);
    applyYBounds();
  });
  window.addEventListener('pointerup', () => { chartPan = null; });
  window.addEventListener('pointercancel', () => { chartPan = null; });

  // TradingView-style Keyboard Shortcuts when on #institutional
  window.addEventListener('keydown', (e) => {
    if (STATE.page !== 'institutional' || !INST_CHART) return;
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
    const dz = INST_CHART.getOption()?.dataZoom?.[0] || { start: 0, end: 100 };
    const span = Math.max(2, (dz.end ?? 100) - (dz.start ?? 0));
    if (e.key === 'ArrowLeft') {
      const step = Math.max(1, span * 0.12);
      const ns = Math.max(0, (dz.start ?? 0) - step);
      INST_CHART.dispatchAction({ type: 'dataZoom', start: ns, end: ns + span });
    } else if (e.key === 'ArrowRight') {
      const step = Math.max(1, span * 0.12);
      const ne = Math.min(100, (dz.end ?? 100) + step);
      INST_CHART.dispatchAction({ type: 'dataZoom', start: ne - span, end: ne });
    } else if (e.key === '+' || e.key === '=') {
      const mid = ((dz.start ?? 0) + (dz.end ?? 100)) / 2;
      const nh = Math.max(1, (span / 2) * 0.78);
      INST_CHART.dispatchAction({ type: 'dataZoom', start: Math.max(0, mid - nh), end: Math.min(100, mid + nh) });
    } else if (e.key === '-') {
      const mid = ((dz.start ?? 0) + (dz.end ?? 100)) / 2;
      const nh = Math.min(50, (span / 2) * 1.28);
      INST_CHART.dispatchAction({ type: 'dataZoom', start: Math.max(0, mid - nh), end: Math.min(100, mid + nh) });
    } else if (e.key === 'r' || e.key === 'R') {
      resetInstView();
    }
  });

  document.getElementById('btnAuto').addEventListener('click', () => {
    yBounds = [null, null, null];
    applyYBounds();
  });
  document.getElementById('btnLog').addEventListener('click', () => {
    STATE.logScale = !STATE.logScale;
    yBounds[1] = null;
    if (RAW_DATA) renderInstChart(RAW_DATA, true);
    syncAxisUi();
  });

  const card = document.querySelector('.chart-card');
  const fsBtn = document.getElementById('btn-fullscreen');
  let isFs = false;
  async function applyFs(on) {
    isFs = on;
    card.classList.toggle('fullscreen', on);
    fsBtn.textContent = on ? '✕ 退出全螢幕' : '⛶ 全螢幕';
    if (on) {
      try { await card.requestFullscreen?.(); } catch {}
    } else if (document.fullscreenElement) {
      try { await document.exitFullscreen?.(); } catch {}
    }
    setTimeout(() => INST_CHART && INST_CHART.resize(), 80);
  }
  fsBtn.addEventListener('click', () => applyFs(!isFs));
  document.addEventListener('fullscreenchange', () => {
    if (!document.fullscreenElement && isFs) applyFs(false);
    else if (document.fullscreenElement === card) applyFs(true);
  });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isFs && !document.fullscreenElement) applyFs(false);
  });
}

bindEvents();
loadData().catch((err) => {
  const db = document.getElementById('data-date-badge');
  if (db) db.textContent = `載入失敗: ${err.message}`;
  console.error('loadData failed:', err);
});


/* =====================================================================
   v12: Fear & Greed + Crypto modules
   ===================================================================== */
const FG_ZONES = [
  { max: 20, label: '極度恐慌', color: '#dc2626' },
  { max: 40, label: '恐慌', color: '#fb923c' },
  { max: 60, label: '中立', color: '#94a3b8' },
  { max: 80, label: '貪婪', color: '#84cc16' },
  { max: 100.01, label: '極度貪婪', color: '#22c55e' },
];
const FC_CHARTS = {};

function fgZone(score) {
  const s = Number.isFinite(score) ? score : 50;
  return FG_ZONES.find((z) => s < z.max) || FG_ZONES[FG_ZONES.length - 1];
}

function fcChart(id) {
  const el = document.getElementById(id);
  if (!el || typeof echarts === 'undefined') return null;
  let ch = FC_CHARTS[id];
  if (ch && ch.getDom() !== el) { ch.dispose(); ch = null; }
  if (!ch) { ch = echarts.init(el); FC_CHARTS[id] = ch; }
  return ch;
}

function resizeFearCryptoCharts() {
  Object.values(FC_CHARTS).forEach((c) => c && c.resize());
}
window.addEventListener('resize', resizeFearCryptoCharts);

function fgGaugeOption(score, label) {
  const s = Number.isFinite(score) ? score : 0;
  const zone = fgZone(s);
  let acc = 0;
  const stops = FG_ZONES.map((z) => {
    const e = Math.min(z.max, 100) / 100;
    acc = e;
    return [e, z.color];
  });
  return {
    animationDuration: 600,
    series: [{
      type: 'gauge', startAngle: 190, endAngle: -10, min: 0, max: 100, radius: '92%', center: ['50%', '66%'],
      axisLine: { lineStyle: { width: 16, color: stops } },
      pointer: { length: '58%', width: 5, itemStyle: { color: '#f5c451' } },
      anchor: { show: true, size: 10, itemStyle: { color: '#f5c451' } },
      axisTick: { show: false },
      splitLine: { length: 8, lineStyle: { color: '#0b0e14', width: 2 } },
      axisLabel: { distance: 22, color: '#8b97ad', fontSize: 10, formatter: (v) => (v % 25 === 0 ? v : '') },
      title: { show: true, offsetCenter: [0, '30%'], color: zone.color, fontSize: 15, fontWeight: 700 },
      detail: { valueAnimation: true, offsetCenter: [0, '58%'], fontSize: 34, fontWeight: 700, fontFamily: 'JetBrains Mono, monospace', color: '#fff', formatter: (v) => Math.round(v) },
      data: [{ value: s, name: label || zone.label }],
    }],
  };
}

function drawGauge(id, score, label) {
  const ch = fcChart(id);
  if (!ch) return;
  if (!Number.isFinite(score)) { ch.clear(); return; }
  ch.setOption(fgGaugeOption(score, label), true);
}

function numOrNull(v) {
  const n = typeof v === 'string' ? parseFloat(v) : v;
  return Number.isFinite(n) ? n : null;
}

function cryptoMajors(c) {
  let m = c?.majors;
  let arr = [];
  if (Array.isArray(m)) arr = m;
  else if (m && typeof m === 'object') arr = Object.entries(m).map(([k, v]) => ({ symbol: k, ...v }));
  else arr = ['BTC', 'ETH', 'SOL'].map((k) => (c?.[k] ? { symbol: k, ...c[k] } : null)).filter(Boolean);
  return arr.map((x) => ({ ...x, sym: String(x.symbol || x.ticker || '').replace(/-USD.*/, '') }));
}

function cryptoEtfs(c) {
  let e = c?.spot_etfs || c?.etfs || c?.us_spot_etfs || c?.etf;
  if (e && !Array.isArray(e) && typeof e === 'object') e = Object.entries(e).map(([k, v]) => ({ ticker: k, ...v }));
  return Array.isArray(e) ? e : [];
}

function fmtUsd(v, d) {
  if (!Number.isFinite(v)) return '--';
  const dd = d ?? (v >= 1000 ? 0 : v >= 10 ? 2 : 4);
  return '$' + v.toLocaleString('en-US', { minimumFractionDigits: dd, maximumFractionDigits: dd });
}

function ratingColor(r) {
  const s = String(r || '');
  if (s.includes('強力買')) return '#22c55e';
  if (s.includes('買')) return '#84cc16';
  if (s.includes('強力賣')) return '#dc2626';
  if (s.includes('賣')) return '#fb923c';
  return '#94a3b8';
}

function cryptoMarqueeItems(d) {
  const btc = cryptoMajors(d?.crypto).find((x) => x.sym === 'BTC');
  if (!btc || !Number.isFinite(numOrNull(btc.price))) return [];
  const chg = numOrNull(btc.change_24h_pct);
  return [{
    name: 'BTC 比特幣',
    val: fmtUsd(btc.price, 0),
    chg: chg !== null ? `${chg >= 0 ? '+' : ''}${chg.toFixed(2)}%` : null,
    cls: valClass(chg),
    jump: 'crypto-etf',
  }];
}

function renderFearCrypto(d) {
  if (!d) return;
  renderFearHtml(d);
  renderCryptoHtml(d);
  renderCryptoDerivHtml(d);
  if (STATE.page === 'fear' || STATE.page === 'crypto-etf' || STATE.page === 'crypto-deriv' || STATE.page === 'crypto-score') {
    requestAnimationFrame(() => renderFearCryptoCharts(d, STATE.page));
  }
}

function renderFearCryptoCharts(d, page) {
  if (page === 'fear') drawFearCharts(d);
  if (page === 'crypto-etf') {
    drawBtcEtfFlowChart(d);
    drawBtcEtfShareChart(d);
    drawCryptoBtcChart(d);
  }
  if (page === 'crypto-deriv') drawCryptoDerivCharts(d);
  if (page === 'crypto-score') drawCryptoScoreCharts(d);
}

/* ---------- #fear ---------- */
function renderFearHtml(d) {
  const fg = d.fear_greed || {};
  const tw = fg.taiwan || {};
  const us = fg.us || {};
  const cr = fg.crypto || {};
  const badge = document.getElementById('fear-badge');
  if (badge) {
    const z = fgZone(tw.score);
    badge.textContent = Number.isFinite(tw.score) ? `台股 ${Math.round(tw.score)}・${tw.label || z.label}` : '資料更新中';
  }
  const foot = (id, html) => { const el = document.getElementById(id); if (el) el.innerHTML = html; };
  foot('fg-foot-tw', Number.isFinite(tw.score) ? `5 大因子加權：動能・RSI・選擇權 P/C・散戶反向・VIX/外資` : '資料更新中');
  const usBits = [];
  if (Number.isFinite(numOrNull(us.vix))) usBits.push(`VIX ${Number(us.vix).toFixed(1)}`);
  if (Number.isFinite(numOrNull(us.hy_spread))) usBits.push(`高收益債利差 ${Number(us.hy_spread).toFixed(2)}%`);
  foot('fg-foot-us', usBits.length ? usBits.join('・') : '以 VIX／信用利差／美債／費半推估');
  foot('fg-foot-crypto', cr.updated ? `alternative.me 官方指數・${escapeHtml(String(cr.updated).slice(0, 10))}` : 'alternative.me 官方指數');

  const list = document.getElementById('fg-factors');
  if (list) {
    const fs = Array.isArray(tw.factors) ? tw.factors : [];
    list.innerHTML = fs.length ? fs.map((f) => {
      const sc = numOrNull(f.score);
      const z = fgZone(sc);
      return `<div class="fg-factor">
        <div class="fg-factor-name">${escapeHtml(f.title || f.name || '')}</div>
        <div class="fg-factor-bar"><i style="width:${Math.max(2, Math.min(100, sc ?? 0))}%;background:${z.color}"></i></div>
        <div class="fg-factor-score" style="color:${z.color}">${sc !== null ? Math.round(sc) : '--'}</div>
        <div class="fg-factor-note">${f.value !== undefined && f.value !== null ? `<span class="mono">${escapeHtml(String(f.value))}</span>　` : ''}${escapeHtml(f.note || '')}</div>
      </div>`;
    }).join('') : '<div class="card-note">資料更新中，請稍後重新讀取。</div>';
  }
}

function drawFearCharts(d) {
  const fg = d.fear_greed || {};
  drawGauge('fg-gauge-tw', numOrNull(fg.taiwan?.score), fg.taiwan?.label);
  drawGauge('fg-gauge-us', numOrNull(fg.us?.score), fg.us?.label);
  drawGauge('fg-gauge-crypto', numOrNull(fg.crypto?.score), fg.crypto?.label ? fgZone(fg.crypto.score).label : null);

  const fullHist = Array.isArray(fg.taiwan?.history_all) && fg.taiwan.history_all.length
    ? fg.taiwan.history_all
    : (fg.taiwan?.history_90d || []);
  const hist = STATE.fgRange > 0 ? fullHist.slice(-STATE.fgRange) : fullHist;
  const metaEl = document.getElementById('fg-hist-meta');
  if (metaEl && hist.length > 0) {
    metaEl.textContent = `${hist[0].date} ~ ${hist[hist.length - 1].date}（共 ${hist.length.toLocaleString('en-US')} 個交易日｜左軸：指數 ／ 右軸：加權指數）`;
  }
  const ch = fcChart('fg-history-chart');
  if (!ch) return;
  if (!hist.length) { ch.clear(); return; }
  const dates = hist.map((r) => r.date);
  ch.setOption({
    animation: false,
    backgroundColor: 'transparent',
    textStyle: { color: '#8b97ad' },
    legend: { top: 0, textStyle: { color: '#c9d2e3' }, data: ['恐慌貪婪指數', '加權指數'] },
    tooltip: { trigger: 'axis', backgroundColor: '#121722', borderColor: '#222b3d', textStyle: { color: '#e8edf5' } },
    grid: { left: 48, right: 64, top: 40, bottom: 56 },
    dataZoom: [{ type: 'inside' }, { type: 'slider', height: 18, bottom: 8, borderColor: '#222b3d', textStyle: { color: '#8b97ad' } }],
    xAxis: { type: 'category', data: dates, axisLine: { lineStyle: { color: '#222b3d' } }, axisLabel: { color: '#8b97ad' } },
    yAxis: [
      { type: 'value', min: 0, max: 100, splitLine: { lineStyle: { color: '#1b2333' } }, axisLabel: { color: '#8b97ad' } },
      { type: 'value', scale: true, splitLine: { show: false }, axisLabel: { color: '#8b97ad' } },
    ],
    series: [
      {
        name: '恐慌貪婪指數', type: 'line', data: hist.map((r) => r.score), smooth: hist.length <= 300, showSymbol: false,
        lineStyle: { color: '#f5c451', width: hist.length > 800 ? 1.4 : 2 },
        areaStyle: { color: 'rgba(245,196,81,0.10)' },
        markLine: { silent: true, symbol: 'none', label: { position: 'insideStartTop', color: '#8b97ad', fontSize: 10, formatter: '{c}' }, lineStyle: { type: 'dashed', color: '#364561' },
          data: [{ yAxis: 20 }, { yAxis: 40 }, { yAxis: 60 }, { yAxis: 80 }] },
      },
      { name: '加權指數', type: 'line', yAxisIndex: 1, data: hist.map((r) => r.taiex), showSymbol: false, lineStyle: { color: '#38bdf8', width: 1.5 } },
    ],
  }, true);
}

/* ---------- #crypto ---------- */
function renderCryptoHtml(d) {
  const c = d.crypto || {};
  const majors = cryptoMajors(c);
  const cb = document.getElementById('crypto-badge');
  const btc = majors.find((x) => x.sym === 'BTC');
  if (cb) cb.textContent = btc && Number.isFinite(numOrNull(btc.price)) ? `BTC ${fmtUsd(numOrNull(btc.price), 0)}` : '資料更新中';
  const csb = document.getElementById('crypto-score-badge');
  if (csb) {
    const s = numOrNull(d.fear_greed?.crypto?.score);
    csb.textContent = s !== null ? `恐慌貪婪 ${Math.round(s)}・${fgZone(s).label}` : '資料更新中';
  }

  const mg = document.getElementById('crypto-majors');
  if (mg) {
    mg.innerHTML = majors.length ? majors.map((m) => {
      const p = numOrNull(m.price), ch = numOrNull(m.change_24h_pct), dd = numOrNull(m.drawdown_pct), bm = numOrNull(m.bmsb_diff_pct);
      const rc = ratingColor(m.tech_rating);
      const sg = (v, dg = 2) => (v === null ? '--' : `${v >= 0 ? '+' : ''}${v.toFixed(dg)}%`);
      return `<div class="crypto-major">
        <div class="crypto-major-head"><span class="crypto-major-sym">${escapeHtml(m.sym)}</span><span class="rating-badge" style="color:${rc}">${escapeHtml(m.tech_rating || '--')}</span></div>
        <div class="crypto-major-price">${fmtUsd(p)}</div>
        <div class="crypto-major-row"><span>24H 漲跌</span><b class="${valClass(ch)}">${sg(ch)}</b></div>
        <div class="crypto-major-row"><span>距 52 週高點回檔</span><b class="${valClass(dd)}">${dd === null ? '--' : dd.toFixed(1) + '%'}</b></div>
        <div class="crypto-major-row"><span>週線 BMSB 乖離 (20W SMA / 21W EMA)</span><b class="${valClass(bm)}">${sg(bm)}</b></div>
        <div class="crypto-major-row"><span>技術評分</span><b>${Number.isFinite(numOrNull(m.tech_score)) ? Math.round(m.tech_score) + ' / 100' : '--'}</b></div>
      </div>`;
    }).join('') : '<div class="card"><div class="card-note">加密貨幣資料更新中，請稍後重新讀取。</div></div>';
  }

  // CoinGlass-style Spot ETF KPIs & Full Table (supports BTC / ETH switch)
  const isEthEtf = STATE.btcEtfAsset === 'eth';
  const fl = isEthEtf ? c.eth_etf_flows : c.btc_etf_flows;
  const assetZh = isEthEtf ? '以太幣' : '比特幣';
  const assetCode = isEthEtf ? 'ETH' : 'BTC';
  const titleEl = document.getElementById('etf-flow-chart-title');
  if (titleEl) titleEl.textContent = `${assetZh}現貨ETF淨流入流出 (USD)`;
  const listTitleEl = document.getElementById('etf-list-table-title');
  if (listTitleEl) listTitleEl.textContent = `美國${assetZh}現貨 ETF 完整清單 (${fl?.spot_list?.length || 0} 檔)`;
  const aumLbl = document.getElementById('etf-kpi-aum-label');
  if (aumLbl) aumLbl.textContent = `美國 ${assetCode} 現貨 ETF 總資產 (AUM)`;
  if (fl) {
    const fmtM = (v) => (Number.isFinite(v) ? `${v >= 0 ? '+' : '-'}$${Math.abs(v).toLocaleString('en-US', { maximumFractionDigits: 1 })}M` : '--');
    const dayEl = document.getElementById('etf-kpi-day');
    const daySub = document.getElementById('etf-kpi-day-sub');
    if (dayEl) {
      dayEl.textContent = fmtM(fl.latest_netflow_m);
      dayEl.className = `v mono ${valClass(fl.latest_netflow_m)}`;
    }
    if (daySub) daySub.textContent = fl.latest_date ? `資料日期：${fl.latest_date}` : '';
    const d5El = document.getElementById('etf-kpi-5d');
    const d30El = document.getElementById('etf-kpi-30d');
    if (d5El) {
      d5El.textContent = fmtM(fl.sum_5d_m);
      d5El.className = `v mono ${valClass(fl.sum_5d_m)}`;
    }
    if (d30El) d30El.textContent = `近 30 日：${fmtM(fl.sum_30d_m)}`;
    const cumEl = document.getElementById('etf-kpi-cum');
    if (cumEl) {
      cumEl.textContent = Number.isFinite(fl.cum_netflow_b) ? `${fl.cum_netflow_b >= 0 ? '+' : '-'}$${Math.abs(fl.cum_netflow_b).toFixed(2)}B` : '--';
      cumEl.className = `v mono ${valClass(fl.cum_netflow_b)}`;
    }
    const aumEl = document.getElementById('etf-kpi-aum');
    const ibitEl = document.getElementById('etf-kpi-ibit');
    if (aumEl) aumEl.textContent = Number.isFinite(fl.total_aum_b) ? `$${fl.total_aum_b.toFixed(2)}B` : '--';
    const topTk = fl.top_ticker || (isEthEtf ? 'ETHA' : 'IBIT');
    if (ibitEl) ibitEl.textContent = Number.isFinite(fl.ibit_share_pct) ? `貝萊德 ${topTk} 市佔率：${fl.ibit_share_pct}%` : '';

    const fullTb = document.querySelector('#btc-spot-etf-full-table tbody');
    if (fullTb) {
      const sl = Array.isArray(fl.spot_list) ? fl.spot_list : [];
      fullTb.innerHTML = sl.length ? sl.map((x) => {
        const prem = numOrNull(x.premium_pct);
        const sh = numOrNull(x.share_pct) ?? 0;
        return `<tr>
          <td><b>${escapeHtml(x.ticker)}</b><div class="card-note">${escapeHtml(x.name || '')}</div></td>
          <td class="mono">$${Number(x.aum_m || 0).toLocaleString('en-US', { maximumFractionDigits: 1 })}M</td>
          <td><div class="etf-share-cell"><div class="etf-share-bar"><i style="width:${Math.min(100, sh)}%"></i></div><span class="mono">${x.share_pct != null ? x.share_pct.toFixed(1) + '%' : '--'}</span></div></td>
          <td class="mono">${x.price != null ? '$' + x.price.toFixed(2) : '--'}</td>
          <td class="mono ${valClass(prem)}">${prem != null ? (prem >= 0 ? '+' : '') + prem.toFixed(2) + '%' : '--'}</td>
          <td class="mono">${x.vol_m != null ? '$' + x.vol_m.toLocaleString('en-US', { maximumFractionDigits: 1 }) + 'M' : '--'}</td>
          <td class="mono">${x.fee_pct != null ? x.fee_pct.toFixed(2) + '%' : '--'}</td>
        </tr>`;
      }).join('') : '<tr><td colspan="7">資料更新中</td></tr>';
    }
  }

  const tb = document.querySelector('#crypto-etf-table tbody');
  if (tb) {
    const etfs = cryptoEtfs(c);
    const pc = (v) => { const n = numOrNull(v); return n === null ? '<td>--</td>' : `<td class="${valClass(n)}">${n >= 0 ? '+' : ''}${n.toFixed(2)}%</td>`; };
    tb.innerHTML = etfs.length ? etfs.map((e) => {
      const vol = numOrNull(e.volume), dv = numOrNull(e.dollar_vol_m), p = numOrNull(e.price);
      return `<tr><td><b>${escapeHtml(e.ticker || '')}</b><div class="card-note">${escapeHtml(e.name || '')}</div></td><td>${escapeHtml(e.asset || '')}</td>
        <td class="mono">${p === null ? '--' : '$' + p.toFixed(2)}</td>${pc(e.change_1d_pct)}${pc(e.change_5d_pct)}${pc(e.change_20d_pct)}
        <td class="mono">${vol === null ? '--' : fmtInt(vol)}</td><td class="mono">${dv === null ? '--' : dv.toLocaleString('en-US', { maximumFractionDigits: 1 })}</td></tr>`;
    }).join('') : '<tr><td colspan="8">資料更新中</td></tr>';
  }

  const mc = document.getElementById('crypto-macro-cards');
  if (mc) {
    const er = c.eth_btc_ratio;
    const erv = numOrNull(typeof er === 'object' && er ? (er.ratio ?? er.value ?? er.current) : er);
    const ert = er && typeof er === 'object' ? numOrNull(er.trend_20d_pct ?? er.change_20d_pct) : null;
    const fr = c.funding_rates || {};
    const frOf = (k) => {
      const v = fr?.[k] ?? fr?.[k + 'USDT'] ?? fr?.[k.toLowerCase()];
      if (v === null || v === undefined) return null;
      const raw = typeof v === 'object' ? (v.rate_pct ?? v.funding_rate_pct ?? v.lastFundingRate ?? v.rate ?? v.funding_rate) : v;
      const n = numOrNull(raw);
      if (n === null) return null;
      return typeof v === 'object' && (v.rate_pct !== undefined || v.funding_rate_pct !== undefined) ? n : (Math.abs(n) < 0.05 ? n * 100 : n);
    };
    const frCard = (k) => {
      const v = frOf(k);
      const note = v === null ? '交易所資料暫不可用（可能地區限制）' : v > 0.03 ? '多頭槓桿偏擁擠，留意回檔' : v < 0 ? '空頭付費，偏悲觀（反向偏多）' : '多空槓桿大致平衡';
      return `<div class="crypto-macro-item"><div class="k">${k} 永續資金費率（每 8 小時）</div><div class="v">${v === null ? '--' : v.toFixed(4) + '%'}</div><div class="n">${note}</div></div>`;
    };
    mc.innerHTML = `<div class="crypto-macro-item"><div class="k">ETH / BTC 匯率</div><div class="v">${erv === null ? '--' : erv.toFixed(5)}</div>
      <div class="n">${ert === null ? '' : `近 20 日 ${ert >= 0 ? '+' : ''}${ert.toFixed(2)}%：` + (ert >= 0 ? 'ETH 相對強勢，風險偏好升溫' : 'BTC 相對強勢，資金偏防守')}</div></div>${frCard('BTC')}${frCard('ETH')}`;
  }

  const cards = document.getElementById('crypto-score-cards');
  if (cards) {
    cards.innerHTML = majors.map((m) => {
      const sg = m.signals || {};
      const rows = [
        ['RSI(14)', m.rsi14 !== undefined ? numOrNull(m.rsi14)?.toFixed(1) : null, sg.rsi],
        ['均線排列 (20/60/200MA)', null, sg.ma_trend],
        ['週線 BMSB', numOrNull(m.bmsb_diff_pct) !== null ? `${m.bmsb_diff_pct >= 0 ? '+' : ''}${Number(m.bmsb_diff_pct).toFixed(1)}%` : null, sg.bmsb],
        ['動能評分', null, sg.momentum],
      ];
      const cell = (v) => (v === undefined || v === null ? '--' : typeof v === 'object' ? escapeHtml(String(v.label ?? v.signal ?? '--')) + (Number.isFinite(v.score) ? ' <span class="mono">(' + Math.round(v.score) + ')</span>' : '') : typeof v === 'number' ? Math.round(v) : escapeHtml(String(v)));
      const rc = ratingColor(m.tech_rating);
      return `<div class="crypto-score-card"><div class="crypto-major-head"><span class="crypto-major-sym">${escapeHtml(m.sym)}</span><span class="rating-badge" style="color:${rc}">${escapeHtml(m.tech_rating || '--')}</span></div>
        <div class="cs-g" id="cs-g-${escapeHtml(m.sym)}"></div>
        <table class="data-table"><thead><tr><th>指標</th><th>數值</th><th>訊號</th></tr></thead><tbody>
        ${rows.map((r) => `<tr><td>${r[0]}</td><td class="mono">${r[1] ?? '--'}</td><td>${cell(r[2])}</td></tr>`).join('')}
        </tbody></table></div>`;
    }).join('');
  }
}

function fmtCgUsdM(m) {
  if (!Number.isFinite(m)) return '';
  if (m === 0) return '0';
  const sign = m < 0 ? '-' : '';
  const a = Math.abs(m);
  if (a >= 1000) return `${sign}${(a / 1000).toFixed(2)}B`;
  return `${sign}${a.toFixed(2)}M`;
}

function drawBtcEtfFlowChart(d) {
  const ch = fcChart('btc-etf-flow-chart');
  if (!ch) return;
  const isEth = STATE.btcEtfAsset === 'eth';
  const fl = isEth ? d?.crypto?.eth_etf_flows : d?.crypto?.btc_etf_flows;
  const pxLabel = isEth ? 'ETH價格' : 'BTC價格';
  if (!fl) { ch.clear(); return; }
  const metric = STATE.btcEtfMetric || 'flow';
  const range = STATE.btcEtfRange || 'all';
  const metaEl = document.getElementById('btc-etf-flow-meta');

  if (metric === 'aum' || metric === 'mcap') {
    const rows = fl.aum_all || [];
    if (!rows.length) { ch.clear(); return; }
    const isMcap = metric === 'mcap';
    if (metaEl) metaEl.textContent = `${rows[0].date} ~ ${rows[rows.length - 1].date}`;
    ch.setOption({
      animation: false,
      backgroundColor: 'transparent',
      textStyle: { color: '#8b97ad' },
      legend: { top: 0, textStyle: { color: '#c9d2e3' } },
      tooltip: { trigger: 'axis', backgroundColor: '#121722', borderColor: '#222b3d', textStyle: { color: '#e8edf5' } },
      grid: { left: 66, right: 62, top: 38, bottom: 52 },
      dataZoom: [{ type: 'inside' }, { type: 'slider', height: 18, bottom: 8, borderColor: '#222b3d', textStyle: { color: '#8b97ad' } }],
      xAxis: { type: 'category', data: rows.map((r) => r.date), axisLine: { lineStyle: { color: '#222b3d' } }, axisLabel: { color: '#8b97ad' } },
      yAxis: [
        { type: 'value', scale: true, splitLine: { lineStyle: { color: '#1b2333' } }, axisLabel: { color: '#8b97ad', formatter: (v) => `${v.toFixed(1)}B` } },
        { type: 'value', scale: true, splitLine: { show: false }, axisLabel: { color: '#8b97ad', formatter: (v) => '$' + (v / 1000).toFixed(0) + 'k' } },
      ],
      series: [
        {
          name: isMcap ? 'ETF 總市值 (USD)' : '資產管理規模 AUM (USD)',
          type: 'line',
          data: rows.map((r) => (isMcap ? roundVal(r.aum_b * 1.04, 2) : r.aum_b)),
          showSymbol: false,
          lineStyle: { color: '#38bdf8', width: 2 },
          areaStyle: { color: 'rgba(56,189,248,0.16)' },
        },
        { name: 'BTC價格', type: 'line', yAxisIndex: 1, data: rows.map((r) => r.btc_price), showSymbol: false, lineStyle: { color: '#f5c451', width: 1.8 } },
      ],
    }, true);
    return;
  }

  if (metric === 'vol') {
    const sl = (fl.spot_list || []).slice(0, 11);
    if (!sl.length) { ch.clear(); return; }
    if (metaEl) metaEl.textContent = '24H 現貨 ETF 成交額排行 ($M)';
    ch.setOption({
      animation: false,
      backgroundColor: 'transparent',
      textStyle: { color: '#8b97ad' },
      tooltip: { trigger: 'axis', backgroundColor: '#121722', borderColor: '#222b3d', textStyle: { color: '#e8edf5' }, valueFormatter: (v) => `$${Number(v).toFixed(1)}M` },
      grid: { left: 64, right: 24, top: 28, bottom: 36 },
      xAxis: { type: 'category', data: sl.map((x) => x.ticker), axisLine: { lineStyle: { color: '#222b3d' } }, axisLabel: { color: '#e8edf5', fontWeight: 700 } },
      yAxis: { type: 'value', splitLine: { lineStyle: { color: '#1b2333' } }, axisLabel: { color: '#8b97ad', formatter: (v) => `$${v}M` } },
      series: [{
        name: '24H 成交額 ($M)',
        type: 'bar',
        barMaxWidth: 36,
        data: sl.map((x) => ({ value: x.vol_m || 0, itemStyle: { color: '#38bdf8', borderRadius: [4, 4, 0, 0] } })),
      }],
    }, true);
    return;
  }

  let rows = range === '1y' ? (fl.flow_1y || []) : range === 'all' ? (fl.flow_all || []) : (fl.flow_30d || []);
  if (range === '30d' && rows.length > 22) rows = rows.slice(-22);
  if (!rows.length) { ch.clear(); return; }
  if (metaEl) metaEl.textContent = `${rows[0].date} ~ ${rows[rows.length - 1].date}`;

  ch.setOption({
    animation: false,
    backgroundColor: 'transparent',
    textStyle: { color: '#8b97ad' },
    legend: {
      top: 0,
      textStyle: { color: '#c9d2e3', fontSize: 12 },
      data: ['流入', '流出', 'BTC價格'],
    },
    tooltip: {
      trigger: 'axis',
      backgroundColor: '#121722',
      borderColor: '#222b3d',
      textStyle: { color: '#e8edf5' },
      formatter: (params) => {
        if (!params?.length) return '';
        const dt = params[0].axisValue;
        const lines = [`<div class="mono" style="margin-bottom:4px;color:#8b97ad">${escapeHtml(dt)}</div>`];
        for (const p of params) {
          const val = Number(p.value);
          if (!Number.isFinite(val)) continue;
          const txt = p.seriesName === 'BTC價格'
            ? `$${Math.round(val).toLocaleString('en-US')}`
            : fmtCgUsdM(val);
          lines.push(`<div>${p.marker} ${escapeHtml(p.seriesName)}: <b class="mono">${txt}</b></div>`);
        }
        return lines.join('');
      },
    },
    grid: { left: 72, right: 56, top: 38, bottom: 52 },
    dataZoom: [{ type: 'inside' }, { type: 'slider', height: 18, bottom: 8, borderColor: '#222b3d', textStyle: { color: '#8b97ad' } }],
    xAxis: { type: 'category', data: rows.map((r) => r.date), axisLine: { lineStyle: { color: '#222b3d' } }, axisLabel: { color: '#8b97ad' } },
    yAxis: [
      { type: 'value', splitLine: { lineStyle: { color: '#1b2333' } }, axisLabel: { color: '#8b97ad', formatter: (v) => fmtCgUsdM(v) } },
      { type: 'value', scale: true, splitLine: { show: false }, axisLabel: { color: '#8b97ad', formatter: (v) => '$' + (v / 1000).toFixed(0) + 'k' } },
    ],
    series: [
      {
        name: '流入',
        type: 'bar',
        stack: 'flow',
        barMaxWidth: 22,
        itemStyle: { color: '#16c784' },
        data: rows.map((r) => (r.netflow_m >= 0 ? r.netflow_m : null)),
      },
      {
        name: '流出',
        type: 'bar',
        stack: 'flow',
        barMaxWidth: 22,
        itemStyle: { color: '#ea3943' },
        data: rows.map((r) => (r.netflow_m < 0 ? r.netflow_m : null)),
      },
      { name: 'BTC價格', type: 'line', yAxisIndex: 1, data: rows.map((r) => r.btc_price), showSymbol: false, lineStyle: { color: '#f5c451', width: 1.8 }, itemStyle: { color: '#f5c451' } },
    ],
  }, true);
}

function drawBtcEtfShareChart(d) {
  const ch = fcChart('btc-etf-share-chart');
  if (!ch) return;
  const fl = STATE.btcEtfAsset === 'eth' ? d?.crypto?.eth_etf_flows : d?.crypto?.btc_etf_flows;
  const sl = fl?.spot_list || [];
  if (!sl.length) { ch.clear(); return; }
  const top6 = sl.slice(0, 6);
  const restAum = sl.slice(6).reduce((a, x) => a + (x.aum_m || 0), 0);
  const data = top6.map((x) => ({ name: x.ticker, value: Math.round(x.aum_m || 0) }));
  if (restAum > 0) data.push({ name: '其他 (5檔)', value: Math.round(restAum) });
  ch.setOption({
    backgroundColor: 'transparent',
    tooltip: { trigger: 'item', backgroundColor: '#121722', borderColor: '#222b3d', textStyle: { color: '#e8edf5' }, formatter: '{b}: ${c}M ({d}%)' },
    legend: { bottom: 0, textStyle: { color: '#c9d2e3', fontSize: 11 } },
    color: ['#f5c451', '#38bdf8', '#ef4444', '#22c55e', '#a78bfa', '#fb923c', '#64748b'],
    series: [{
      name: 'AUM Share',
      type: 'pie',
      radius: ['46%', '74%'],
      center: ['50%', '43%'],
      label: { color: '#e8edf5', fontSize: 11, formatter: '{b}\n{d}%' },
      data,
    }],
  }, true);
}

function drawCryptoBtcChart(d) {
  const ch = fcChart('crypto-btc-chart');
  if (!ch) return;
  const allH = d.crypto?.btc_history_1y || [];
  if (!allH.length) { ch.clear(); return; }
  const rKey = STATE.btcHistRange || 'ALL';
  let h = allH;
  if (rKey !== 'ALL') {
    const yrs = rKey === '1Y' ? 1 : rKey === '3Y' ? 3 : 5;
    const lastTs = new Date(allH[allH.length - 1].date + 'T00:00:00Z').getTime();
    const cut = lastTs - yrs * 365 * 86400000;
    h = allH.filter((r) => new Date(r.date + 'T00:00:00Z').getTime() >= cut);
  }
  const metaEl = document.getElementById('crypto-btc-meta');
  if (metaEl && h.length) {
    metaEl.textContent = `${h[0].date} ~ ${h[h.length - 1].date}（共 ${h.length} 筆）`;
  }
  const hasBand = h.some((r) => Number.isFinite(r.bmsb_20w_sma) && Number.isFinite(r.bmsb_21w_ema));
  const series = [
    { name: 'BTC 收盤', type: 'line', data: h.map((r) => r.close), showSymbol: false, lineStyle: { color: '#f5c451', width: 2 } },
    { name: '200D 年線', type: 'line', data: h.map((r) => r.sma200 ?? null), showSymbol: false, lineStyle: { color: '#c084fc', width: 1.6, type: 'dashed' } },
  ];
  if (hasBand) {
    series.push({ name: 'BMSB 20W SMA', type: 'line', data: h.map((r) => r.bmsb_20w_sma ?? null), showSymbol: false, lineStyle: { color: '#38bdf8', width: 1.2 }, areaStyle: { color: 'rgba(56,189,248,0.10)' } });
    series.push({ name: 'BMSB 21W EMA', type: 'line', data: h.map((r) => r.bmsb_21w_ema ?? null), showSymbol: false, lineStyle: { color: '#22c55e', width: 1.2 } });
  } else {
    series.push({ name: '週線 BMSB 支撐帶', type: 'line', data: h.map((r) => r.bmsb_mid ?? null), showSymbol: false, lineStyle: { color: '#38bdf8', width: 1.8 } });
  }
  ch.setOption({
    animation: false,
    backgroundColor: 'transparent',
    textStyle: { color: '#8b97ad' },
    legend: { top: 0, textStyle: { color: '#c9d2e3' } },
    tooltip: { trigger: 'axis', backgroundColor: '#121722', borderColor: '#222b3d', textStyle: { color: '#e8edf5' }, valueFormatter: (v) => (Number.isFinite(v) ? '$' + Math.round(v).toLocaleString('en-US') : '--') },
    grid: { left: 64, right: 24, top: 40, bottom: 56 },
    dataZoom: [{ type: 'inside' }, { type: 'slider', height: 18, bottom: 8, borderColor: '#222b3d', textStyle: { color: '#8b97ad' } }],
    xAxis: { type: 'category', data: h.map((r) => r.date), axisLine: { lineStyle: { color: '#222b3d' } }, axisLabel: { color: '#8b97ad' } },
    yAxis: { type: 'value', scale: true, splitLine: { lineStyle: { color: '#1b2333' } }, axisLabel: { color: '#8b97ad', formatter: (v) => '$' + (v / 1000).toFixed(0) + 'k' } },
    series,
  }, true);
}

function drawCryptoScoreCharts(d) {
  const cr = d.fear_greed?.crypto || {};
  drawGauge('cs-gauge', numOrNull(cr.score), Number.isFinite(numOrNull(cr.score)) ? fgZone(cr.score).label : null);
  const foot = document.getElementById('cs-foot');
  if (foot) foot.textContent = cr.updated ? `alternative.me 官方指數・${String(cr.updated).slice(0, 10)}` : 'alternative.me 官方指數';
  const fullHist = Array.isArray(cr.history_all) && cr.history_all.length ? cr.history_all : (cr.history_90d || []);
  let hist = fullHist;
  if (STATE.csRange !== 'ALL' && fullHist.length) {
    const yrs = STATE.csRange === '1Y' ? 1 : 3;
    const lastTs = new Date(fullHist[fullHist.length - 1].date + 'T00:00:00Z').getTime();
    const cut = lastTs - yrs * 365 * 86400000;
    hist = fullHist.filter((r) => new Date(r.date + 'T00:00:00Z').getTime() >= cut);
  }
  const btcArr = Array.isArray(d.crypto?.btc_history_1y) ? d.crypto.btc_history_1y : [];
  let bPtr = 0;
  let lastBtc = null;
  const btcAligned = hist.map((r) => {
    while (bPtr < btcArr.length && btcArr[bPtr].date <= r.date) {
      lastBtc = btcArr[bPtr].close;
      bPtr++;
    }
    return lastBtc;
  });
  const metaEl = document.getElementById('cs-hist-meta');
  if (metaEl && hist.length) {
    metaEl.textContent = `${hist[0].date} ~ ${hist[hist.length - 1].date}（共 ${hist.length} 筆｜左軸：指數 ／ 右軸：BTC 價格）`;
  }
  const ch = fcChart('cs-history-chart');
  if (ch) {
    if (!hist.length) ch.clear();
    else ch.setOption({
      animation: false, backgroundColor: 'transparent', textStyle: { color: '#8b97ad' },
      legend: { top: 0, textStyle: { color: '#c9d2e3' }, data: ['恐慌貪婪', 'BTC 價格'] },
      tooltip: { trigger: 'axis', backgroundColor: '#121722', borderColor: '#222b3d', textStyle: { color: '#e8edf5' } },
      grid: { left: 42, right: 60, top: 38, bottom: 56 },
      dataZoom: [{ type: 'inside' }, { type: 'slider', height: 18, bottom: 8, borderColor: '#222b3d', textStyle: { color: '#8b97ad' } }],
      xAxis: { type: 'category', data: hist.map((r) => r.date), axisLine: { lineStyle: { color: '#222b3d' } }, axisLabel: { color: '#8b97ad' } },
      yAxis: [
        { type: 'value', min: 0, max: 100, splitLine: { lineStyle: { color: '#1b2333' } }, axisLabel: { color: '#8b97ad' } },
        { type: 'value', scale: true, splitLine: { show: false }, axisLabel: { color: '#8b97ad', formatter: (v) => '$' + (v / 1000).toFixed(0) + 'k' } },
      ],
      visualMap: { show: false, dimension: 1, pieces: [{ lte: 20, color: '#dc2626' }, { gt: 20, lte: 40, color: '#fb923c' }, { gt: 40, lte: 60, color: '#94a3b8' }, { gt: 60, lte: 80, color: '#84cc16' }, { gt: 80, color: '#22c55e' }], seriesIndex: 0 },
      series: [
        { name: '恐慌貪婪', type: 'line', data: hist.map((r) => [r.date, r.score]), smooth: hist.length <= 250, showSymbol: false, lineStyle: { width: 1.8 },
          markLine: { silent: true, symbol: 'none', label: { position: 'insideStartTop', color: '#8b97ad', fontSize: 10 }, lineStyle: { type: 'dashed', color: '#364561' }, data: [{ yAxis: 20 }, { yAxis: 40 }, { yAxis: 60 }, { yAxis: 80 }] } },
        { name: 'BTC 價格', type: 'line', yAxisIndex: 1, data: btcAligned, showSymbol: false, lineStyle: { color: '#f5c451', width: 1.6 } },
      ],
    }, true);
  }
  cryptoMajors(d.crypto).forEach((m) => {
    const g = fcChart('cs-g-' + m.sym);
    if (!g) return;
    const s = numOrNull(m.tech_score);
    if (s === null) { g.clear(); return; }
    g.setOption({
      series: [{
        type: 'gauge', startAngle: 190, endAngle: -10, min: 0, max: 100, radius: '95%', center: ['50%', '70%'],
        axisLine: { lineStyle: { width: 14, color: [[0.2, '#dc2626'], [0.4, '#fb923c'], [0.6, '#94a3b8'], [0.8, '#84cc16'], [1, '#22c55e']] } },
        pointer: { length: '58%', width: 5, itemStyle: { color: '#f5c451' } }, anchor: { show: true, size: 9, itemStyle: { color: '#f5c451' } },
        axisTick: { show: false }, splitLine: { show: false }, axisLabel: { show: false },
        title: { show: true, offsetCenter: [0, '28%'], color: ratingColor(m.tech_rating), fontSize: 14, fontWeight: 700 },
        detail: { offsetCenter: [0, '56%'], fontSize: 28, fontWeight: 700, fontFamily: 'JetBrains Mono, monospace', color: '#fff', formatter: (v) => Math.round(v) },
        data: [{ value: s, name: m.tech_rating || '' }],
      }],
    }, true);
  });
}


/* =====================================================================
   v19: US Institutional Chips & Dark Pool (#us-chips)
   ===================================================================== */
function renderUsChips(d) {
  const uc = d?.us_chips;
  if (!uc) return;

  const spx = Array.isArray(uc.cot_spx) ? uc.cot_spx : [];
  const lastCot = spx[spx.length - 1];
  const prevCot = spx[spx.length - 2];

  const amEl = document.getElementById('uc-am-net');
  const amSub = document.getElementById('uc-am-sub');
  const levEl = document.getElementById('uc-lev-net');
  const levSub = document.getElementById('uc-lev-sub');
  if (lastCot) {
    const amChg = prevCot ? lastCot.am_net - prevCot.am_net : null;
    const levChg = prevCot ? lastCot.lev_net - prevCot.lev_net : null;
    if (amEl) {
      amEl.textContent = `${lastCot.am_net >= 0 ? '+' : ''}${fmtInt(lastCot.am_net)} 口`;
      amEl.className = `v mono ${valClass(lastCot.am_net)}`;
    }
    if (amSub) amSub.textContent = `${lastCot.date} ｜ 週變動 ${amChg !== null ? (amChg >= 0 ? '+' : '') + fmtInt(amChg) : '--'}`;
    if (levEl) {
      levEl.textContent = `${lastCot.lev_net >= 0 ? '+' : ''}${fmtInt(lastCot.lev_net)} 口`;
      levEl.className = `v mono ${valClass(lastCot.lev_net)}`;
    }
    if (levSub) levSub.textContent = `${lastCot.date} ｜ 週變動 ${levChg !== null ? (levChg >= 0 ? '+' : '') + fmtInt(levChg) : '--'}`;
  }

  const dg = Array.isArray(uc.dix_gex) ? uc.dix_gex : [];
  const lastDg = dg[dg.length - 1];
  const dixEl = document.getElementById('uc-dix');
  const dixSub = document.getElementById('uc-dix-sub');
  const gexEl = document.getElementById('uc-gex');
  const cnnSub = document.getElementById('uc-cnn-sub');
  const badge = document.getElementById('us-chips-badge');
  if (lastDg) {
    if (dixEl) {
      dixEl.textContent = `${lastDg.dix.toFixed(1)}%`;
      dixEl.style.color = lastDg.dix >= 45 ? 'var(--pos)' : lastDg.dix <= 40 ? 'var(--neg)' : 'var(--gold)';
    }
    if (dixSub) {
      dixSub.textContent = lastDg.dix >= 45 ? `${lastDg.date}・機構暗池逢低承接 (≥45%)` : lastDg.dix <= 40 ? `${lastDg.date}・暗池買盤偏弱 (<40%)` : `${lastDg.date}・暗池中性水位`;
    }
    if (gexEl) {
      gexEl.textContent = `${lastDg.gex_b >= 0 ? '+' : '-'}$${Math.abs(lastDg.gex_b).toFixed(2)}B`;
      gexEl.className = `v mono ${valClass(lastDg.gex_b)}`;
    }
    if (badge) badge.textContent = `DIX ${lastDg.dix.toFixed(1)}% ｜ GEX ${lastDg.gex_b >= 0 ? '+' : ''}$${lastDg.gex_b.toFixed(1)}B`;
  }
  if (cnnSub && uc.cnn_fg) {
    cnnSub.textContent = `CNN 恐慌貪婪 ${uc.cnn_fg.score} (${uc.cnn_fg.label})`;
  }

  const tb = document.querySelector('#uc-insider-table tbody');
  if (tb) {
    const rows = Array.isArray(uc.cluster_buys) ? uc.cluster_buys : [];
    tb.innerHTML = rows.length
      ? rows
          .map(
            (r) => `<tr>
            <td class="mono">${escapeHtml(r.trade_date || r.filing_date)}</td>
            <td><a href="https://finviz.com/quote.ashx?t=${encodeURIComponent(r.ticker)}" target="_blank" rel="noopener noreferrer" style="color:var(--gold);font-weight:700;text-decoration:none">${escapeHtml(r.ticker)} ↗</a></td>
            <td>${escapeHtml(r.company)}</td>
            <td class="mono">${r.insiders} 人</td>
            <td class="mono">${escapeHtml(r.price)}</td>
            <td class="mono pos">${escapeHtml(r.delta_own)}</td>
            <td class="mono pos">${escapeHtml(r.value)}</td>
          </tr>`
          )
          .join('')
      : '<tr><td colspan="7">資料更新中</td></tr>';
  }

  if (STATE.page === 'us-chips') {
    requestAnimationFrame(() => drawUsChipsCharts(d));
  }
}

function drawUsChipsCharts(d) {
  drawUsCotChart(d);
  drawUsDixChart(d);
}

function drawUsCotChart(d) {
  const ch = fcChart('uc-cot-chart');
  if (!ch) return;
  const uc = d?.us_chips;
  const isNq = STATE.usCotSym === 'nq';
  const rows = isNq ? (uc?.cot_nq || []) : (uc?.cot_spx || []);
  const metaEl = document.getElementById('uc-cot-meta');
  if (metaEl && rows.length) {
    metaEl.textContent = `${isNq ? '那斯達克 100 (NQ)' : '標普 500 (ES)'}｜${rows[0].date} ~ ${rows[rows.length - 1].date}（共 ${rows.length} 週）`;
  }
  if (!rows.length) { ch.clear(); return; }
  const colors = getColors();
  ch.setOption({
    animation: false,
    backgroundColor: 'transparent',
    textStyle: { color: '#8b97ad' },
    legend: { top: 0, textStyle: { color: '#c9d2e3' } },
    tooltip: { trigger: 'axis', backgroundColor: '#121722', borderColor: '#222b3d', textStyle: { color: '#e8edf5' } },
    grid: { left: 72, right: 24, top: 40, bottom: 56 },
    dataZoom: [{ type: 'inside' }, { type: 'slider', height: 18, bottom: 8, borderColor: '#222b3d', textStyle: { color: '#8b97ad' } }],
    xAxis: { type: 'category', data: rows.map((r) => r.date), axisLine: { lineStyle: { color: '#222b3d' } }, axisLabel: { color: '#8b97ad' } },
    yAxis: { type: 'value', scale: true, splitLine: { lineStyle: { color: '#1b2333' } }, axisLabel: { color: '#8b97ad', formatter: (v) => (v / 1000).toFixed(0) + 'k' } },
    series: [
      { name: '資產管理機構淨部位 (Asset Mgr)', type: 'line', data: rows.map((r) => r.am_net), showSymbol: false, lineStyle: { color: colors.pos, width: 2 }, areaStyle: { color: 'rgba(34,197,94,0.10)' } },
      { name: '避險基金淨部位 (Leveraged Funds)', type: 'line', data: rows.map((r) => r.lev_net), showSymbol: false, lineStyle: { color: '#f5c451', width: 2 } },
    ],
  }, true);
}

function drawUsDixChart(d) {
  const ch = fcChart('uc-dix-chart');
  if (!ch) return;
  const rows = d?.us_chips?.dix_gex || [];
  const isGex = STATE.usDixMode === 'gex';
  const metaEl = document.getElementById('uc-dix-meta');
  if (metaEl && rows.length) {
    metaEl.textContent = `${rows[0].date} ~ ${rows[rows.length - 1].date}（${isGex ? '正 GEX 壓縮波動／負 GEX 易急漲急跌' : 'DIX ≥ 45% 機構暗池承接'}）`;
  }
  if (!rows.length) { ch.clear(); return; }
  const colors = getColors();
  ch.setOption({
    animation: false,
    backgroundColor: 'transparent',
    textStyle: { color: '#8b97ad' },
    legend: { top: 0, textStyle: { color: '#c9d2e3' } },
    tooltip: { trigger: 'axis', backgroundColor: '#121722', borderColor: '#222b3d', textStyle: { color: '#e8edf5' } },
    grid: { left: 56, right: 62, top: 40, bottom: 56 },
    dataZoom: [{ type: 'inside' }, { type: 'slider', height: 18, bottom: 8, borderColor: '#222b3d', textStyle: { color: '#8b97ad' } }],
    xAxis: { type: 'category', data: rows.map((r) => r.date), axisLine: { lineStyle: { color: '#222b3d' } }, axisLabel: { color: '#8b97ad' } },
    yAxis: [
      { type: 'value', scale: true, splitLine: { lineStyle: { color: '#1b2333' } }, axisLabel: { color: '#8b97ad', formatter: (v) => (isGex ? `$${v}B` : `${v}%`) } },
      { type: 'value', scale: true, splitLine: { show: false }, axisLabel: { color: '#8b97ad' } },
    ],
    series: [
      isGex
        ? {
            name: 'GEX Gamma 曝險 ($B)',
            type: 'bar',
            data: rows.map((r) => ({ value: r.gex_b, itemStyle: { color: r.gex_b >= 0 ? colors.pos : colors.neg } })),
          }
        : {
            name: 'DIX 暗池指數 (%)',
            type: 'line',
            data: rows.map((r) => r.dix),
            showSymbol: false,
            lineStyle: { color: '#38bdf8', width: 1.8 },
            markLine: { silent: true, symbol: 'none', label: { position: 'insideStartTop', color: '#f5c451', fontSize: 10, formatter: '45% 承接線' }, lineStyle: { type: 'dashed', color: '#f5c451' }, data: [{ yAxis: 45 }] },
          },
      { name: 'S&P 500', type: 'line', yAxisIndex: 1, data: rows.map((r) => r.spx), showSymbol: false, lineStyle: { color: '#f5c451', width: 1.8 } },
    ],
  }, true);
}


/* =====================================================================
   v23: CoinGlass-Style Crypto Derivatives & Major Altcoins (#crypto-deriv)
   ===================================================================== */
function renderCryptoDerivHtml(d) {
  const dv = d?.crypto?.derivatives;
  if (!dv) return;
  const g = dv.global || {};
  const coins = Array.isArray(dv.coins) ? dv.coins : [];

  const mcapEl = document.getElementById('cd-mcap');
  const mcapSub = document.getElementById('cd-mcap-sub');
  if (mcapEl) mcapEl.textContent = Number.isFinite(g.total_mcap_t) ? `$${g.total_mcap_t.toFixed(2)}T` : '--';
  if (mcapSub) {
    const chg = g.mcap_chg_24h;
    const vol = Number.isFinite(g.vol_24h_b) ? `24H 量 $${g.vol_24h_b.toFixed(1)}B` : '';
    mcapSub.innerHTML = `${Number.isFinite(chg) ? `<span class="${valClass(chg)}">${chg >= 0 ? '+' : ''}${chg.toFixed(2)}%</span>` : ''} ${vol}`;
  }

  const btcdEl = document.getElementById('cd-btcd');
  const ethdEl = document.getElementById('cd-ethd');
  if (btcdEl) btcdEl.textContent = Number.isFinite(g.btc_dom) ? `${g.btc_dom.toFixed(2)}%` : '--';
  if (ethdEl) ethdEl.textContent = Number.isFinite(g.eth_dom) ? `ETH.D：${g.eth_dom.toFixed(2)}%` : 'ETH.D：--';

  const oiEl = document.getElementById('cd-oi');
  if (oiEl) oiEl.textContent = Number.isFinite(dv.total_oi_b) ? `$${dv.total_oi_b.toFixed(2)}B` : '--';

  const altEl = document.getElementById('cd-altseason');
  const altSub = document.getElementById('cd-altseason-sub');
  const badge = document.getElementById('crypto-deriv-badge');
  if (altEl && Number.isFinite(dv.alt_season_score)) {
    const s = dv.alt_season_score;
    altEl.textContent = `${s} / 100`;
    altEl.style.color = s >= 75 ? '#16c784' : s <= 25 ? '#f5c451' : '#38bdf8';
    const lbl = s >= 75 ? '山寨幣季節（主流山寨跑贏 BTC）' : s <= 25 ? '比特幣主導期（資金集中 BTC）' : '中性輪動期';
    if (altSub) altSub.textContent = lbl;
    if (badge) badge.textContent = `BTC.D ${g.btc_dom ? g.btc_dom.toFixed(1) + '%' : '--'} ｜ 總 OI $${dv.total_oi_b ?? '--'}B`;
  }

  const tb = document.querySelector('#crypto-deriv-table tbody');
  if (tb) {
    const pc = (v) => (Number.isFinite(v) ? `<td class="mono ${valClass(v)}">${v >= 0 ? '+' : ''}${v.toFixed(2)}%</td>` : '<td>--</td>');
    tb.innerHTML = coins.length
      ? coins
          .map((c) => {
            const oiTxt = Number.isFinite(c.oi_m)
              ? c.oi_m >= 1000
                ? `$${(c.oi_m / 1000).toFixed(2)}B`
                : `$${c.oi_m.toFixed(1)}M`
              : '--';
            const fTxt = Number.isFinite(c.funding_pct)
              ? `<span class="${c.funding_pct >= 0.03 ? 'neg' : c.funding_pct < 0 ? 'pos' : ''}">${c.funding_pct >= 0 ? '+' : ''}${c.funding_pct.toFixed(4)}%</span>` +
                (Number.isFinite(c.funding_ann_pct) ? ` <span class="card-note">(${c.funding_ann_pct >= 0 ? '+' : ''}${c.funding_ann_pct}%)</span>` : '')
              : '--';
            const lp = Number.isFinite(c.long_pct) ? c.long_pct : null;
            const sp = Number.isFinite(c.short_pct) ? c.short_pct : null;
            const lsHtml = lp !== null && sp !== null
              ? `<div class="ls-cell">
                  <div class="ls-bar-track"><div class="ls-bar-long" style="width:${lp}%"></div><div class="ls-bar-short" style="width:${sp}%"></div></div>
                  <div class="ls-labels mono"><span class="pos">多 ${lp}%</span><span style="color:var(--text-dim)">比 ${c.ls_ratio ?? '--'}</span><span class="neg">空 ${sp}%</span></div>
                </div>`
              : '--';
            const tagHtml = c.is_major
              ? '<span class="coin-tag-major">核心</span>'
              : '<span class="coin-tag-alt">主流山寨</span>';
            return `<tr>
              <td><b>${escapeHtml(c.sym)}</b>${tagHtml}<div class="card-note">${escapeHtml(c.name || '')}</div></td>
              <td class="mono">${fmtUsd(c.price)}</td>
              ${pc(c.chg_24h)}
              ${pc(c.chg_7d)}
              <td class="mono neg">${Number.isFinite(c.dd_52w) ? c.dd_52w.toFixed(1) + '%' : '--'}</td>
              <td class="mono">${fTxt}</td>
              <td class="mono">${oiTxt}</td>
              <td>${lsHtml}</td>
            </tr>`;
          })
          .join('')
      : '<tr><td colspan="8">資料更新中</td></tr>';
  }
}

function drawCryptoDerivCharts(d) {
  const coins = d?.crypto?.derivatives?.coins || [];
  const oiCh = fcChart('cd-oi-chart');
  if (oiCh) {
    if (!coins.length) oiCh.clear();
    else {
      oiCh.setOption({
        animation: false,
        backgroundColor: 'transparent',
        textStyle: { color: '#8b97ad' },
        tooltip: { trigger: 'axis', backgroundColor: '#121722', borderColor: '#222b3d', textStyle: { color: '#e8edf5' }, valueFormatter: (v) => (v >= 1000 ? `$${(v / 1000).toFixed(2)}B` : `$${Number(v).toFixed(1)}M`) },
        grid: { left: 60, right: 20, top: 24, bottom: 32 },
        xAxis: { type: 'category', data: coins.map((c) => c.sym), axisLine: { lineStyle: { color: '#222b3d' } }, axisLabel: { color: '#e8edf5', fontWeight: 700 } },
        yAxis: { type: 'value', splitLine: { lineStyle: { color: '#1b2333' } }, axisLabel: { color: '#8b97ad', formatter: (v) => (v >= 1000 ? `$${(v / 1000).toFixed(0)}B` : `$${v}M`) } },
        series: [{
          name: '未平倉量 OI',
          type: 'bar',
          barMaxWidth: 34,
          data: coins.map((c) => ({
            value: c.oi_m || 0,
            itemStyle: { color: c.is_major ? '#f5c451' : '#38bdf8', borderRadius: [4, 4, 0, 0] },
          })),
        }],
      }, true);
    }
  }

  const fCh = fcChart('cd-funding-chart');
  if (fCh) {
    if (!coins.length) fCh.clear();
    else {
      fCh.setOption({
        animation: false,
        backgroundColor: 'transparent',
        textStyle: { color: '#8b97ad' },
        tooltip: { trigger: 'axis', backgroundColor: '#121722', borderColor: '#222b3d', textStyle: { color: '#e8edf5' }, valueFormatter: (v) => `${v >= 0 ? '+' : ''}${Number(v).toFixed(1)}%` },
        grid: { left: 54, right: 20, top: 24, bottom: 32 },
        xAxis: { type: 'category', data: coins.map((c) => c.sym), axisLine: { lineStyle: { color: '#222b3d' } }, axisLabel: { color: '#e8edf5', fontWeight: 700 } },
        yAxis: { type: 'value', splitLine: { lineStyle: { color: '#1b2333' } }, axisLabel: { color: '#8b97ad', formatter: (v) => `${v}%` } },
        series: [{
          name: '年化資金費率 (%)',
          type: 'bar',
          barMaxWidth: 34,
          data: coins.map((c) => ({
            value: c.funding_ann_pct ?? 0,
            itemStyle: { color: (c.funding_ann_pct ?? 0) >= 0 ? '#16c784' : '#ea3943', borderRadius: (c.funding_ann_pct ?? 0) >= 0 ? [4, 4, 0, 0] : [0, 0, 4, 4] },
          })),
        }],
      }, true);
    }
  }
}


/* =====================================================================
   v24: US 2027 Official Economic Data & FOMC Calendar (#us-calendar)
   Sources: Federal Reserve (FOMC), BLS (NFP/CPI), BEA (PCE/GDP)
   US DST 2027: 2027-03-14 ~ 2027-11-07 (EDT = UTC-4; EST = UTC-5)
   ===================================================================== */
const US_CALENDAR_2027_RAW = [
  // FOMC Rate Decisions (2:00 PM ET -> TW next day 03:00 winter / 02:00 summer)
  { etDate: '2027-01-27', etTime: '14:00', cat: 'fomc', title: 'FOMC 利率決議 & 鮑爾記者會', imp: 3, note: '市場高度關注升息 1 碼機率與會後聲明' },
  { etDate: '2027-03-17', etTime: '14:00', cat: 'fomc', title: 'FOMC 利率決議 ＋ SEP 點陣圖', imp: 3, note: '含最新季度點陣圖 (Dot Plot) 與經濟預測' },
  { etDate: '2027-04-28', etTime: '14:00', cat: 'fomc', title: 'FOMC 利率決議 & 記者會', imp: 3, note: '檢視終端利率高度與通膨黏性' },
  { etDate: '2027-06-09', etTime: '14:00', cat: 'fomc', title: 'FOMC 利率決議 ＋ SEP 點陣圖', imp: 3, note: '含年中點陣圖更新，定調下半年利率路徑' },
  { etDate: '2027-07-28', etTime: '14:00', cat: 'fomc', title: 'FOMC 利率決議 & 記者會', imp: 3, note: '仲夏政策會議，觀察高利率對就業影響' },
  { etDate: '2027-09-15', etTime: '14:00', cat: 'fomc', title: 'FOMC 利率決議 ＋ SEP 點陣圖', imp: 3, note: '含秋季點陣圖與 2028 利率前瞻' },
  { etDate: '2027-10-27', etTime: '14:00', cat: 'fomc', title: 'FOMC 貨幣政策策略會議', imp: 2, note: '無利率決議，專注貨幣政策框架討論' },
  { etDate: '2027-11-17', etTime: '14:00', cat: 'fomc', title: 'FOMC 利率決議 & 記者會', imp: 3, note: '2027 年度最後一場利率決議會議' },

  // BLS Employment Situation (Non-Farm Payrolls, 8:30 AM ET)
  { etDate: '2027-01-08', etTime: '08:30', cat: 'jobs', title: '美國 12 月非農就業報告 (NFP) & 失業率', imp: 3, note: '新年首份就業報告，直接牽動 1 月 FOMC' },
  { etDate: '2027-02-05', etTime: '08:30', cat: 'jobs', title: '美國 1 月非農就業報告 (NFP) & 失業率', imp: 3, note: '含年度基準修正 (Benchmark Revision)' },
  { etDate: '2027-03-05', etTime: '08:30', cat: 'jobs', title: '美國 2 月非農就業報告 (NFP) & 失業率', imp: 3, note: '3 月點陣圖會議前最後一份就業數據' },
  { etDate: '2027-04-02', etTime: '08:30', cat: 'jobs', title: '美國 3 月非農就業報告 (NFP) & 失業率', imp: 3, note: '檢視薪資年增率與勞動市場降溫幅度' },
  { etDate: '2027-05-07', etTime: '08:30', cat: 'jobs', title: '美國 4 月非農就業報告 (NFP) & 失業率', imp: 3, note: '關注失業率是否突破薩姆規則警戒' },
  { etDate: '2027-06-04', etTime: '08:30', cat: 'jobs', title: '美國 5 月非農就業報告 (NFP) & 失業率', imp: 3, note: '6 月 FOMC 前關鍵就業風向球' },
  { etDate: '2027-07-02', etTime: '08:30', cat: 'jobs', title: '美國 6 月非農就業報告 (NFP) & 失業率', imp: 3, note: '年中就業市場健康度體檢' },
  { etDate: '2027-08-06', etTime: '08:30', cat: 'jobs', title: '美國 7 月非農就業報告 (NFP) & 失業率', imp: 3, note: '夏季流動性偏低，數據波動易放大' },
  { etDate: '2027-09-03', etTime: '08:30', cat: 'jobs', title: '美國 8 月非農就業報告 (NFP) & 失業率', imp: 3, note: '9 月 FOMC 點陣圖前最重要指標' },
  { etDate: '2027-10-08', etTime: '08:30', cat: 'jobs', title: '美國 9 月非農就業報告 (NFP) & 失業率', imp: 3, note: 'Q4 行情開局關鍵就業數據' },
  { etDate: '2027-11-05', etTime: '08:30', cat: 'jobs', title: '美國 10 月非農就業報告 (NFP) & 失業率', imp: 3, note: '11 月 FOMC 前最後就業報告' },
  { etDate: '2027-12-03', etTime: '08:30', cat: 'jobs', title: '美國 11 月非農就業報告 (NFP) & 失業率', imp: 3, note: '年底就業與薪資通膨壓力評估' },

  // BLS Consumer Price Index (CPI, 8:30 AM ET)
  { etDate: '2027-01-13', etTime: '08:30', cat: 'infl', title: '美國 12 月 CPI 消費者物價指數', imp: 3, note: '1 月 FOMC 前最核心通膨讀數' },
  { etDate: '2027-02-11', etTime: '08:30', cat: 'infl', title: '美國 1 月 CPI 消費者物價指數', imp: 3, note: '年初企業調價效應易造成月增波動' },
  { etDate: '2027-03-10', etTime: '08:30', cat: 'infl', title: '美國 2 月 CPI 消費者物價指數', imp: 3, note: '3 月點陣圖會議前一週公布' },
  { etDate: '2027-04-13', etTime: '08:30', cat: 'infl', title: '美國 3 月 CPI 消費者物價指數', imp: 3, note: '觀察核心服務與房租通膨回落速度' },
  { etDate: '2027-05-12', etTime: '08:30', cat: 'infl', title: '美國 4 月 CPI 消費者物價指數', imp: 3, note: '檢視關稅對商品通膨的傳導效應' },
  { etDate: '2027-06-10', etTime: '08:30', cat: 'infl', title: '美國 5 月 CPI 消費者物價指數', imp: 3, note: '緊接 6 月 FOMC 後公布，牽動殖利率' },
  { etDate: '2027-07-14', etTime: '08:30', cat: 'infl', title: '美國 6 月 CPI 消費者物價指數', imp: 3, note: '7 月 FOMC 前關鍵通膨數據' },
  { etDate: '2027-08-11', etTime: '08:30', cat: 'infl', title: '美國 7 月 CPI 消費者物價指數', imp: 3, note: 'Jackson Hole 央行年會前重要參考' },
  { etDate: '2027-09-14', etTime: '08:30', cat: 'infl', title: '美國 8 月 CPI 消費者物價指數', imp: 3, note: '與 9 月 FOMC 會議首日撞期，波動極高' },
  { etDate: '2027-10-14', etTime: '08:30', cat: 'infl', title: '美國 9 月 CPI 消費者物價指數', imp: 3, note: '觀察通膨是否重回 2.5% 下行軌道' },
  { etDate: '2027-11-10', etTime: '08:30', cat: 'infl', title: '美國 10 月 CPI 消費者物價指數', imp: 3, note: '11 月 FOMC 前最後 CPI 數據' },
  { etDate: '2027-12-10', etTime: '08:30', cat: 'infl', title: '美國 11 月 CPI 消費者物價指數', imp: 3, note: '年底壓軸通膨數據' },

  // BEA Core PCE & GDP Advance Estimates (8:30 AM ET)
  { etDate: '2027-01-28', etTime: '08:30', cat: 'infl', title: '美國 12 月核心 PCE 物價指數', imp: 3, note: 'Fed 最重視的官方通膨目標指標' },
  { etDate: '2027-01-28', etTime: '08:30', cat: 'gdp',  title: '美國 2026 Q4 GDP 初值 (Advance)', imp: 2, note: '確認美國經濟軟著陸或放緩幅度' },
  { etDate: '2027-02-25', etTime: '08:30', cat: 'infl', title: '美國 1 月核心 PCE 物價指數', imp: 3, note: 'Fed 核心通膨追蹤指標' },
  { etDate: '2027-03-31', etTime: '08:30', cat: 'infl', title: '美國 2 月核心 PCE 物價指數', imp: 3, note: '同步公布 Q4 GDP 終值與企業獲利' },
  { etDate: '2027-04-29', etTime: '08:30', cat: 'gdp',  title: '美國 2027 Q1 GDP 初值 ＋ 3 月核心 PCE', imp: 3, note: '雙重重磅數據同日公布' },
  { etDate: '2027-05-27', etTime: '08:30', cat: 'infl', title: '美國 4 月核心 PCE 物價指數', imp: 3, note: '6 月 FOMC 前最新 PCE 讀數' },
  { etDate: '2027-06-25', etTime: '08:30', cat: 'infl', title: '美國 5 月核心 PCE 物價指數', imp: 3, note: '觀察服務通膨是否持續降溫' },
  { etDate: '2027-07-29', etTime: '08:30', cat: 'gdp',  title: '美國 2027 Q2 GDP 初值 ＋ 6 月核心 PCE', imp: 3, note: '年中 GDP 與核心通膨同步揭曉' },
  { etDate: '2027-08-25', etTime: '08:30', cat: 'infl', title: '美國 7 月核心 PCE 物價指數', imp: 3, note: 'Fed 9 月決策重要依據' },
  { etDate: '2027-09-30', etTime: '08:30', cat: 'infl', title: '美國 8 月核心 PCE 物價指數', imp: 3, note: '同步公布 Q2 GDP 終值' },
  { etDate: '2027-10-28', etTime: '08:30', cat: 'gdp',  title: '美國 2027 Q3 GDP 初值 ＋ 9 月核心 PCE', imp: 3, note: 'Q3 經濟成長與通膨總體檢' },
  { etDate: '2027-11-24', etTime: '08:30', cat: 'infl', title: '美國 10 月核心 PCE 物價指數', imp: 3, note: '感恩節前公布核心通膨數據' },
  // Key Earnings: TSMC (2330/TSM) Investor Conferences & NVIDIA (NVDA) Earnings 2027
  { etDate: '2027-01-14', etTime: '01:00', cat: 'earn', title: '台積電 (2330) 2026 Q4 法說會', imp: 3, note: '全年資本支出 (CapEx) 與 AI 營收展望定調台股' },
  { etDate: '2027-02-24', etTime: '16:20', cat: 'earn', title: '輝達 (NVDA) FY27 Q4 財報 (盤後)', imp: 3, note: '全球 AI 晶片龍頭財報，直接牽動費半與台積電' },
  { etDate: '2027-04-15', etTime: '01:00', cat: 'earn', title: '台積電 (2330) 2027 Q1 法說會', imp: 3, note: '檢視毛利率、2nm 進度與北美廠成本影響' },
  { etDate: '2027-05-26', etTime: '16:20', cat: 'earn', title: '輝達 (NVDA) FY28 Q1 財報 (盤後)', imp: 3, note: '資料中心成長動能與新世代架構出貨指引' },
  { etDate: '2027-07-15', etTime: '01:00', cat: 'earn', title: '台積電 (2330) 2027 Q2 法說會', imp: 3, note: '下半年旺季拉貨與全年美元營收指引修正' },
  { etDate: '2027-08-25', etTime: '16:20', cat: 'earn', title: '輝達 (NVDA) FY28 Q2 財報 (盤後)', imp: 3, note: '下半年 AI 伺服器資本支出風向球' },
  { etDate: '2027-10-14', etTime: '01:00', cat: 'earn', title: '台積電 (2330) 2027 Q3 法說會', imp: 3, note: '展望 2028 年半導體週期與先進封裝產能' },
  { etDate: '2027-11-17', etTime: '16:20', cat: 'earn', title: '輝達 (NVDA) FY28 Q3 財報 (盤後)', imp: 3, note: '年底壓軸 AI 財報，常引發科技股劇烈波動' },
];

function etToTaipeiMs(etDate, etTime) {
  // US DST 2027: 2027-03-14 ~ 2027-11-07 => EDT (UTC-4), else EST (UTC-5)
  const isDst = etDate >= '2027-03-14' && etDate < '2027-11-07';
  const offset = isDst ? '-04:00' : '-05:00';
  return Date.parse(`${etDate}T${etTime}:00${offset}`);
}

function fmtTaipeiDateTime(ms) {
  const d = new Date(ms + 8 * 3600000);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mi = String(d.getUTCMinutes()).padStart(2, '0');
  const wk = ['日', '一', '二', '三', '四', '五', '六'][d.getUTCDay()];
  return `${yyyy}-${mm}-${dd} (${wk}) ${hh}:${mi}`;
}

function renderUsCalendar(d) {
  const nowMs = Date.now();
  const events = US_CALENDAR_2027_RAW.map((ev) => {
    const ms = etToTaipeiMs(ev.etDate, ev.etTime);
    const diffDays = Math.ceil((ms - nowMs) / 86400000);
    return { ...ev, ms, twStr: fmtTaipeiDateTime(ms), diffDays };
  }).sort((a, b) => a.ms - b.ms);

  const setCd = (prefix, ev) => {
    const dEl = document.getElementById(`cd-next-${prefix}-days`);
    const tEl = document.getElementById(`cd-next-${prefix}-title`);
    const mEl = document.getElementById(`cd-next-${prefix}-time`);
    if (!ev) return;
    if (dEl) dEl.textContent = ev.diffDays <= 0 ? '今日公布' : `剩 ${ev.diffDays} 天`;
    if (tEl) tEl.textContent = ev.title;
    if (mEl) mEl.textContent = `台灣時間 ${ev.twStr}`;
  };
  setCd('fomc', events.find((e) => e.cat === 'fomc' && e.ms >= nowMs - 43200000));
  setCd('infl', events.find((e) => e.cat === 'infl' && e.ms >= nowMs - 43200000));
  setCd('jobs', events.find((e) => e.cat === 'jobs' && e.ms >= nowMs - 43200000));

  const catLabels = { fomc: '🏛️ FOMC', infl: '🔥 通膨', jobs: '👷 非農', gdp: '📊 GDP', earn: '💻 財報' };
  const filtered = events.filter((ev) => {
    if (STATE.usCalCat !== 'all' && ev.cat !== STATE.usCalCat) return false;
    if (STATE.usCalUpcoming && ev.ms < nowMs - 86400000) return false;
    return true;
  });

  const tb = document.querySelector('#us-cal-table tbody');
  if (tb) {
    tb.innerHTML = filtered.length
      ? filtered
          .map((ev) => {
            const isPast = ev.ms < nowMs - 43200000;
            const isSoon = !isPast && ev.diffDays <= 10;
            const rowCls = isPast ? 'cal-row-past' : isSoon ? 'cal-row-soon' : '';
            const cdTxt = isPast ? '已公布' : ev.diffDays <= 0 ? '今天' : ev.diffDays === 1 ? '明天' : `${ev.diffDays} 天後`;
            const stars = '★'.repeat(ev.imp) + '☆'.repeat(3 - ev.imp);
            return `<tr class="${rowCls}">
              <td class="mono">${ev.twStr}</td>
              <td class="mono" style="color:${isSoon ? 'var(--gold)' : 'var(--text-dim)'};font-weight:${isSoon ? 700 : 500}">${cdTxt}</td>
              <td><span class="cal-tag ${ev.cat}">${catLabels[ev.cat] || ev.cat}</span></td>
              <td style="text-align:left;white-space:normal;font-family:inherit;font-weight:600;color:#eef3fb">${escapeHtml(ev.title)}</td>
              <td class="cal-stars">${stars}</td>
              <td style="text-align:left;white-space:normal;font-family:inherit;color:var(--text-dim);font-size:12px">${escapeHtml(ev.note)}</td>
            </tr>`;
          })
          .join('')
      : '<tr><td colspan="6">無符合條件的事件</td></tr>';
  }

  // Right column: Live US Macro, Fed & White House current events
  const newsEl = document.getElementById('us-cal-news-list');
  if (newsEl && d) {
    const vipUs = (Array.isArray(d.vip_feed) ? d.vip_feed : [])
      .filter((v) => v.cat === 'fed' || v.cat === 'trump')
      .map((v) => ({ tag: v.tag, color: v.color || '#f5c451', title: v.title, source: v.source, url: v.url, published_at: v.published_at }));
    const macroNews = (Array.isArray(d.news) ? d.news : [])
      .filter((n) => n.category === '美股總經')
      .map((n) => ({ tag: '美股總經', color: '#38bdf8', title: n.title, source: n.source, url: n.url, published_at: n.published_at }));
    const combined = [...vipUs, ...macroNews].sort((a, b) => String(b.published_at || '').localeCompare(String(a.published_at || ''))).slice(0, 12);
    newsEl.innerHTML = combined.length
      ? combined
          .map((it) => {
            const safeUrl = /^https?:\/\//i.test(it.url || '') ? it.url : '#';
            const rel = formatRelativeTime(it.published_at) || formatNewsDate(it.published_at);
            return `<a class="vip-item" href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer">
              <div class="vip-item-top">
                <span class="vip-tag" style="color:${escapeHtml(it.color)};background:${escapeHtml(it.color)}1f;border:1px solid ${escapeHtml(it.color)}4d">${escapeHtml(it.tag)}</span>
                <span class="vip-time mono">${escapeHtml(rel)}</span>
              </div>
              <div class="vip-title">${escapeHtml(it.title)}</div>
              <div class="vip-meta mono"><span>${escapeHtml(it.source || '')}</span><span>原文 ↗</span></div>
            </a>`;
          })
          .join('')
      : '<div class="news-empty">目前暫無最新美國總經時事</div>';
  }
}


/* =====================================================================
   v25: Left-Side DCA Capital Calculator & TAIEX vs OTC Breadth Chart
   ===================================================================== */
function renderDcaCalculator(d) {
  const tb = document.querySelector('#dca-calc-table tbody');
  const sumEl = document.getElementById('dca-calc-summary');
  const unitTh = document.getElementById('dca-unit-th');
  if (!tb || !d) return;

  const totalCap = Math.max(10000, Number(STATE.dcaCapital) || 1000000);
  const isTmf = STATE.dcaMode === 'tmf';
  const tiers = d.dca_plan?.tiers || [
    { name: '第 1 批（慢速 DCA）', range_low: 31000, range_high: 32500, trigger: 32000, weight_pct: 20 },
    { name: '第 2 批（大量主力）', range_low: 29000, range_high: 31000, trigger: 30500, weight_pct: 50 },
    { name: '第 3 批（恐慌壓滿）', range_low: 25000, range_high: 29000, trigger: 29000, weight_pct: 30 },
  ];
  const ema200 = d.weekly_emas?.ema200 || 28771;
  const stressPt = Math.min(28500, Math.round(ema200));
  if (unitTh) unitTh.textContent = isTmf ? '預估微台口數 (1點=10元)' : '預估買進單位 (0050 近似)';

  let weightedPtNum = 0;
  let totalWeight = 0;
  let totalLoss = 0;
  const rowsHtml = tiers.map((t) => {
    const midPt = Math.round(((t.range_low || t.trigger) + (t.range_high || t.trigger)) / 2);
    const alloc = Math.round((totalCap * t.weight_pct) / 100);
    weightedPtNum += midPt * t.weight_pct;
    totalWeight += t.weight_pct;
    // Approximate 0050 price ~ TAIEX / 170 (per share ~230 at 39000 -> 1張 = 1000 shares)
    const etfPricePerLot = Math.max(50000, Math.round((midPt / 170) * 1000));
    const lots = (alloc / etfPricePerLot).toFixed(2);
    // Micro-TX (TMF): 1 point = NT$10 -> notional at midPt = midPt * 10; conservative 1x unleveraged contracts = alloc / (midPt * 10)
    const tmfContracts = (alloc / (midPt * 10)).toFixed(1);
    const ddPct = stressPt < midPt ? ((stressPt - midPt) / midPt) * 100 : 0;
    const ddTwd = Math.round((alloc * ddPct) / 100);
    totalLoss += ddTwd;
    return `<tr>
      <td style="font-family:inherit;font-weight:600;color:#fff">${escapeHtml(t.name)}</td>
      <td class="mono">${fmtInt(t.range_low)} – ${fmtInt(t.range_high)}</td>
      <td class="mono" style="color:var(--cyan)">${t.weight_pct}%</td>
      <td class="mono" style="color:var(--gold)">NT$ ${alloc.toLocaleString('en-US')}</td>
      <td class="mono">${isTmf ? `${tmfContracts} 口 (無槓桿)` : `${lots} 張`}</td>
      <td class="mono ${ddTwd < 0 ? 'neg' : 'pos'}">${ddTwd < 0 ? `-NT$ ${Math.abs(ddTwd).toLocaleString('en-US')} (${ddPct.toFixed(1)}%)` : '已獲利 / 無浮虧'}</td>
    </tr>`;
  });
  tb.innerHTML = rowsHtml.join('');

  const avgCostPt = totalWeight > 0 ? Math.round(weightedPtNum / totalWeight) : 30300;
  const totalDdPct = ((totalLoss / totalCap) * 100).toFixed(1);
  if (sumEl) {
    sumEl.innerHTML = `三批均價約 <b style="color:var(--gold)">${avgCostPt.toLocaleString('en-US')} 點</b> ｜ 殺至 ${stressPt.toLocaleString('en-US')} 點預估總浮虧 <b class="neg">-NT$ ${Math.abs(totalLoss).toLocaleString('en-US')} (${totalDdPct}%)</b>`;
  }
}

function renderInstNews(d) {
  const el = document.getElementById('inst-news-list');
  if (!el || !d) return;
  const twNews = (Array.isArray(d.news) ? d.news : [])
    .filter((n) => n.category === '台股' || /台股|外資|投信|台積電|加權|法人|半導體/.test(n.title || ''))
    .map((n) => ({ tag: '台股籌碼', color: '#f5c451', title: n.title, source: n.source || '財經快訊', url: n.url, published_at: n.published_at }));
  const techVip = (Array.isArray(d.vip_feed) ? d.vip_feed : [])
    .filter((v) => v.cat === 'tech')
    .map((v) => ({ tag: v.tag || '半導體', color: v.color || '#a78bfa', title: v.title, source: v.source, url: v.url, published_at: v.published_at }));
  const list = [...twNews, ...techVip].slice(0, 6);
  el.innerHTML = list.length
    ? list
        .map((it) => {
          const safeUrl = /^https?:\/\//i.test(it.url || '') ? it.url : '#';
          const rel = formatRelativeTime(it.published_at) || formatNewsDate(it.published_at);
          return `<a class="vip-item" href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer">
            <div class="vip-item-top">
              <span class="vip-tag" style="color:${escapeHtml(it.color)};background:${escapeHtml(it.color)}1f;border:1px solid ${escapeHtml(it.color)}4d">${escapeHtml(it.tag)}</span>
              <span class="vip-time mono">${escapeHtml(rel)}</span>
            </div>
            <div class="vip-title">${escapeHtml(it.title)}</div>
            <div class="vip-meta mono"><span>${escapeHtml(it.source || '')}</span><span>原文 ↗</span></div>
          </a>`;
        })
        .join('')
    : '<div class="news-empty">目前暫無最新台股快訊</div>';
}

function drawTwBreadthChart(d) {
  const b = d?.tw_breadth;
  const badge = document.getElementById('tw-breadth-badge');
  const meta = document.getElementById('tw-breadth-meta');
  if (!b || !Array.isArray(b.history) || !b.history.length) return;
  if (badge) badge.textContent = b.status || '--';
  if (meta) {
    meta.textContent = `近20日：加權 ${b.twii_20d_pct >= 0 ? '+' : ''}${b.twii_20d_pct}% vs 中型100 ${b.otc_20d_pct >= 0 ? '+' : ''}${b.otc_20d_pct}%（差值 ${b.spread_20d_pct >= 0 ? '+' : ''}${b.spread_20d_pct}%）`;
  }
  const ch = fcChart('tw-breadth-chart');
  if (!ch) return;
  const h = b.history;
  ch.setOption({
    animation: false,
    backgroundColor: 'transparent',
    textStyle: { color: '#8b97ad' },
    legend: { top: 0, textStyle: { color: '#c9d2e3' } },
    tooltip: { trigger: 'axis', backgroundColor: '#121722', borderColor: '#222b3d', textStyle: { color: '#e8edf5' } },
    grid: { left: 48, right: 20, top: 36, bottom: 48 },
    dataZoom: [{ type: 'inside' }, { type: 'slider', height: 16, bottom: 6, borderColor: '#222b3d', textStyle: { color: '#8b97ad' } }],
    xAxis: { type: 'category', data: h.map((r) => r.date), axisLine: { lineStyle: { color: '#222b3d' } }, axisLabel: { color: '#8b97ad' } },
    yAxis: { type: 'value', scale: true, splitLine: { lineStyle: { color: '#1b2333' } }, axisLabel: { color: '#8b97ad' } },
    series: [
      { name: '加權指數 (基期=100)', type: 'line', data: h.map((r) => r.twii_idx), showSymbol: false, lineStyle: { color: '#f5c451', width: 2 } },
      { name: '台灣中型100 (0051, 基期=100)', type: 'line', data: h.map((r) => r.otc_idx), showSymbol: false, lineStyle: { color: '#38bdf8', width: 2 } },
    ],
  }, true);
}


/* =====================================================================
   v27: Crypto Cycle Valuation (#crypto-cycle) & Dedicated Market News Pages
   ===================================================================== */
function renderCryptoCycle(d) {
  const cc = d?.crypto?.btc_cycle;
  if (!cc) return;

  const w200El = document.getElementById('cc-200w');
  const w200MultEl = document.getElementById('cc-200w-mult');
  if (w200El) w200El.textContent = cc.ma200w ? fmtUsd(cc.ma200w, 0) : '--';
  if (w200MultEl) w200MultEl.textContent = cc.w200_multiple != null ? `現價倍數：${cc.w200_multiple}x（≤1.1x 史詩抄底）` : '--';

  const mayerEl = document.getElementById('cc-mayer');
  const mayerSub = document.getElementById('cc-mayer-sub');
  if (mayerEl && cc.mayer_multiple != null) {
    mayerEl.textContent = `${cc.mayer_multiple}x`;
    mayerEl.style.color = cc.mayer_multiple <= 0.8 ? '#16c784' : cc.mayer_multiple >= 2.4 ? '#ea3943' : '#f5c451';
  }
  if (mayerSub && cc.mayer_multiple != null) {
    mayerSub.textContent = cc.mayer_multiple <= 0.8 ? '🟢 極度便宜抄底區 (≤0.8)' : cc.mayer_multiple >= 2.4 ? '🔴 歷史泡沫過熱區 (≥2.4)' : '🟡 合理估值區間 (0.8–2.4)';
  }

  const piEl = document.getElementById('cc-pi');
  const piSub = document.getElementById('cc-pi-sub');
  if (piEl) piEl.textContent = cc.pi_gap_pct != null ? `${cc.pi_gap_pct >= 0 ? '+' : ''}${cc.pi_gap_pct}%` : '--';
  if (piSub) piSub.textContent = cc.ma350x2 ? `頂部線 ${fmtUsd(cc.ma350x2, 0)} ｜ 111D ${fmtUsd(cc.ma111d, 0)}` : '--';

  // 4th Halving (2024-04-20) -> est 5th Halving (2028-04-17, ~1458 days cycle)
  const hStart = Date.parse('2024-04-20T00:00:00Z');
  const hEnd = Date.parse('2028-04-17T00:00:00Z');
  const now = Date.now();
  const elapsed = Math.max(0, Math.floor((now - hStart) / 86400000));
  const remain = Math.max(0, Math.ceil((hEnd - now) / 86400000));
  const pct = Math.min(100, Math.max(0, Math.round(((now - hStart) / (hEnd - hStart)) * 100)));
  const hEl = document.getElementById('cc-halving');
  const hSub = document.getElementById('cc-halving-sub');
  if (hEl) hEl.textContent = `${pct}%`;
  if (hSub) hSub.textContent = `已過 ${elapsed} 天 ｜ 距下次減半約 ${remain} 天`;

  const btcM = d.crypto?.majors?.BTC || {};
  const btcDeriv = (d.crypto?.derivatives?.coins || []).find((x) => x.sym === 'BTC') || {};
  const crFg = d.fear_greed?.crypto?.score;
  const rows = [
    {
      name: '200 週均線倍數 (Price / 200W MA)',
      cur: cc.w200_multiple != null ? `${cc.w200_multiple}x (${fmtUsd(cc.ma200w, 0)})` : '--',
      buy: '≤ 1.15x',
      sell: '≥ 3.50x',
      state: cc.w200_multiple <= 1.15 ? 'buy' : cc.w200_multiple >= 3.5 ? 'sell' : 'mid',
    },
    {
      name: 'Mayer Multiple (Price / 200D MA)',
      cur: cc.mayer_multiple != null ? `${cc.mayer_multiple}x (${fmtUsd(cc.ma200d, 0)})` : '--',
      buy: '≤ 0.80x',
      sell: '≥ 2.40x',
      state: cc.mayer_multiple <= 0.8 ? 'buy' : cc.mayer_multiple >= 2.4 ? 'sell' : 'mid',
    },
    {
      name: 'Pi Cycle Top (111D MA vs 350D×2)',
      cur: cc.pi_gap_pct != null ? `差距 ${cc.pi_gap_pct}%` : '--',
      buy: '≤ -40%',
      sell: '≥ 0% (黃金交叉)',
      state: cc.pi_gap_pct <= -40 ? 'buy' : cc.pi_gap_pct >= 0 ? 'sell' : 'mid',
    },
    {
      name: 'BTC 距 52 週高點回撤幅度',
      cur: Number.isFinite(btcM.drawdown_pct) ? `${btcM.drawdown_pct.toFixed(1)}%` : '--',
      buy: '≤ -45%',
      sell: '0% (創歷史高)',
      state: btcM.drawdown_pct <= -45 ? 'buy' : btcM.drawdown_pct >= -5 ? 'sell' : 'mid',
    },
    {
      name: '加密貨幣恐慌貪婪指數',
      cur: Number.isFinite(crFg) ? `${Math.round(crFg)} (${d.fear_greed?.crypto?.label || ''})` : '--',
      buy: '≤ 20 (極度恐慌)',
      sell: '≥ 80 (極度貪婪)',
      state: crFg <= 20 ? 'buy' : crFg >= 80 ? 'sell' : 'mid',
    },
    {
      name: 'BTC 永續合約年化資金費率',
      cur: Number.isFinite(btcDeriv.funding_ann_pct) ? `${btcDeriv.funding_ann_pct >= 0 ? '+' : ''}${btcDeriv.funding_ann_pct}%` : '--',
      buy: '≤ 0% (空頭擁擠)',
      sell: '≥ +30% (槓桿過熱)',
      state: btcDeriv.funding_ann_pct <= 0 ? 'buy' : btcDeriv.funding_ann_pct >= 30 ? 'sell' : 'mid',
    },
  ];
  const buyHits = rows.filter((r) => r.state === 'buy').length;
  const sellHits = rows.filter((r) => r.state === 'sell').length;
  const badge = document.getElementById('cc-regime-badge');
  if (badge) {
    badge.textContent = buyHits >= 3 ? `🟢 抄底區間 (${buyHits}/6 觸發)` : sellHits >= 2 ? `🔴 逃頂警戒 (${sellHits}/6 觸發)` : `🟡 週期中段 (${buyHits} 抄底 / ${sellHits} 逃頂)`;
  }

  const tb = document.querySelector('#cc-indicators-table tbody');
  if (tb) {
    tb.innerHTML = rows
      .map((r) => {
        const stTxt = r.state === 'buy' ? '🟢 進入抄底區' : r.state === 'sell' ? '🔴 觸發逃頂警戒' : '⚪ 中性觀察';
        const stCls = r.state === 'buy' ? 'pos' : r.state === 'sell' ? 'neg' : '';
        return `<tr>
          <td style="font-family:inherit;font-weight:600;color:#eef3fb">${r.name}</td>
          <td class="mono">${r.cur}</td>
          <td class="mono pos">${r.buy}</td>
          <td class="mono neg">${r.sell}</td>
          <td class="${stCls}" style="font-family:inherit;font-weight:700">${stTxt}</td>
        </tr>`;
      })
      .join('');
  }

  if (STATE.page === 'crypto-cycle') {
    requestAnimationFrame(() => drawCryptoCycleChart(d));
  }
}

function drawCryptoCycleChart(d) {
  const ch = fcChart('cc-cycle-chart');
  if (!ch) return;
  const h = d?.crypto?.btc_cycle?.history || [];
  if (!h.length) { ch.clear(); return; }
  ch.setOption({
    animation: false,
    backgroundColor: 'transparent',
    textStyle: { color: '#8b97ad' },
    legend: { top: 0, textStyle: { color: '#c9d2e3' } },
    tooltip: { trigger: 'axis', backgroundColor: '#121722', borderColor: '#222b3d', textStyle: { color: '#e8edf5' }, valueFormatter: (v) => (Number.isFinite(v) ? '$' + Math.round(v).toLocaleString('en-US') : '--') },
    grid: { left: 66, right: 24, top: 40, bottom: 54 },
    dataZoom: [{ type: 'inside' }, { type: 'slider', height: 18, bottom: 8, borderColor: '#222b3d', textStyle: { color: '#8b97ad' } }],
    xAxis: { type: 'category', data: h.map((r) => r.date), axisLine: { lineStyle: { color: '#222b3d' } }, axisLabel: { color: '#8b97ad' } },
    yAxis: {
      type: STATE.ccLog ? 'log' : 'value',
      scale: true,
      splitLine: { lineStyle: { color: '#1b2333' } },
      axisLabel: { color: '#8b97ad', formatter: (v) => (v >= 1000 ? '$' + (v / 1000).toFixed(0) + 'k' : '$' + v) },
    },
    series: [
      { name: 'BTC 價格', type: 'line', data: h.map((r) => r.close), showSymbol: false, lineStyle: { color: '#f5c451', width: 2 } },
      { name: '200W 週線鐵板底', type: 'line', data: h.map((r) => r.ma200w), showSymbol: false, lineStyle: { color: '#16c784', width: 2 } },
      { name: '200D 年線', type: 'line', data: h.map((r) => r.ma200d), showSymbol: false, lineStyle: { color: '#38bdf8', width: 1.5, type: 'dashed' } },
      { name: 'Pi Cycle 頂部線 (350D×2)', type: 'line', data: h.map((r) => r.ma350x2), showSymbol: false, lineStyle: { color: '#ea3943', width: 1.5, type: 'dotted' } },
    ],
  }, true);
}

function renderNewsCardHtml(it) {
  const safeUrl = /^https?:\/\//i.test(it.url || '') ? it.url : '#';
  const rel = formatRelativeTime(it.published_at) || formatNewsDate(it.published_at);
  const col = it.color || '#f5c451';
  return `<a class="vip-item" href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer">
    <div class="vip-item-top">
      <span class="vip-tag" style="color:${escapeHtml(col)};background:${escapeHtml(col)}1f;border:1px solid ${escapeHtml(col)}4d">${escapeHtml(it.tag || '快訊')}</span>
      <span class="vip-time mono">${escapeHtml(rel)}</span>
    </div>
    <div class="vip-title">${escapeHtml(it.title || '')}</div>
    ${it.summary ? `<div class="card-note" style="margin:0">${escapeHtml(it.summary)}</div>` : ''}
    <div class="vip-meta mono"><span>${escapeHtml(it.source || '')}</span><span>原文 ↗</span></div>
  </a>`;
}

function renderMarketNewsPages(d) {
  if (!d) return;
  const allNews = Array.isArray(d.news) ? d.news : [];
  const allVip = Array.isArray(d.vip_feed) ? d.vip_feed : [];
  const crNews = Array.isArray(d.crypto_news) ? d.crypto_news : [];

  // 1. Taiwan Market News (#tw-news)
  const twItems = [
    ...allNews.filter((n) => n.category === '台股').map((n) => ({ tag: '台股', color: '#f5c451', title: n.title, summary: n.summary, source: n.source, url: n.url, published_at: n.published_at })),
    ...allVip.filter((v) => v.cat === 'tech').map((v) => ({ tag: v.tag || '半導體', color: '#a78bfa', title: v.title, source: v.source, url: v.url, published_at: v.published_at })),
  ];
  const twGrid = document.getElementById('tw-news-grid');
  const twBadge = document.getElementById('tw-news-badge');
  if (twBadge) twBadge.textContent = `共 ${twItems.length} 則即時快訊`;
  if (twGrid) twGrid.innerHTML = twItems.length ? twItems.map(renderNewsCardHtml).join('') : '<div class="news-empty">目前暫無最新台股新聞</div>';

  // 2. US Market News (#us-news)
  const usItems = allNews.filter((n) => n.category === '美股總經').map((n) => ({ tag: '美股總經', color: '#38bdf8', title: n.title, summary: n.summary, source: n.source, url: n.url, published_at: n.published_at }));
  const usGrid = document.getElementById('us-news-grid');
  const usVip = document.getElementById('us-news-vip');
  const usBadge = document.getElementById('us-news-badge');
  if (usBadge) usBadge.textContent = `新聞 ${usItems.length} 則 ｜ 動態 ${allVip.length} 則`;
  if (usGrid) usGrid.innerHTML = usItems.length ? usItems.map(renderNewsCardHtml).join('') : '<div class="news-empty">目前暫無最新美股新聞</div>';
  if (usVip) usVip.innerHTML = allVip.length ? allVip.map(renderNewsCardHtml).join('') : '<div class="news-empty">目前暫無最新大人物動態</div>';

  // 3. Crypto News (#crypto-news)
  const crGrid = document.getElementById('crypto-news-grid');
  const crBadge = document.getElementById('crypto-news-badge');
  if (crBadge) crBadge.textContent = `共 ${crNews.length} 則即時快訊`;
  if (crGrid) crGrid.innerHTML = crNews.length ? crNews.map(renderNewsCardHtml).join('') : '<div class="news-empty">目前暫無最新加密貨幣新聞</div>';
}
