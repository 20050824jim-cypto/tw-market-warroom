#!/usr/bin/env node
/**
 * Taiwan Market War Room — Automated Data Fetcher (Zero external dependencies, Node 20+)
 * Sources:
 *  - TWSE BFI82U & FinMind (Three Major Institutional Investors cash market)
 *  - TAIFEX OpenAPI (Futures Institutional OI, Daily Futures OI for Retail Ratio, Put/Call Ratio)
 *  - TWSE MI_MARGN (Listed Margin Balance)
 *  - Yahoo Finance v8 Chart API (^TWII 1D/1W, ^VIX, ^TNX, DX-Y.NYB, TWD=X, ^SOX, TSM, GC=F)
 *  - FRED Public CSV (PCEPILFE Core PCE YoY, DFF EFFR, BAMLH0A0HYM2 HY Spread)
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_PATH = path.resolve(__dirname, '../data/market_data.json');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

async function fetchJSON(url, timeoutMs = 12000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': UA, Accept: 'application/json,text/plain,*/*' },
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(t);
  }
}

async function fetchText(url, timeoutMs = 12000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': UA },
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } finally {
    clearTimeout(t);
  }
}

function num(v) {
  if (v === null || v === undefined || v === '') return null;
  const s = String(v).replace(/,/g, '').trim();
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function round(v, d = 2) {
  if (v === null || v === undefined || !Number.isFinite(v)) return null;
  const f = 10 ** d;
  return Math.round(v * f) / f;
}

function fmtDate(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function calcEMA(values, period) {
  const out = new Array(values.length).fill(null);
  if (values.length < period) return out;
  let sum = 0;
  for (let i = 0; i < period; i++) sum += values[i];
  let ema = sum / period;
  out[period - 1] = ema;
  const k = 2 / (period + 1);
  for (let i = period; i < values.length; i++) {
    ema = values[i] * k + ema * (1 - k);
    out[i] = ema;
  }
  return out;
}

function calcSMA(values, period) {
  if (values.length < period) return null;
  let s = 0;
  for (let i = values.length - period; i < values.length; i++) s += values[i];
  return s / period;
}

function calcRSI(values, period = 14) {
  if (values.length <= period) return null;
  let gains = 0;
  let losses = 0;
  for (let i = 1; i <= period; i++) {
    const diff = values[i] - values[i - 1];
    if (diff >= 0) gains += diff;
    else losses -= diff;
  }
  let avgGain = gains / period;
  let avgLoss = losses / period;
  for (let i = period + 1; i < values.length; i++) {
    const diff = values[i] - values[i - 1];
    const g = diff > 0 ? diff : 0;
    const l = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + g) / period;
    avgLoss = (avgLoss * (period - 1) + l) / period;
  }
  if (avgLoss === 0) return 100;
  const rs = avgGain / avgLoss;
  return 100 - 100 / (1 + rs);
}

// 1. Yahoo Finance Chart Fetcher
async function fetchYahooSeries(symbol, range = '1y', interval = '1d') {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=${range}&interval=${interval}`;
  const j = await fetchJSON(url);
  const r = j?.chart?.result?.[0];
  if (!r) throw new Error(`No Yahoo data for ${symbol}`);
  const ts = r.timestamp || [];
  const q = r.indicators?.quote?.[0] || {};
  const closes = q.close || [];
  const highs = q.high || [];
  const lows = q.low || [];
  const rows = [];
  for (let i = 0; i < ts.length; i++) {
    const c = closes[i];
    if (c === null || c === undefined || !Number.isFinite(c)) continue;
    const d = new Date(ts[i] * 1000);
    // Use Asia/Taipei date for TW symbols, UTC/NY for US
    const iso = d.toISOString().slice(0, 10);
    rows.push({
      date: iso,
      close: c,
      high: Number.isFinite(highs[i]) ? highs[i] : c,
      low: Number.isFinite(lows[i]) ? lows[i] : c,
      volume: Number.isFinite((q.volume || [])[i]) ? q.volume[i] : null,
    });
  }
  return {
    meta: r.meta || {},
    rows,
  };
}

// 2. FinMind Three Major Institutional Investors (Daily, 2 years)
async function fetchFinMindInstitutional() {
  const now = new Date();
  const start = new Date(now);
  start.setFullYear(start.getFullYear() - 2);
  const url = `https://api.finmindtrade.com/api/v4/data?dataset=TaiwanStockTotalInstitutionalInvestors&start_date=${fmtDate(start)}&end_date=${fmtDate(now)}`;
  const j = await fetchJSON(url, 15000);
  if (j?.status !== 200 || !Array.isArray(j.data)) {
    throw new Error(`FinMind error: ${j?.msg || 'bad status'}`);
  }
  const byDate = new Map();
  for (const row of j.data) {
    const d = row.date;
    if (!d) continue;
    if (!byDate.has(d)) {
      byDate.set(d, { date: d, foreign: 0, trust: 0, dealer_self: 0, dealer_hedge: 0 });
    }
    const rec = byDate.get(d);
    const netYi = ((num(row.buy) || 0) - (num(row.sell) || 0)) / 1e8; // 億元
    const name = row.name || '';
    if (name === 'Foreign_Investor') rec.foreign += netYi;
    else if (name === 'Investment_Trust') rec.trust += netYi;
    else if (name === 'Dealer_self') rec.dealer_self += netYi;
    else if (name === 'Dealer_Hedging') rec.dealer_hedge += netYi;
  }
  const out = [];
  for (const rec of byDate.values()) {
    const dealer_total = rec.dealer_self + rec.dealer_hedge;
    const total = rec.foreign + rec.trust + dealer_total;
    out.push({
      date: rec.date,
      foreign: round(rec.foreign, 2),
      trust: round(rec.trust, 2),
      dealer_self: round(rec.dealer_self, 2),
      dealer_hedge: round(rec.dealer_hedge, 2),
      dealer_total: round(dealer_total, 2),
      total: round(total, 2),
    });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

// 3. TWSE BFI82U recent days supplement (in case FinMind lags by 1 day)
async function fetchTwseBfiRecent(daysBack = 10) {
  const out = [];
  const today = new Date();
  for (let i = 0; i < daysBack; i++) {
    const d = new Date(today);
    d.setDate(today.getDate() - i);
    const dow = d.getDay();
    if (dow === 0 || dow === 6) continue;
    const iso = fmtDate(d);
    const ymd = iso.replace(/-/g, '');
    try {
      const j = await fetchJSON(`https://www.twse.com.tw/rwd/zh/fund/BFI82U?type=day&dayDate=${ymd}&response=json`, 8000);
      if (j?.stat !== 'OK' || !Array.isArray(j.data)) continue;
      let foreign = 0, trust = 0, dealer_self = 0, dealer_hedge = 0;
      for (const row of j.data) {
        const label = String(row[0] || '');
        const netYi = (num(row[3]) || 0) / 1e8;
        if (label.includes('外資及陸資(不含外資自營商)')) foreign = netYi;
        else if (label.includes('投信')) trust = netYi;
        else if (label.includes('自營商(自行買賣)')) dealer_self = netYi;
        else if (label.includes('自營商(避險)')) dealer_hedge = netYi;
      }
      const dealer_total = dealer_self + dealer_hedge;
      const total = foreign + trust + dealer_total;
      out.push({
        date: iso,
        foreign: round(foreign, 2),
        trust: round(trust, 2),
        dealer_self: round(dealer_self, 2),
        dealer_hedge: round(dealer_hedge, 2),
        dealer_total: round(dealer_total, 2),
        total: round(total, 2),
      });
    } catch {
      // ignore holidays or timeouts
    }
  }
  return out;
}

// 4. TAIFEX Futures OI & Put/Call Ratio (Primary: FinMind + TAIFEX CSV for same-day updates; Fallback: TAIFEX OpenAPI)
async function fetchTaifexData() {
  const result = {
    date: null,
    tx_foreign_long: null,
    tx_foreign_short: null,
    tx_foreign_net: null,
    mtx_retail_ratio: null,
    mtx_retail_net: null,
    tmf_retail_ratio: null,
    pc_ratio: null,
    put_oi: null,
    call_oi: null,
  };

  const now = new Date();
  const start = new Date(now);
  start.setDate(now.getDate() - 10);
  const startIso = fmtDate(start);
  const endIso = fmtDate(now);

  // 4A. Primary: FinMind Futures Institutional OI & Total Market OI (same-day 15:30 updates)
  try {
    const [txInst, mtxInst, tmfInst, mtxDaily, tmfDaily] = await Promise.all([
      fetchJSON(`https://api.finmindtrade.com/api/v4/data?dataset=TaiwanFuturesInstitutionalInvestors&data_id=TX&start_date=${startIso}&end_date=${endIso}`, 12000),
      fetchJSON(`https://api.finmindtrade.com/api/v4/data?dataset=TaiwanFuturesInstitutionalInvestors&data_id=MTX&start_date=${startIso}&end_date=${endIso}`, 12000),
      fetchJSON(`https://api.finmindtrade.com/api/v4/data?dataset=TaiwanFuturesInstitutionalInvestors&data_id=TMF&start_date=${startIso}&end_date=${endIso}`, 12000),
      fetchJSON(`https://api.finmindtrade.com/api/v4/data?dataset=TaiwanFuturesDaily&data_id=MTX&start_date=${startIso}&end_date=${endIso}`, 12000),
      fetchJSON(`https://api.finmindtrade.com/api/v4/data?dataset=TaiwanFuturesDaily&data_id=TMF&start_date=${startIso}&end_date=${endIso}`, 12000),
    ]);

    const txRows = Array.isArray(txInst?.data) ? txInst.data : [];
    if (txRows.length > 0) {
      const latestDate = txRows.reduce((m, r) => (r.date > m ? r.date : m), '');
      result.date = latestDate;
      const foreignTx = txRows.find((r) => r.date === latestDate && String(r.institutional_investors || '').includes('外資'));
      if (foreignTx) {
        const l = num(foreignTx.long_open_interest_balance_volume) || 0;
        const s = num(foreignTx.short_open_interest_balance_volume) || 0;
        result.tx_foreign_long = l;
        result.tx_foreign_short = s;
        result.tx_foreign_net = l - s;
      }

      // MTX Retail Long/Short Ratio
      const mtxInstDay = (mtxInst?.data || []).filter((r) => r.date === latestDate);
      const mtxDailyDay = (mtxDaily?.data || []).filter(
        (r) => r.date === latestDate && r.trading_session === 'position' && !String(r.contract_date || '').includes('/')
      );
      if (mtxInstDay.length > 0 && mtxDailyDay.length > 0) {
        const mtxInstNet = mtxInstDay.reduce(
          (acc, r) => acc + ((num(r.long_open_interest_balance_volume) || 0) - (num(r.short_open_interest_balance_volume) || 0)),
          0
        );
        const mtxTotalOi = mtxDailyDay.reduce((acc, r) => acc + (num(r.open_interest) || 0), 0);
        result.mtx_retail_net = -mtxInstNet;
        if (mtxTotalOi > 0) result.mtx_retail_ratio = round((-mtxInstNet / mtxTotalOi) * 100, 2);
      }

      // TMF Retail Long/Short Ratio
      const tmfInstDay = (tmfInst?.data || []).filter((r) => r.date === latestDate);
      const tmfDailyDay = (tmfDaily?.data || []).filter(
        (r) => r.date === latestDate && r.trading_session === 'position' && !String(r.contract_date || '').includes('/')
      );
      if (tmfInstDay.length > 0 && tmfDailyDay.length > 0) {
        const tmfInstNet = tmfInstDay.reduce(
          (acc, r) => acc + ((num(r.long_open_interest_balance_volume) || 0) - (num(r.short_open_interest_balance_volume) || 0)),
          0
        );
        const tmfTotalOi = tmfDailyDay.reduce((acc, r) => acc + (num(r.open_interest) || 0), 0);
        if (tmfTotalOi > 0) result.tmf_retail_ratio = round((-tmfInstNet / tmfTotalOi) * 100, 2);
      }
      console.log(`[OK] FinMind TAIFEX futures (${latestDate}): TX=${result.tx_foreign_net}, MTX=${result.mtx_retail_ratio}%, TMF=${result.tmf_retail_ratio}%`);
    }
  } catch (e) {
    console.warn('[WARN] FinMind TAIFEX futures:', e.message);
  }

  // 4B. Primary: TAIFEX Official PC Ratio CSV (same-day updates)
  try {
    const startSlash = startIso.replace(/-/g, '/');
    const endSlash = endIso.replace(/-/g, '/');
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 12000);
    const res = await fetch('https://www.taifex.com.tw/cht/3/pcRatioDown', {
      method: 'POST',
      headers: { 'User-Agent': UA, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `queryStartDate=${startSlash}&queryEndDate=${endSlash}`,
      signal: ctrl.signal,
    });
    clearTimeout(timer);
    if (res.ok) {
      const txt = await res.text();
      const lines = txt.split(/\r?\n/).filter((l) => /^\d{4}\/\d{1,2}\/\d{1,2},/.test(l.trim()));
      if (lines.length > 0) {
        const cols = lines[0].split(',');
        // Date, PutVol, CallVol, VolRatio%, PutOI, CallOI, OIRatio%
        const pOi = num(cols[4]);
        const cOi = num(cols[5]);
        const pcR = num(cols[6]);
        if (pcR !== null) {
          result.put_oi = pOi;
          result.call_oi = cOi;
          result.pc_ratio = pcR;
          console.log(`[OK] TAIFEX PC CSV (${cols[0]}): P/C=${pcR}% (Put=${pOi}, Call=${cOi})`);
        }
      }
    }
  } catch (e) {
    console.warn('[WARN] TAIFEX PC CSV:', e.message);
  }

  // 4C. Fallback: TAIFEX OpenAPI (only if primary failed)
  if (result.tx_foreign_net === null) {
    try {
      const fut = await fetchJSON('https://openapi.taifex.com.tw/v1/MarketDataOfMajorInstitutionalTradersDetailsOfFuturesContractsBytheDate', 12000);
      if (Array.isArray(fut) && fut.length > 0) {
        let mtxInstNet = 0;
        let tmfInstNet = 0;
        for (const r of fut) {
          const name = String(r.ContractCode || r.ContractName || r['商品名稱'] || '');
          const id = String(r.Item || r.Identity || r['身份別'] || '');
          const dt = String(r.Date || r['日期'] || '');
          if (dt && !result.date) {
            result.date = dt.length === 8 ? `${dt.slice(0, 4)}-${dt.slice(4, 6)}-${dt.slice(6, 8)}` : dt.replace(/\//g, '-');
          }
          const longOi = num(r['OpenInterest(Long)'] ?? r.OpenInterestLong ?? r['多方未平倉口數']);
          const shortOi = num(r['OpenInterest(Short)'] ?? r.OpenInterestShort ?? r['空方未平倉口數']);
          const netOi = num(r['OpenInterest(Net)'] ?? r.OpenInterestNet ?? r['多空淨額未平倉口數']);

          if (name.includes('臺股期貨') && (id.includes('外資') || id.includes('Foreign'))) {
            result.tx_foreign_long = longOi;
            result.tx_foreign_short = shortOi;
            result.tx_foreign_net = netOi;
          }
          if (name.includes('小型臺指') && netOi !== null) mtxInstNet += netOi;
          if (name.includes('微型臺指') && netOi !== null) tmfInstNet += netOi;
        }
        result.mtx_retail_net = -mtxInstNet;
      }
    } catch (e) {
      console.warn('[WARN] TAIFEX OpenAPI fallback:', e.message);
    }
  }

  if (result.pc_ratio === null) {
    try {
      const pc = await fetchJSON('https://openapi.taifex.com.tw/v1/PutCallRatio', 12000);
      if (Array.isArray(pc) && pc.length > 0) {
        const latest = pc[0];
        result.pc_ratio = num(latest.PutCallOIRatio ?? latest['買賣權未平倉量比率%']);
        result.put_oi = num(latest.PutOI ?? latest['賣權未平倉量']);
        result.call_oi = num(latest.CallOI ?? latest['買權未平倉量']);
      }
    } catch (e) {
      console.warn('[WARN] TAIFEX PutCallRatio fallback:', e.message);
    }
  }

  return result;
}

// 4D. Historical Foreign TX Futures OI (FinMind, backfill from 2020-01-01 or incremental 20d)
async function fetchForeignTxHistory(existingRows = []) {
  const now = new Date();
  let startIso = '2020-01-01';
  if (Array.isArray(existingRows) && existingRows.length >= 400) {
    const start = new Date(now);
    start.setDate(now.getDate() - 20);
    startIso = fmtDate(start);
  }
  const endIso = fmtDate(now);
  const url = `https://api.finmindtrade.com/api/v4/data?dataset=TaiwanFuturesInstitutionalInvestors&data_id=TX&start_date=${startIso}&end_date=${endIso}`;
  const json = await fetchJSON(url, 25000);
  const rows = Array.isArray(json?.data) ? json.data : [];
  const out = [];
  for (const r of rows) {
    if (!String(r.institutional_investors || '').includes('外資')) continue;
    const longOi = num(r.long_open_interest_balance_volume);
    const shortOi = num(r.short_open_interest_balance_volume);
    if (longOi === null || shortOi === null) continue;
    out.push({
      date: r.date,
      long_oi: Math.round(longOi),
      short_oi: Math.round(shortOi),
      net_oi: Math.round(longOi - shortOi),
    });
  }
  return out;
}

// 5. TWSE Margin Balance
async function fetchTwseMargin() {
  try {
    const j = await fetchJSON('https://www.twse.com.tw/rwd/zh/marginTrading/MI_MARGN?response=json', 10000);
    const tables = j?.tables || [];
    for (const t of tables) {
      for (const row of t.data || []) {
        if (String(row[0] || '').includes('融資金額')) {
          const balK = num(row[5]); // 千元
          const prevK = num(row[4]);
          if (balK !== null) {
            return {
              margin_balance_yi: round(balK / 1e5, 2), // 千元 -> 億元
              margin_change_yi: prevK !== null ? round((balK - prevK) / 1e5, 2) : null,
            };
          }
        }
      }
    }
  } catch (e) {
    console.warn('[WARN] TWSE MI_MARGN:', e.message);
  }
  return null;
}

// Downsample older daily series to weekly (last point of each ISO week) while keeping last 365 days daily
function compactMacroHistory(points) {
  if (!Array.isArray(points) || points.length <= 400) return points || [];
  const lastDate = new Date(`${points[points.length - 1].date}T00:00:00Z`).getTime();
  const cutoff = lastDate - 365 * 86400000;
  const oldByWeek = new Map();
  const recent = [];
  for (const p of points) {
    const ts = new Date(`${p.date}T00:00:00Z`).getTime();
    if (ts >= cutoff) {
      recent.push(p);
    } else {
      const d = new Date(ts);
      const day = d.getUTCDay() || 7;
      d.setUTCDate(d.getUTCDate() - day + 1);
      oldByWeek.set(d.toISOString().slice(0, 10), p);
    }
  }
  return [...oldByWeek.values(), ...recent];
}

// 6. FRED Public CSV Fetcher (returns latest + full history array)
async function fetchFredSeries(seriesId, { yoy = false, maxPoints = 9999, weekdaysOnly = false } = {}) {
  const csv = await fetchText(`https://fred.stlouisfed.org/graph/fredgraph.csv?id=${seriesId}`, 15000);
  const lines = csv.trim().split('\n').slice(1);
  const pts = [];
  for (const line of lines) {
    const [date, val] = line.split(',');
    const n = num(val);
    if (date && n !== null) pts.push({ date: date.trim(), value: n });
  }
  if (pts.length === 0) return null;

  if (!yoy) {
    const last = pts[pts.length - 1];
    const prev = pts.length >= 2 ? pts[pts.length - 2] : null;
    const filtered = weekdaysOnly
      ? pts.filter((p) => {
          const dow = new Date(`${p.date}T00:00:00Z`).getUTCDay();
          return dow !== 0 && dow !== 6;
        })
      : pts;
    const mapped = filtered.map((p) => ({
      date: p.date,
      value: round(p.value, 2),
    }));
    const history = compactMacroHistory(mapped).slice(-maxPoints);
    return {
      latest: {
        date: last.date,
        value: round(last.value, 2),
        change: prev ? round(last.value - prev.value, 2) : null,
      },
      history,
    };
  }

  // Monthly YoY (12 observations back)
  if (pts.length < 13) return null;
  const yoyPts = [];
  for (let i = 12; i < pts.length; i++) {
    const yrAgo = pts[i - 12];
    if (yrAgo.value > 0) {
      const yoyVal = ((pts[i].value - yrAgo.value) / yrAgo.value) * 100;
      yoyPts.push({ date: pts[i].date, value: round(yoyVal, 2) });
    }
  }
  if (yoyPts.length === 0) return null;
  const last = yoyPts[yoyPts.length - 1];
  const prev = yoyPts.length >= 2 ? yoyPts[yoyPts.length - 2] : null;
  return {
    latest: {
      date: last.date,
      value: last.value,
      change: prev ? round(last.value - prev.value, 2) : null,
    },
    history: yoyPts.slice(-maxPoints),
  };
}

// 7. CME FedWatch Dynamic Calculator from Yahoo Finance 30-Day Fed Funds Futures (ZQ)
const FED_CURRENT_RANGE_BPS = [400, 425];
const FED_CURRENT_RANGE_LABEL = '4.00% - 4.25%';
const FED_DOT_PLOT_2027_MEDIAN = 4.625;

// All 13 CME 30-Day Fed Fund Futures contracts (Dec 2026 - Dec 2027)
const ZQ_CONTRACTS = [
  { code: 'ZQZ6', symbol: 'ZQZ26.CBT', fallbackPrice: 95.935 },
  { code: 'ZQF7', symbol: 'ZQF27.CBT', fallbackPrice: 95.835 },
  { code: 'ZQG7', symbol: 'ZQG27.CBT', fallbackPrice: 95.650 },
  { code: 'ZQH7', symbol: 'ZQH27.CBT', fallbackPrice: 95.555 },
  { code: 'ZQJ7', symbol: 'ZQJ27.CBT', fallbackPrice: 95.450 },
  { code: 'ZQK7', symbol: 'ZQK27.CBT', fallbackPrice: 95.375 },
  { code: 'ZQM7', symbol: 'ZQM27.CBT', fallbackPrice: 95.305 },
  { code: 'ZQN7', symbol: 'ZQN27.CBT', fallbackPrice: 95.275 },
  { code: 'ZQQ7', symbol: 'ZQQ27.CBT', fallbackPrice: 95.245 },
  { code: 'ZQU7', symbol: 'ZQU27.CBT', fallbackPrice: 95.245 },
  { code: 'ZQV7', symbol: 'ZQV27.CBT', fallbackPrice: 95.245 },
  { code: 'ZQX7', symbol: 'ZQX27.CBT', fallbackPrice: 95.270 },
  { code: 'ZQZ7', symbol: 'ZQZ27.CBT', fallbackPrice: 95.295 },
];
const ZQ_SYMBOLS = ZQ_CONTRACTS.map((c) => c.symbol);

// Official 2027 FOMC decision dates (no Dec 2027 meeting; Nov 16-17 is final 2027 SEP meeting)
const FOMC_2027_MEETINGS = [
  { date: '2027-01-27', label: '2027/01 (1/27)', mode: 'clean', sym: 'ZQG27.CBT', fallbackRate: 4.350 },
  { date: '2027-03-17', label: '2027/03 (3/17)', mode: 'split', sym: 'ZQH27.CBT', prevSym: 'ZQG27.CBT', daysInMonth: 31, meetingDay: 17, fallbackRate: 4.549 },
  { date: '2027-04-28', label: '2027/04 (4/28)', mode: 'clean', sym: 'ZQK27.CBT', fallbackRate: 4.625 },
  { date: '2027-06-09', label: '2027/06 (6/9)',  mode: 'split', sym: 'ZQM27.CBT', prevSym: 'ZQK27.CBT', daysInMonth: 30, meetingDay: 9,  fallbackRate: 4.725 },
  { date: '2027-07-28', label: '2027/07 (7/28)', mode: 'clean', sym: 'ZQQ27.CBT', fallbackRate: 4.755 },
  { date: '2027-09-15', label: '2027/09 (9/15)', mode: 'clean', sym: 'ZQV27.CBT', fallbackRate: 4.755 },
  { date: '2027-11-17', label: '2027/11 (11/17)', mode: 'clean', sym: 'ZQZ27.CBT', fallbackRate: 4.705 },
];

// 2022-2026 FOMC Rate Decisions (chronological)
const FED_PRIOR_HIKES = [
  { date: '2022-03-16', change_bps: 25,  range: '0.25%-0.50%', mid: 0.375 },
  { date: '2022-05-04', change_bps: 50,  range: '0.75%-1.00%', mid: 0.875 },
  { date: '2022-06-15', change_bps: 75,  range: '1.50%-1.75%', mid: 1.625 },
  { date: '2022-07-27', change_bps: 75,  range: '2.25%-2.50%', mid: 2.375 },
  { date: '2022-09-21', change_bps: 75,  range: '3.00%-3.25%', mid: 3.125 },
  { date: '2022-11-02', change_bps: 75,  range: '3.75%-4.00%', mid: 3.875 },
  { date: '2022-12-14', change_bps: 50,  range: '4.25%-4.50%', mid: 4.375 },
  { date: '2023-02-01', change_bps: 25,  range: '4.50%-4.75%', mid: 4.625 },
  { date: '2023-03-22', change_bps: 25,  range: '4.75%-5.00%', mid: 4.875 },
  { date: '2023-05-03', change_bps: 25,  range: '5.00%-5.25%', mid: 5.125 },
  { date: '2023-07-26', change_bps: 25,  range: '5.25%-5.50%', mid: 5.375 },
  { date: '2024-09-18', change_bps: -50, range: '4.75%-5.00%', mid: 4.875 },
  { date: '2024-11-07', change_bps: -25, range: '4.50%-4.75%', mid: 4.625 },
  { date: '2024-12-18', change_bps: -25, range: '4.25%-4.50%', mid: 4.375 },
  { date: '2025-09-17', change_bps: -25, range: '4.00%-4.25%', mid: 4.125 },
  { date: '2025-10-29', change_bps: -25, range: '3.75%-4.00%', mid: 3.875 },
  { date: '2025-12-10', change_bps: -25, range: '3.50%-3.75%', mid: 3.625 },
  { date: '2026-09-16', change_bps: 25,  range: '3.75%-4.00%', mid: 3.875 },
  { date: '2026-12-09', change_bps: 25,  range: '4.00%-4.25%', mid: 4.125 },
];

// Dec 2026 FOMC SEP Dot Plot (19 participants per horizon)
const FED_DOT_PLOT = {
  as_of: '2026-12-09',
  participants: 19,
  years: ['2026', '2027', '2028', 'Longer Run'],
  medians: {
    '2026': 4.125,
    '2027': 4.625,
    '2028': 4.125,
    'Longer Run': 3.25,
  },
  dots: {
    '2026': [
      { rate: 3.875, count: 2 },
      { rate: 4.125, count: 15 },
      { rate: 4.375, count: 2 },
    ],
    '2027': [
      { rate: 4.125, count: 2 },
      { rate: 4.375, count: 4 },
      { rate: 4.625, count: 7 },
      { rate: 4.875, count: 4 },
      { rate: 5.125, count: 2 },
    ],
    '2028': [
      { rate: 3.625, count: 2 },
      { rate: 3.875, count: 4 },
      { rate: 4.125, count: 6 },
      { rate: 4.375, count: 4 },
      { rate: 4.625, count: 3 },
    ],
    'Longer Run': [
      { rate: 2.75, count: 2 },
      { rate: 3.00, count: 5 },
      { rate: 3.25, count: 6 },
      { rate: 3.50, count: 4 },
      { rate: 3.75, count: 2 },
    ],
  },
};

function calcMeetingImpliedFromZq(m, zqMap, offsetFromEnd = 0) {
  const getRate = (sym) => {
    const arr = zqMap.get(sym);
    if (!arr || arr.length === 0) return null;
    const idx = arr.length - 1 - offsetFromEnd;
    if (idx < 0) return null;
    return 100 - arr[idx].close;
  };
  const rCurr = getRate(m.sym);
  if (rCurr === null) return null;
  if (m.mode === 'clean') return rCurr;
  const rPrev = getRate(m.prevSym);
  if (rPrev === null) return rCurr;
  const daysAfter = m.daysInMonth - m.meetingDay;
  return (rCurr * m.daysInMonth - rPrev * m.meetingDay) / daysAfter;
}

function convolveMeetingDists(ratesArr, baseEffr) {
  let dist = new Map([[0, 1.0]]);
  let prevRate = baseEffr;
  return ratesArr.map((rate) => {
    const delta = rate - prevRate;
    const steps = delta / 0.25;
    const loStep = Math.floor(steps);
    const hiStep = loStep + 1;
    const pHi = Math.max(0, Math.min(1, steps - loStep));
    const pLo = 1 - pHi;

    const nextDist = new Map();
    for (const [k, p] of dist.entries()) {
      if (p <= 1e-6) continue;
      if (pLo > 1e-6) nextDist.set(k + loStep, (nextDist.get(k + loStep) || 0) + p * pLo);
      if (pHi > 1e-6) nextDist.set(k + hiStep, (nextDist.get(k + hiStep) || 0) + p * pHi);
    }
    dist = nextDist;
    prevRate = rate;
    return new Map(dist);
  });
}

function directAggregatedDists(ratesArr, baseEffr) {
  return ratesArr.map((rate) => {
    const steps = (rate - baseEffr) / 0.25;
    const loStep = Math.floor(steps);
    const hiStep = loStep + 1;
    const pHi = Math.max(0, Math.min(1, steps - loStep));
    const pLo = 1 - pHi;
    const d = new Map();
    if (pLo > 1e-6) d.set(loStep, pLo);
    if (pHi > 1e-6) d.set(hiStep, pHi);
    return d;
  });
}

function distMapToProbs(d, sortedSteps, buckets) {
  const probs = {};
  let sum = 0;
  let maxKey = buckets[0];
  let maxVal = -1;
  for (let i = 0; i < sortedSteps.length; i++) {
    const k = sortedSteps[i];
    const bLabel = buckets[i];
    const pct = round((d.get(k) || 0) * 100, 1);
    probs[bLabel] = pct;
    sum += pct;
    if (pct > maxVal) {
      maxVal = pct;
      maxKey = bLabel;
    }
  }
  const drift = round(100 - sum, 1);
  if (drift !== 0 && maxKey) {
    probs[maxKey] = round(Math.max(0, probs[maxKey] + drift), 1);
  }
  return probs;
}

function buildFedRatesFromZq(zqMap, effr) {
  const baseLow = FED_CURRENT_RANGE_BPS[0];
  const baseEffr = Number.isFinite(effr) ? effr : 4.14;
  let liveCount = 0;

  // 1. All 13 ZQ quotes
  const zq_quotes = ZQ_CONTRACTS.map((c) => {
    const rows = zqMap.get(c.symbol);
    const last = rows && rows.length > 0 ? rows[rows.length - 1] : null;
    const price = last ? round(last.close, 4) : round(c.fallbackPrice, 4);
    return {
      code: c.code,
      symbol: c.symbol,
      price,
      implied_rate: round(100 - price, 3),
    };
  });

  // 2. Compute implied post-meeting rates for now, 1d ago, and 1w (5 trading days) ago
  const rawMeetings = FOMC_2027_MEETINGS.map((m) => {
    const liveRate = calcMeetingImpliedFromZq(m, zqMap, 0);
    if (liveRate !== null) liveCount++;
    const implied = liveRate !== null ? liveRate : m.fallbackRate;
    const rate1d = calcMeetingImpliedFromZq(m, zqMap, 1);
    const rate1w = calcMeetingImpliedFromZq(m, zqMap, 5);
    const implied1d = rate1d !== null ? rate1d : implied;
    const implied1w = rate1w !== null ? rate1w : implied;
    return {
      date: m.date,
      label: m.label,
      implied_rate: round(implied, 3),
      implied_rate_1d: round(implied1d, 3),
      implied_rate_1w: round(implied1w, 3),
      change_1d: liveRate !== null && rate1d !== null ? round((liveRate - rate1d) * 100, 1) : 0,
      change_1w: liveRate !== null && rate1w !== null ? round((liveRate - rate1w) * 100, 1) : 0,
    };
  });

  const ratesNow = rawMeetings.map((m) => m.implied_rate);
  const rates1d = rawMeetings.map((m) => m.implied_rate_1d);
  const rates1w = rawMeetings.map((m) => m.implied_rate_1w);

  // Conditional (binomial tree) distributions for now, 1d ago, 1w ago
  const condNow = convolveMeetingDists(ratesNow, baseEffr);
  const cond1d = convolveMeetingDists(rates1d, baseEffr);
  const cond1w = convolveMeetingDists(rates1w, baseEffr);

  // Aggregated (direct linear split between adjacent 25bp buckets) for now, 1d ago, 1w ago
  const aggNow = directAggregatedDists(ratesNow, baseEffr);
  const agg1d = directAggregatedDists(rates1d, baseEffr);
  const agg1w = directAggregatedDists(rates1w, baseEffr);

  const allSteps = new Set([0, 1, 2, 3, 4]); // always include 400-425 through 500-525
  for (const distList of [condNow, cond1d, cond1w, aggNow, agg1d, agg1w]) {
    for (const d of distList) {
      for (const [k, p] of d.entries()) {
        if (p >= 0.001) allSteps.add(k);
      }
    }
  }
  const sortedSteps = Array.from(allSteps).sort((a, b) => a - b);
  const buckets = sortedSteps.map((k) => `${baseLow + k * 25}-${baseLow + (k + 1) * 25}`);

  const meetings = rawMeetings.map((m, idx) => ({
    date: m.date,
    label: m.label,
    implied_rate: m.implied_rate,
    change_1d: m.change_1d,
    change_1w: m.change_1w,
    probs: distMapToProbs(condNow[idx], sortedSteps, buckets),
    probs_1d_ago: distMapToProbs(cond1d[idx], sortedSteps, buckets),
    probs_1w_ago: distMapToProbs(cond1w[idx], sortedSteps, buckets),
  }));

  const aggregated_meetings = rawMeetings.map((m, idx) => ({
    date: m.date,
    label: m.label,
    implied_rate: m.implied_rate,
    change_1d: m.change_1d,
    change_1w: m.change_1w,
    probs: distMapToProbs(aggNow[idx], sortedSteps, buckets),
    probs_1d_ago: distMapToProbs(agg1d[idx], sortedSteps, buckets),
    probs_1w_ago: distMapToProbs(agg1w[idx], sortedSteps, buckets),
  }));

  // 3. Historical 30-day implied rate & hike probability from ZQG27.CBT (post-Jan-2027 contract)
  const zqgRows = zqMap.get('ZQG27.CBT') || [];
  const historical_implied = zqgRows.slice(-30).map((r) => {
    const price = round(r.close, 4);
    const implied_rate = round(100 - r.close, 3);
    const hike_prob_pct = round(Math.max(0, Math.min(100, ((implied_rate - baseEffr) / 0.25) * 100)), 1);
    return {
      date: r.date,
      price,
      implied_rate,
      hike_prob_pct,
    };
  });

  return {
    current_range_bps: FED_CURRENT_RANGE_BPS,
    current_range_label: FED_CURRENT_RANGE_LABEL,
    effr: round(baseEffr, 2),
    next_meeting_date: FOMC_2027_MEETINGS[0].date,
    dot_plot_2027_median: FED_DOT_PLOT_2027_MEDIAN,
    buckets,
    zq_quotes,
    meetings,
    aggregated_meetings,
    historical_implied,
    prior_hikes: FED_PRIOR_HIKES,
    dot_plot: FED_DOT_PLOT,
    source: liveCount === FOMC_2027_MEETINGS.length
      ? 'yahoo_zq_futures_live'
      : liveCount > 0
        ? 'yahoo_zq_futures_partial'
        : 'fedwatch_verified_fallback',
  };
}

function buildTaiwanRates(fedRangeBps) {
  const currentRate = 2.125;
  const fedMid = ((fedRangeBps[0] + fedRangeBps[1]) / 2) / 100;
  return {
    current_rate: currentRate,
    last_decision_date: '2026-12-17',
    last_decision_note: '2026/12/17 Q4 理監事會預防性升息半碼 (+0.125%) 至 2.125%，終結連 10 季按兵不動、創 18 年新高，並放寬第 2 戶房貸成數上限。',
    us_tw_spread: Math.round((fedMid - currentRate) * 100), // bps
    history: [
      { date: '2020-03-20', rate: 1.125 },
      { date: '2022-03-18', rate: 1.375 },
      { date: '2022-06-17', rate: 1.500 },
      { date: '2022-09-23', rate: 1.625 },
      { date: '2022-12-16', rate: 1.750 },
      { date: '2023-03-24', rate: 1.875 },
      { date: '2024-03-22', rate: 2.000 },
      { date: '2026-12-18', rate: 2.125 },
    ],
    meetings_2027: [
      {
        date: '2027-03-18',
        label: '2027 Q1 (3/18)',
        probs: { '降息1碼': 0, '維持不變': 55, '升息半碼': 40, '升息1碼': 5 },
        expected_rate: 2.188,
      },
      {
        date: '2027-06-17',
        label: '2027 Q2 (6/17)',
        probs: { '降息1碼': 0, '維持不變': 35, '升息半碼': 55, '升息1碼': 10 },
        expected_rate: 2.250,
      },
      {
        date: '2027-09-23',
        label: '2027 Q3 (9/23)',
        probs: { '降息1碼': 5, '維持不變': 65, '升息半碼': 25, '升息1碼': 5 },
        expected_rate: 2.250,
      },
      {
        date: '2027-12-16',
        label: '2027 Q4 (12/16)',
        probs: { '降息1碼': 15, '維持不變': 70, '升息半碼': 15, '升息1碼': 0 },
        expected_rate: 2.250,
      },
    ],
  };
}

// 8. Financial News Feed (Cnyes TW Stock + US Stock/Macro, UDN Money RSS fallback)
const NEWS_TIMEOUT_MS = 4000;

function decodeHtmlEntities(str) {
  return String(str || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseCnyesItems(json, category) {
  const rows = json?.items?.data;
  if (!Array.isArray(rows)) return [];
  const out = [];
  for (const it of rows) {
    const title = decodeHtmlEntities(it?.title);
    const id = it?.newsId;
    if (!title || !id) continue;
    const sec = Number(it.publishAt);
    const published_at = Number.isFinite(sec) && sec > 0
      ? new Date(sec * 1000).toISOString()
      : new Date().toISOString();
    const cover = it.coverSrc?.l?.src || it.coverSrc?.m?.src || it.coverSrc?.s?.src || null;
    const summary = decodeHtmlEntities((it.summary || '').replace(/<[^>]+>/g, '')).slice(0, 120);
    out.push({
      title,
      summary,
      cover,
      source: '鉅亨網',
      category,
      published_at,
      url: `https://news.cnyes.com/news/id/${id}`,
    });
  }
  return out;
}

function parseUdnRss(xmlText) {
  const items = [];
  const itemMatches = String(xmlText || '').matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi);
  for (const m of itemMatches) {
    const block = m[1];
    const titleMatch = block.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
    const linkMatch = block.match(/<link\b[^>]*>([\s\S]*?)<\/link>/i);
    const pubMatch = block.match(/<pubDate\b[^>]*>([\s\S]*?)<\/pubDate>/i);
    const descMatch = block.match(/<description\b[^>]*>([\s\S]*?)<\/description>/i);
    const title = decodeHtmlEntities(titleMatch?.[1]);
    const url = decodeHtmlEntities(linkMatch?.[1]);
    if (!title || !url) continue;
    const d = pubMatch?.[1] ? new Date(decodeHtmlEntities(pubMatch[1])) : new Date();
    const published_at = Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
    const isUsMacro = /美股|聯準會|Fed|FOMC|道瓊|那指|標普|美債|通膨|美元|鮑爾|輝達/i.test(title);
    const summary = decodeHtmlEntities((descMatch?.[1] || '').replace(/<[^>]+>/g, '')).slice(0, 120);
    items.push({
      title,
      summary,
      cover: null,
      source: '經濟日報',
      category: isUsMacro ? '美股總經' : '台股',
      published_at,
      url,
    });
    if (items.length >= 10) break;
  }
  return items;
}

async function fetchCryptoNews() {
  const queries = [
    { q: '(比特幣 OR BTC OR 以太幣 OR ETH OR 現貨ETF) when:4d', cat: '大盤ETF' },
    { q: '(加密貨幣 OR 幣安 OR SOL OR 鏈上 OR 穩定幣 OR 聯準會 比特幣) when:4d', cat: '市場動態' },
  ];
  const res = await Promise.allSettled(
    queries.map((x) => fetchGoogleVipRss(x.q, x.cat, 'crypto', '#f5c451', 7))
  );
  const items = res.flatMap((r) => (r.status === 'fulfilled' ? r.value : []));
  const seen = new Set();
  const out = [];
  for (const it of items) {
    const k = it.title.slice(0, 24);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(it);
  }
  out.sort((a, b) => b.published_at.localeCompare(a.published_at));
  return out.slice(0, 12);
}

async function fetchFinancialNews() {
  const [twRes, usRes] = await Promise.allSettled([
    fetchJSON('https://news.cnyes.com/api/v3/news/category/tw_stock?limit=12', NEWS_TIMEOUT_MS),
    fetchJSON('https://news.cnyes.com/api/v3/news/category/us_stock?limit=12', NEWS_TIMEOUT_MS),
  ]);

  const twItems = twRes.status === 'fulfilled' ? parseCnyesItems(twRes.value, '台股') : [];
  const usItems = usRes.status === 'fulfilled' ? parseCnyesItems(usRes.value, '美股總經') : [];
  const combined = [...twItems, ...usItems];

  if (twItems.length === 0 || usItems.length === 0) {
    try {
      const rssXml = await fetchText(
        'https://money.udn.com/rssfeed/news/1001/5591/5612?ch=money',
        NEWS_TIMEOUT_MS
      );
      combined.push(...parseUdnRss(rssXml));
    } catch (e) {
      console.warn('[WARN] UDN Money RSS fallback failed:', e.message);
    }
  }

  const seen = new Set();
  const deduped = [];
  for (const item of combined) {
    if (!item.url || seen.has(item.url)) continue;
    seen.add(item.url);
    deduped.push(item);
  }

  deduped.sort((a, b) => b.published_at.localeCompare(a.published_at));
  return deduped.slice(0, 22);
}

// ===== Homepage 4-Market Sparklines & VIP / Trump Truth Social Feed =====
const TRUMP_MACRO_RE = /tariff|trade|china|iran|russia|ukraine|israel|taiwan|fed|federal reserve|powell|interest rate|inflation|economy|oil|energy|dollar|treasury|debt|tax|sanction|ceasefire|nuclear|semiconductor|chip|export control|jobs|gdp|opec|market|stock|crypto|bitcoin/i;
const TRUMP_NOISE_RE = /\bgolf\b|\bbirthday\b|\bendorsement\b|foxnews|happy birthday|merry christmas|happy easter/i;

function stripHtml(s) {
  return decodeHtmlEntities(String(s || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
}

async function translateToZhTw(text) {
  const q = String(text || '').trim().slice(0, 220);
  if (!q) return '';
  try {
    const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=zh-TW&dt=t&q=${encodeURIComponent(q)}`;
    const j = await fetchJSON(url, 3500);
    if (Array.isArray(j?.[0])) {
      const translated = j[0].map((seg) => (Array.isArray(seg) ? seg[0] : '')).join('').trim();
      if (translated) return translated;
    }
  } catch {}
  return q;
}

async function fetchTrumpTruthFeed() {
  const xml = await fetchText('https://trumpstruth.org/feed', 5000);
  const rawItems = [];
  const matches = String(xml || '').matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi);
  for (const m of matches) {
    const block = m[1];
    const titleRaw = stripHtml(block.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1]);
    const descRaw = stripHtml(block.match(/<description\b[^>]*>([\s\S]*?)<\/description>/i)?.[1]);
    const link = decodeHtmlEntities(block.match(/<link\b[^>]*>([\s\S]*?)<\/link>/i)?.[1] || '').trim();
    const pubRaw = decodeHtmlEntities(block.match(/<pubDate\b[^>]*>([\s\S]*?)<\/pubDate>/i)?.[1] || '').trim();
    const body = (descRaw && descRaw.length > titleRaw.length ? descRaw : titleRaw).replace(/https?:\/\/\S+/g, '').trim();
    if (!body || body.length < 18 || TRUMP_NOISE_RE.test(body)) continue;
    const d = pubRaw ? new Date(pubRaw) : new Date();
    const published_at = Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
    rawItems.push({
      body,
      isMacro: TRUMP_MACRO_RE.test(body),
      url: link || 'https://trumpstruth.org/',
      published_at,
    });
    if (rawItems.length >= 25) break;
  }
  const macroItems = rawItems.filter((x) => x.isMacro).slice(0, 4);
  const picked = macroItems.length >= 2 ? macroItems : [...macroItems, ...rawItems.filter((x) => !x.isMacro)].slice(0, 3);
  const out = [];
  for (const it of picked) {
    const zh = await translateToZhTw(it.body.slice(0, 180));
    out.push({
      tag: '川普 Truth',
      cat: 'trump',
      color: '#ef4444',
      title: zh.length > 110 ? zh.slice(0, 108) + '…' : zh,
      source: 'Truth Social',
      url: it.url,
      published_at: it.published_at,
    });
  }
  return out;
}

async function fetchGoogleVipRss(query, tag, cat, color, limit = 3) {
  const url = `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=zh-TW&gl=TW&ceid=TW:zh-Hant`;
  const xml = await fetchText(url, 5000);
  const items = [];
  const matches = String(xml || '').matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi);
  for (const m of matches) {
    const block = m[1];
    const fullTitle = stripHtml(block.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1]);
    const link = decodeHtmlEntities(block.match(/<link\b[^>]*>([\s\S]*?)<\/link>/i)?.[1] || '').trim();
    const pubRaw = decodeHtmlEntities(block.match(/<pubDate\b[^>]*>([\s\S]*?)<\/pubDate>/i)?.[1] || '').trim();
    if (!fullTitle || !link) continue;
    const parts = fullTitle.split(' - ');
    const source = parts.length > 1 ? parts.pop().trim() : 'Google News';
    const title = parts.join(' - ').trim() || fullTitle;
    const d = pubRaw ? new Date(pubRaw) : new Date();
    const published_at = Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
    items.push({ tag, cat, color, title, source, url: link, published_at });
    if (items.length >= limit) break;
  }
  return items;
}

async function fetchVipFeed() {
  const queries = [
    { q: '(馬斯克 OR "Elon Musk") (發文 OR 貼文 OR X平台 OR 推特 OR 警告 OR 星鏈 OR AI OR 美國 OR 政府) when:4d', tag: '馬斯克・X', cat: 'musk', color: '#38bdf8', limit: 3 },
    { q: '(川普 OR 貝森特 OR 白宮) (關稅 OR 聯準會 OR 伊朗 OR 俄烏 OR 美債 OR 美元 OR 貿易) when:3d', tag: '川普/白宮', cat: 'trump', color: '#ef4444', limit: 3 },
    { q: '(鮑爾 OR 華勒 OR 達里歐 OR 巴菲特 OR 戴蒙 OR 阿克曼 OR 橋水 OR 貝森特) (降息 OR 升息 OR 通膨 OR 美債 OR 美元 OR 經濟 OR 警告) when:4d', tag: 'Fed/華爾街', cat: 'fed', color: '#f5c451', limit: 3 },
    { q: '(黃仁勳 OR 奧特曼 OR OpenAI OR 蘇姿丰) (晶片 OR AI OR 出口管制 OR 國會 OR 談話 OR 發文) when:3d', tag: '科技巨頭', cat: 'tech', color: '#a78bfa', limit: 3 },
  ];
  const [truthRes, ...gnRes] = await Promise.allSettled([
    fetchTrumpTruthFeed(),
    ...queries.map((x) => fetchGoogleVipRss(x.q, x.tag, x.cat, x.color, x.limit)),
  ]);
  const combined = [];
  if (truthRes.status === 'fulfilled') combined.push(...truthRes.value);
  for (const r of gnRes) {
    if (r.status === 'fulfilled') combined.push(...r.value);
  }
  const seen = new Set();
  const deduped = [];
  for (const it of combined) {
    const key = it.title.slice(0, 26);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    deduped.push(it);
  }
  deduped.sort((a, b) => b.published_at.localeCompare(a.published_at));
  return deduped.slice(0, 14);
}

// ===== US Institutional Chips: CFTC COT (ES/NQ), SqueezeMetrics DIX/GEX, CNN F&G, OpenInsider Cluster Buys =====
async function fetchCftcCot(code, limit = 520) {
  const url = `https://publicreporting.cftc.gov/resource/gpe5-46if.json?$where=cftc_contract_market_code='${code}'&$order=report_date_as_yyyy_mm_dd%20DESC&$limit=${limit}`;
  const arr = await fetchJSON(url, 12000);
  if (!Array.isArray(arr) || !arr.length) return [];
  return arr
    .map((r) => {
      const amL = num(r.asset_mgr_positions_long) || 0;
      const amS = num(r.asset_mgr_positions_short) || 0;
      const levL = num(r.lev_money_positions_long) || 0;
      const levS = num(r.lev_money_positions_short) || 0;
      const oi = num(r.open_interest_all) || 0;
      return {
        date: String(r.report_date_as_yyyy_mm_dd || '').slice(0, 10),
        am_net: Math.round(amL - amS),
        lev_net: Math.round(levL - levS),
        oi: Math.round(oi),
      };
    })
    .filter((r) => r.date)
    .sort((a, b) => a.date.localeCompare(b.date));
}

async function fetchDixGex() {
  const csv = await fetchText('https://squeezemetrics.com/monitor/static/DIX.csv', 12000);
  const lines = String(csv || '').trim().split('\n').slice(1);
  const pts = [];
  for (const line of lines) {
    const [date, price, dix, gex] = line.trim().split(',');
    const p = num(price), d = num(dix), g = num(gex);
    if (!date || p === null || d === null || g === null) continue;
    pts.push({
      date: date.trim(),
      spx: round(p, 2),
      dix: round(d * 100, 2),
      gex_b: round(g / 1e9, 2),
    });
  }
  return compactMacroHistory(pts);
}

async function fetchCnnFearGreed() {
  const j = await fetchJSON('https://production.dataviz.cnn.io/index/fearandgreed/graphdata', 10000);
  const fg = j?.fear_and_greed;
  if (!fg || !Number.isFinite(Number(fg.score))) return null;
  const s = round(Number(fg.score), 1);
  return {
    score: s,
    label: fgLabel(s),
    rating: fg.rating || '',
    date: String(fg.timestamp || '').slice(0, 10),
    prev_close: Number.isFinite(Number(fg.previous_close)) ? round(Number(fg.previous_close), 1) : null,
    prev_1w: Number.isFinite(Number(fg.previous_1_week)) ? round(Number(fg.previous_1_week), 1) : null,
    prev_1m: Number.isFinite(Number(fg.previous_1_month)) ? round(Number(fg.previous_1_month), 1) : null,
  };
}

async function fetchOpenInsiderClusterBuys() {
  const html = await fetchText('http://openinsider.com/latest-cluster-buys', 10000);
  const m = String(html || '').match(/<table[^>]*class="tinytable"[^>]*>([\s\S]*?)<\/table>/i);
  if (!m) return [];
  const trs = [...m[1].matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)].slice(1, 16);
  const rows = [];
  for (const r of trs) {
    const tds = [...r[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((x) =>
      decodeHtmlEntities(x[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim())
    );
    if (tds.length < 13) continue;
    const ticker = String(tds[3] || '').replace(/^.*>/, '').trim();
    if (!ticker || !/^[A-Z0-9.\-]{1,8}$/.test(ticker)) continue;
    rows.push({
      filing_date: String(tds[1] || '').slice(0, 10),
      trade_date: String(tds[2] || '').slice(0, 10),
      ticker,
      company: tds[4] || '',
      industry: tds[5] || '',
      insiders: Number(tds[6]) || 0,
      price: tds[8] || '',
      delta_own: tds[11] || '',
      value: tds[12] || '',
    });
    if (rows.length >= 12) break;
  }
  return rows;
}

async function buildUsChips(existingUsChips) {
  const [spxRes, nqRes, dixRes, cnnRes, oiRes] = await Promise.allSettled([
    fetchCftcCot('13874A', 520),
    fetchCftcCot('209742', 520),
    fetchDixGex(),
    fetchCnnFearGreed(),
    fetchOpenInsiderClusterBuys(),
  ]);
  const cot_spx = spxRes.status === 'fulfilled' && spxRes.value.length ? spxRes.value : (existingUsChips?.cot_spx || []);
  const cot_nq = nqRes.status === 'fulfilled' && nqRes.value.length ? nqRes.value : (existingUsChips?.cot_nq || []);
  const dix_gex = dixRes.status === 'fulfilled' && dixRes.value.length ? dixRes.value : (existingUsChips?.dix_gex || []);
  const cnn_fg = cnnRes.status === 'fulfilled' && cnnRes.value ? cnnRes.value : (existingUsChips?.cnn_fg || null);
  const cluster_buys = oiRes.status === 'fulfilled' && oiRes.value.length ? oiRes.value : (existingUsChips?.cluster_buys || []);
  return {
    updated_at: new Date().toISOString(),
    cot_spx,
    cot_nq,
    dix_gex,
    cnn_fg,
    cluster_buys,
  };
}

function buildHomeMarketItem(meta, rows) {
  if (!Array.isArray(rows) || rows.length < 2) return null;
  const last = rows[rows.length - 1];
  const prev = rows[rows.length - 2];
  const price = round(last.close, 2);
  const change = round(last.close - prev.close, 2);
  const change_pct = prev.close > 0 ? round(((last.close - prev.close) / prev.close) * 100, 2) : 0;
  return {
    key: meta.key,
    name: meta.name,
    sub: meta.sub,
    symbol: meta.symbol,
    jump: meta.jump,
    price,
    change,
    change_pct,
    date: last.date,
    spark: rows.slice(-45).map((r) => ({ date: r.date, value: round(r.close, 2) })),
  };
}

function calcStreak(series, field) {
  if (series.length === 0) return { dir: 'flat', days: 0 };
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
  return round(slice.reduce((acc, r) => acc + (r[field] || 0), 0), 2);
}

// ===== Fear & Greed + Crypto helpers =====
function lin(x, pts) {
  // pts: ascending [[x, score], ...]; piecewise-linear, clamped
  if (x === null || x === undefined || !Number.isFinite(x)) return null;
  if (x <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    if (x <= pts[i][0]) {
      const [x0, y0] = pts[i - 1];
      const [x1, y1] = pts[i];
      return y0 + ((x - x0) / (x1 - x0)) * (y1 - y0);
    }
  }
  return pts[pts.length - 1][1];
}
const clamp100 = (v) => Math.max(0, Math.min(100, v));
function fgLabel(s) {
  if (s < 20) return '極度恐慌';
  if (s < 40) return '恐慌';
  if (s < 60) return '中立';
  if (s < 80) return '貪婪';
  return '極度貪婪';
}
function avg(arr) {
  const v = arr.filter((x) => x !== null && x !== undefined && Number.isFinite(x));
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
}
const fmtSigned = (v, d = 1, suf = '') => (v >= 0 ? '+' : '') + round(v, d) + suf;

function lastAtOrBefore(sortedRows, date, getter = (r) => r.value) {
  let lo = 0, hi = sortedRows.length - 1, ans = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (sortedRows[mid].date <= date) { ans = sortedRows[mid]; lo = mid + 1; } else hi = mid - 1;
  }
  return ans ? getter(ans) : null;
}

function twFactorScores({ closes, vix, foreign20, pc, retail }) {
  const last = closes[closes.length - 1];
  const s60 = calcSMA(closes, 60);
  const s200 = calcSMA(closes, 200);
  const b60 = s60 ? ((last - s60) / s60) * 100 : null;
  const b200 = s200 ? ((last - s200) / s200) * 100 : null;
  const m60 = lin(b60, [[-15, 5], [0, 50], [15, 95]]);
  const m200 = lin(b200, [[-20, 5], [0, 50], [20, 95]]);
  const rsi = calcRSI(closes, 14);
  const vixS = lin(vix, [[12, 90], [20, 50], [35, 5]]);
  const fS = lin(foreign20, [[-1500, 10], [0, 50], [1500, 90]]);
  return {
    b60, b200, rsi,
    momentum: avg([m60, m200]),
    rsiScore: rsi === null ? null : clamp100(rsi),
    options: pc === null || pc === undefined ? null : lin(pc, [[40, 10], [100, 50], [150, 90]]),
    retail: retail === null || retail === undefined ? null : lin(retail, [[-25, 90], [0, 50], [30, 15]]),
    vixForeign: avg([vixS, fS]),
  };
}

function buildTaiwanFearGreed({ twiiRows, instDaily, vixRows, chips, futHist }) {
  // Build full multi-decade series from institutional_daily (2004-present) with TAIEX + Foreign + VIX
  const baseRows = (instDaily || [])
    .filter((r) => r.date && Number.isFinite(r.taiex) && r.taiex > 0)
    .sort((a, b) => a.date.localeCompare(b.date));
  const useInst = baseRows.length >= 250;
  const priceRows = useInst
    ? baseRows.map((r) => ({ date: r.date, close: r.taiex, foreign: Number.isFinite(r.foreign) ? r.foreign : null }))
    : (twiiRows || []).map((r) => ({ date: r.date, close: r.close, foreign: null }));
  if (priceRows.length < 210) return null;

  const fHistMap = new Map();
  for (const h of futHist || []) {
    if (h?.date) fHistMap.set(h.date, h);
  }
  const vixSorted = (vixRows || []).slice().sort((a, b) => a.date.localeCompare(b.date));

  const n = priceRows.length;
  const closesAll = priceRows.map((r) => r.close);

  // Prefix sums for O(1) SMA60, SMA200, and 20D foreign net sum
  const pSum = new Float64Array(n + 1);
  const fSum = new Float64Array(n + 1);
  const fCnt = new Int32Array(n + 1);
  for (let i = 0; i < n; i++) {
    pSum[i + 1] = pSum[i] + closesAll[i];
    const fv = priceRows[i].foreign;
    fSum[i + 1] = fSum[i] + (fv !== null ? fv : 0);
    fCnt[i + 1] = fCnt[i] + (fv !== null ? 1 : 0);
  }

  // Rolling RSI(14) in O(N)
  const rsiArr = new Array(n).fill(null);
  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 1; i < n; i++) {
    const diff = closesAll[i] - closesAll[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    if (i <= 14) {
      avgGain += gain;
      avgLoss += loss;
      if (i === 14) {
        avgGain /= 14;
        avgLoss /= 14;
        rsiArr[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
      }
    } else {
      avgGain = (avgGain * 13 + gain) / 14;
      avgLoss = (avgLoss * 13 + loss) / 14;
      rsiArr[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
    }
  }

  const history = [];
  let vixPtr = 0;
  let curVix = null;
  for (let i = 200; i < n; i++) {
    const d = priceRows[i].date;
    while (vixPtr < vixSorted.length && vixSorted[vixPtr].date <= d) {
      curVix = vixSorted[vixPtr].value;
      vixPtr++;
    }
    const c = closesAll[i];
    const s60 = (pSum[i + 1] - pSum[i + 1 - 60]) / 60;
    const s200 = (pSum[i + 1] - pSum[i + 1 - 200]) / 200;
    const b60 = s60 > 0 ? ((c - s60) / s60) * 100 : null;
    const b200 = s200 > 0 ? ((c - s200) / s200) * 100 : null;
    const m60 = lin(b60, [[-15, 5], [0, 50], [15, 95]]);
    const m200 = lin(b200, [[-20, 5], [0, 50], [20, 95]]);
    const momentum = avg([m60, m200]);
    const rsiScore = rsiArr[i] === null ? null : clamp100(rsiArr[i]);
    const cnt20 = fCnt[i + 1] - fCnt[i + 1 - 20];
    const f20 = cnt20 >= 10 ? fSum[i + 1] - fSum[i + 1 - 20] : null;
    const vixS = lin(curVix, [[12, 90], [20, 50], [35, 5]]);
    const fS = lin(f20, [[-1500, 10], [0, 50], [1500, 90]]);
    const vixForeign = avg([vixS, fS]);
    const fh = fHistMap.get(d);
    const options = fh?.pc_ratio != null ? lin(fh.pc_ratio, [[40, 10], [100, 50], [150, 90]]) : null;
    const retail = fh?.mtx_retail_ratio != null ? lin(fh.mtx_retail_ratio, [[-25, 90], [0, 50], [30, 15]]) : null;
    const sc = avg([momentum, rsiScore, options, retail, vixForeign]);
    if (sc !== null) history.push({ date: d, score: round(sc, 1), taiex: round(c, 2) });
  }

  const lastIdx = n - 1;
  const f20Now = fCnt[n] - fCnt[n - 20] >= 10 ? fSum[n] - fSum[n - 20] : null;
  const vixNow = vixSorted.length ? vixSorted[vixSorted.length - 1].value : null;
  const fs = twFactorScores({
    closes: closesAll, vix: vixNow, foreign20: f20Now, pc: chips.pc_ratio, retail: chips.mtx_retail_ratio,
  });
  const factors = [
    { name: 'momentum', title: '指數動能 (vs 60MA/200MA)', score: round(fs.momentum, 1), value: `60MA ${fmtSigned(fs.b60, 1, '%')} / 200MA ${fmtSigned(fs.b200, 1, '%')}`, note: '高於均線偏貪婪、跌破均線偏恐慌' },
    { name: 'rsi', title: 'TAIEX RSI(14)', score: round(fs.rsiScore, 1), value: `${round(fs.rsi, 1)}`, note: 'RSI 直接映射 0–100' },
    { name: 'options', title: '選擇權 P/C Ratio', score: round(fs.options, 1), value: `${chips.pc_ratio}%`, note: '40%→10、100%→50、150%→90；Put 越多越偏樂觀(莊家撐盤)' },
    { name: 'retail_contrarian', title: '小台散戶多空比 (反向)', score: round(fs.retail, 1), value: `${fmtSigned(chips.mtx_retail_ratio, 2, '%')}`, note: '+30%→15、0%→50、-25%→90；散戶越偏空越偏貪婪' },
    { name: 'vix_foreign', title: 'VIX ＋ 外資 20 日買賣超', score: round(fs.vixForeign, 1), value: `VIX ${vixNow} / 外資20D ${f20Now === null ? '--' : fmtSigned(f20Now, 0, '億')}`, note: 'VIX 低、外資買超偏貪婪' },
  ];
  const score = round(avg(factors.map((f) => f.score)), 1);
  if (history.length) history[history.length - 1] = { ...history[history.length - 1], score };
  return {
    score,
    label: fgLabel(score),
    date: priceRows[lastIdx].date,
    factors,
    history_all: history,
    history_90d: history.slice(-90),
  };
}

function buildUsFearGreed({ macro, soxRows, dxyRows }) {
  const vix = macro.vix?.value ?? null;
  const hy = macro.hy_spread?.value ?? null;
  const us10y = macro.us10y?.value ?? null;
  const soxCloses = (soxRows || []).map((r) => r.close);
  const soxMa = calcSMA(soxCloses, 125);
  const soxBias = soxMa ? ((soxCloses[soxCloses.length - 1] - soxMa) / soxMa) * 100 : null;
  const dx = (dxyRows || []).map((r) => r.close);
  const dxy20 = dx.length > 20 ? ((dx[dx.length - 1] - dx[dx.length - 21]) / dx[dx.length - 21]) * 100 : null;
  const parts = [
    { w: 0.3, s: lin(vix, [[12, 90], [20, 50], [35, 5]]) },
    { w: 0.25, s: lin(hy, [[2.8, 90], [4, 55], [6, 10]]) },
    { w: 0.25, s: lin(soxBias, [[-15, 10], [0, 50], [15, 90]]) },
    { w: 0.1, s: lin(us10y, [[3.5, 70], [4.5, 50], [5.5, 20]]) },
    { w: 0.1, s: lin(dxy20, [[-3, 70], [0, 50], [3, 25]]) },
  ].filter((p) => p.s !== null);
  const wsum = parts.reduce((a, p) => a + p.w, 0);
  if (!wsum) return null;
  const score = round(parts.reduce((a, p) => a + p.s * p.w, 0) / wsum, 1);
  return {
    score, label: fgLabel(score), vix, hy_spread: hy, us10y,
    sox_bias125_pct: round(soxBias, 1), dxy_20d_pct: round(dxy20, 2),
    method: 'proxy: VIX 30% / HY spread 25% / SOX vs 125MA 25% / US10Y 10% / DXY 20D 10%',
    date: macro.vix?.date || null,
  };
}

async function fetchCryptoFearGreed() {
  const j = await fetchJSON('https://api.alternative.me/fng/?limit=0', 10000);
  const arr = (j?.data || []).map((d) => ({
    date: new Date(Number(d.timestamp) * 1000).toISOString().slice(0, 10),
    score: Number(d.value),
    label_en: d.value_classification,
  })).filter((d) => Number.isFinite(d.score)).sort((a, b) => a.date.localeCompare(b.date));
  if (!arr.length) throw new Error('empty crypto F&G');
  const cur = arr[arr.length - 1];
  const zh = fgLabel(cur.score);
  const allPts = compactMacroHistory(arr.map((d) => ({ date: d.date, score: d.score })));
  return {
    score: cur.score, label: zh, label_en: cur.label_en, updated: cur.date,
    source: 'alternative.me',
    history_all: allPts,
    history_90d: arr.slice(-90).map((d) => ({ date: d.date, score: d.score })),
  };
}

function techRating(s) {
  if (s >= 80) return '強力買入';
  if (s >= 60) return '買入';
  if (s >= 40) return '中立';
  if (s >= 20) return '賣出';
  return '強力賣出';
}

function bmsbAt(weekly, date) {
  const wk = weekly.filter((w) => w.date <= date);
  if (wk.length < 21) return null;
  const closes = wk.map((w) => w.close);
  const sma = calcSMA(closes, 20);
  const ema = calcEMA(closes, 21);
  const e = ema[ema.length - 1];
  return { sma, ema: e, mid: (sma + e) / 2 };
}

function buildCryptoMajor(symbol, name, daily, weekly) {
  const rows = daily.rows;
  const closes = rows.map((r) => r.close);
  const n = closes.length;
  if (n < 60) throw new Error(`insufficient ${symbol}`);
  const price = closes[n - 1];
  const hi52 = Math.max(...rows.slice(-365).map((r) => r.high));
  const rsi = calcRSI(closes, 14);
  const sma20 = calcSMA(closes, 20), sma60 = calcSMA(closes, 60), sma200 = calcSMA(closes, 200);
  const b = bmsbAt(weekly.rows, rows[n - 1].date);
  const bmsbDiff = b ? ((price - b.mid) / b.mid) * 100 : null;
  const ret30 = n > 30 ? ((price - closes[n - 31]) / closes[n - 31]) * 100 : null;
  const sRsi = lin(rsi, [[20, 20], [50, 50], [65, 80], [80, 65], [95, 45]]);
  const checks = [price > sma20, price > sma60, sma200 ? price > sma200 : null, sma20 > sma60, sma200 ? sma60 > sma200 : null].filter((x) => x !== null);
  const sMa = (checks.filter(Boolean).length / checks.length) * 100;
  const sBmsb = lin(bmsbDiff, [[-25, 5], [0, 45], [5, 62], [30, 92]]);
  const sMom = lin(ret30, [[-30, 10], [0, 50], [30, 90]]);
  const tech = round(avg([sRsi, sMa, sBmsb, sMom]), 1);
  const sig = (score, label) => ({ score: round(score, 0), label });
  return {
    symbol, name,
    price: round(price, price < 10 ? 3 : 2),
    change_24h_pct: round(((price - closes[n - 2]) / closes[n - 2]) * 100, 2),
    high_52w: round(hi52, 2),
    drawdown_pct: round(((price - hi52) / hi52) * 100, 1),
    rsi14: round(rsi, 1),
    sma20: round(sma20, 2), sma60: round(sma60, 2), sma200: sma200 ? round(sma200, 2) : null,
    bmsb_20w_sma: b ? round(b.sma, 2) : null,
    bmsb_21w_ema: b ? round(b.ema, 2) : null,
    bmsb_diff_pct: round(bmsbDiff, 2),
    tech_score: tech,
    tech_rating: techRating(tech),
    signals: {
      rsi: sig(sRsi, rsi > 70 ? '超買' : rsi < 30 ? '超賣' : rsi >= 50 ? '偏多' : '偏空'),
      ma_trend: sig(sMa, `${checks.filter(Boolean).length}/${checks.length} 均線多頭條件`),
      bmsb: sig(sBmsb, bmsbDiff === null ? 'N/A' : bmsbDiff >= 0 ? '站上牛市支撐帶' : '跌破牛市支撐帶'),
      momentum: sig(sMom, `30日 ${fmtSigned(ret30, 1, '%')}`),
    },
    date: rows[n - 1].date,
  };
}

function buildBtcCycle(daily, weekly) {
  const rows = daily?.rows || [];
  const wRows = weekly?.rows || [];
  if (rows.length < 360) return null;
  const closes = rows.map((r) => r.close);
  const n = closes.length;
  const pSum = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) pSum[i + 1] = pSum[i] + closes[i];

  // 200-Week SMA from weekly closes
  const wCloses = wRows.map((r) => r.close);
  const wSum = new Float64Array(wCloses.length + 1);
  for (let i = 0; i < wCloses.length; i++) wSum[i + 1] = wSum[i] + wCloses[i];
  const w200Series = [];
  for (let i = 199; i < wRows.length; i++) {
    w200Series.push({ date: wRows[i].date, val: (wSum[i + 1] - wSum[i + 1 - 200]) / 200 });
  }

  let wPtr = 0;
  let curW200 = null;
  const full = [];
  for (let i = 0; i < n; i++) {
    const d = rows[i].date;
    while (wPtr < w200Series.length && w200Series[wPtr].date <= d) {
      curW200 = w200Series[wPtr].val;
      wPtr++;
    }
    const ma111 = i >= 110 ? (pSum[i + 1] - pSum[i + 1 - 111]) / 111 : null;
    const ma200 = i >= 199 ? (pSum[i + 1] - pSum[i + 1 - 200]) / 200 : null;
    const ma350x2 = i >= 349 ? ((pSum[i + 1] - pSum[i + 1 - 350]) / 350) * 2 : null;
    full.push({
      date: d,
      close: round(closes[i], 0),
      ma200w: curW200 ? round(curW200, 0) : null,
      ma200d: ma200 ? round(ma200, 0) : null,
      ma111d: ma111 ? round(ma111, 0) : null,
      ma350x2: ma350x2 ? round(ma350x2, 0) : null,
    });
  }
  const last = full[full.length - 1];
  const mayer = last.ma200d ? round(last.close / last.ma200d, 2) : null;
  const w200Mult = last.ma200w ? round(last.close / last.ma200w, 2) : null;
  const piGapPct = last.ma111d && last.ma350x2 ? round(((last.ma111d - last.ma350x2) / last.ma350x2) * 100, 1) : null;
  return {
    date: last.date,
    price: last.close,
    ma200w: last.ma200w,
    ma200d: last.ma200d,
    ma111d: last.ma111d,
    ma350x2: last.ma350x2,
    mayer_multiple: mayer,
    w200_multiple: w200Mult,
    pi_gap_pct: piGapPct,
    history: compactMacroHistory(full),
  };
}

function buildBtcHistory(daily, weekly) {
  const rows = daily.rows;
  const closes = rows.map((r) => r.close);
  const wRows = weekly.rows;
  // Prefix sums for O(1) 200D SMA and 20W SMA; rolling 21W EMA
  const pSum = new Float64Array(closes.length + 1);
  for (let i = 0; i < closes.length; i++) pSum[i + 1] = pSum[i] + closes[i];

  const wCloses = wRows.map((r) => r.close);
  const wSum = new Float64Array(wCloses.length + 1);
  for (let i = 0; i < wCloses.length; i++) wSum[i + 1] = wSum[i] + wCloses[i];
  const wEma21 = new Array(wCloses.length).fill(null);
  const k = 2 / 22;
  for (let i = 0; i < wCloses.length; i++) {
    if (i < 20) continue;
    if (i === 20) wEma21[i] = wSum[21] / 21;
    else wEma21[i] = wCloses[i] * k + wEma21[i - 1] * (1 - k);
  }
  const bmsbSeries = [];
  for (let i = 20; i < wRows.length; i++) {
    const s20 = (wSum[i + 1] - wSum[i + 1 - 20]) / 20;
    const e21 = wEma21[i];
    if (Number.isFinite(s20) && Number.isFinite(e21)) {
      bmsbSeries.push({ date: wRows[i].date, mid: (s20 + e21) / 2 });
    }
  }

  let bPtr = 0;
  let curBmsb = null;
  const full = [];
  for (let i = 0; i < rows.length; i++) {
    const d = rows[i].date;
    while (bPtr < bmsbSeries.length && bmsbSeries[bPtr].date <= d) {
      curBmsb = bmsbSeries[bPtr].mid;
      bPtr++;
    }
    const s200 = i >= 199 ? (pSum[i + 1] - pSum[i + 1 - 200]) / 200 : null;
    full.push({
      date: d,
      close: round(closes[i], 0),
      sma200: s200 ? round(s200, 0) : null,
      bmsb_mid: curBmsb ? round(curBmsb, 0) : null,
    });
  }
  return compactMacroHistory(full);
}

const CRYPTO_ETFS = [
  { ticker: 'IBIT', name: 'iShares Bitcoin Trust (BlackRock)', asset: 'BTC' },
  { ticker: 'FBTC', name: 'Fidelity Wise Origin Bitcoin', asset: 'BTC' },
  { ticker: 'ARKB', name: 'ARK 21Shares Bitcoin ETF', asset: 'BTC' },
  { ticker: 'GBTC', name: 'Grayscale Bitcoin Trust', asset: 'BTC' },
  { ticker: 'ETHA', name: 'iShares Ethereum Trust (BlackRock)', asset: 'ETH' },
  { ticker: 'FETH', name: 'Fidelity Ethereum Fund', asset: 'ETH' },
];

function buildCryptoEtf(meta, res) {
  const rows = res.rows;
  const n = rows.length;
  if (n < 6) throw new Error(`insufficient ${meta.ticker}`);
  const p = rows[n - 1].close;
  const chg = (k) => { const b = rows[Math.max(0, n - 1 - k)].close; return round(((p - b) / b) * 100, 2); };
  const vol = rows[n - 1].volume;
  return {
    ...meta, price: round(p, 2),
    change_1d_pct: chg(1), change_5d_pct: chg(5), change_20d_pct: chg(20),
    volume: vol, dollar_vol_m: vol ? round((vol * p) / 1e6, 1) : null,
    date: rows[n - 1].date,
  };
}

async function fetchFundingRates() {
  const one = async (sym) => {
    const j = await fetchJSON(`https://fapi.binance.com/fapi/v1/premiumIndex?symbol=${sym}`, 3000);
    const r = Number(j?.lastFundingRate);
    if (!Number.isFinite(r)) throw new Error('bad funding');
    return { rate_pct: round(r * 100, 4), annualized_pct: round(r * 100 * 3 * 365, 1), mark_price: round(Number(j.markPrice), 2), next_funding_time: j.nextFundingTime ? new Date(j.nextFundingTime).toISOString() : null };
  };
  const [b, e] = await Promise.allSettled([one('BTCUSDT'), one('ETHUSDT')]);
  if (b.status !== 'fulfilled' && e.status !== 'fulfilled') return null;
  return { source: 'binance_fapi', BTC: b.status === 'fulfilled' ? b.value : null, ETH: e.status === 'fulfilled' ? e.value : null };
}

async function fetchSpotEtfFlows(category = 'btc') {
  const hdr = { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' };
  const get = async (u) => {
    const r = await fetch(u, { headers: hdr, signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  };
  const [d30, y1, all, aum, list] = await Promise.allSettled([
    get(`https://api.coinmarketcap.com/data-api/v3/etf/overview/netflow/chart?category=${category}&range=90d`),
    get(`https://api.coinmarketcap.com/data-api/v3/etf/overview/netflow/chart?category=${category}&range=1y`),
    get(`https://api.coinmarketcap.com/data-api/v3/etf/overview/netflow/chart?category=${category}&range=all`),
    get(`https://api.coinmarketcap.com/data-api/v3/etf/overview/aum/chart?category=${category}&range=all`),
    get(`https://api.coinmarketcap.com/data-api/v3/etf/list?category=${category}`),
  ]);
  const mapPts = (res) => {
    if (res.status !== 'fulfilled') return [];
    return (res.value?.data?.points || [])
      .filter((p) => p && Number.isFinite(Number(p.value)) && p.timestamp)
      .map((p) => ({
        date: new Date(Number(p.timestamp)).toISOString().slice(0, 10),
        netflow_m: round(Number(p.value) / 1e6, 2),
        btc_price: Number.isFinite(Number(p.cryptoPrice)) ? round(Number(p.cryptoPrice), 2) : null,
      }))
      .sort((a, b) => a.date.localeCompare(b.date));
  };
  const flow_30d = mapPts(d30);
  const flow_1y = mapPts(y1);
  const flow_all = mapPts(all);
  const aum_all = aum.status === 'fulfilled'
    ? (aum.value?.data?.points || [])
        .filter((p) => p && Number.isFinite(Number(p.value)) && p.timestamp)
        .map((p) => ({
          date: new Date(Number(p.timestamp)).toISOString().slice(0, 10),
          aum_b: round(Number(p.value) / 1e9, 2),
          btc_price: Number.isFinite(Number(p.cryptoPrice)) ? round(Number(p.cryptoPrice), 2) : null,
        }))
        .sort((a, b) => a.date.localeCompare(b.date))
    : [];

  const rawList = list.status === 'fulfilled' && Array.isArray(list.value?.data) ? list.value.data : [];
  const usSpot = rawList
    .filter((x) => x.country === 'us' && x.type === 'Spot' && (x.aum > 0 || x.marketcap > 0))
    .sort((a, b) => (b.aum || b.marketcap || 0) - (a.aum || a.marketcap || 0));
  const totalAumUsd = usSpot.reduce((acc, x) => acc + (x.aum || x.marketcap || 0), 0);
  const spot_list = usSpot.map((x) => {
    const aumUsd = x.aum || x.marketcap || 0;
    return {
      ticker: x.ticker,
      name: x.name,
      price: Number.isFinite(x.price) ? round(x.price, 2) : null,
      aum_m: round(aumUsd / 1e6, 1),
      share_pct: totalAumUsd > 0 ? round((aumUsd / totalAumUsd) * 100, 1) : null,
      premium_pct: Number.isFinite(x.premiumDiscount) ? round(x.premiumDiscount, 2) : null,
      vol_m: Number.isFinite(x.volume) ? round(x.volume / 1e6, 1) : null,
      fee_pct: Number.isFinite(x.netFee) ? round(x.netFee, 2) : null,
    };
  });

  const latestDay = flow_30d.length ? flow_30d[flow_30d.length - 1] : null;
  const sum5d = flow_30d.length ? round(flow_30d.slice(-5).reduce((a, r) => a + r.netflow_m, 0), 1) : null;
  const sum30d = flow_30d.length ? round(flow_30d.slice(-21).reduce((a, r) => a + r.netflow_m, 0), 1) : null;
  const cumTotalB = flow_all.length
    ? round(flow_all.reduce((a, r) => a + r.netflow_m, 0) / 1000, 2)
    : null;
  const totalAumB = totalAumUsd > 0
    ? round(totalAumUsd / 1e9, 2)
    : (aum_all.length ? aum_all[aum_all.length - 1].aum_b : null);

  if (!flow_30d.length && !spot_list.length) return null;
  const topTicker = category === 'eth' ? 'ETHA' : 'IBIT';
  return {
    updated_at: new Date().toISOString(),
    category,
    source: 'coinmarketcap_etf',
    latest_date: latestDay?.date || null,
    latest_netflow_m: latestDay?.netflow_m ?? null,
    sum_5d_m: sum5d,
    sum_30d_m: sum30d,
    cum_netflow_b: cumTotalB,
    total_aum_b: totalAumB,
    top_ticker: topTicker,
    ibit_share_pct: spot_list.find((x) => x.ticker === topTicker)?.share_pct ?? spot_list[0]?.share_pct ?? null,
    flow_30d,
    flow_1y,
    flow_all,
    aum_all,
    spot_list,
  };
}

// ===== CoinGlass-Style Derivatives & Top 20 Non-Stablecoin Cryptos =====
const DERIV_COINS = [
  { sym: 'BTC',  bn: 'BTCUSDT',      name: 'Bitcoin',     y: 'BTC-USD',       isMajor: true },
  { sym: 'ETH',  bn: 'ETHUSDT',      name: 'Ethereum',    y: 'ETH-USD',       isMajor: true },
  { sym: 'XRP',  bn: 'XRPUSDT',      name: 'XRP',         y: 'XRP-USD',       isMajor: false },
  { sym: 'BNB',  bn: 'BNBUSDT',      name: 'BNB',         y: 'BNB-USD',       isMajor: false },
  { sym: 'SOL',  bn: 'SOLUSDT',      name: 'Solana',      y: 'SOL-USD',       isMajor: false },
  { sym: 'DOGE', bn: 'DOGEUSDT',     name: 'Dogecoin',    y: 'DOGE-USD',      isMajor: false },
  { sym: 'TRX',  bn: 'TRXUSDT',      name: 'TRON',        y: 'TRX-USD',       isMajor: false },
  { sym: 'ADA',  bn: 'ADAUSDT',      name: 'Cardano',     y: 'ADA-USD',       isMajor: false },
  { sym: 'LINK', bn: 'LINKUSDT',     name: 'Chainlink',   y: 'LINK-USD',      isMajor: false },
  { sym: 'AVAX', bn: 'AVAXUSDT',     name: 'Avalanche',   y: 'AVAX-USD',      isMajor: false },
  { sym: 'SUI',  bn: 'SUIUSDT',      name: 'Sui',         y: 'SUI20947-USD',  isMajor: false },
  { sym: 'XLM',  bn: 'XLMUSDT',      name: 'Stellar',     y: 'XLM-USD',       isMajor: false },
  { sym: 'TON',  bn: 'TONUSDT',      name: 'Toncoin',     y: 'TON11419-USD',  isMajor: false },
  { sym: 'HBAR', bn: 'HBARUSDT',     name: 'Hedera',      y: 'HBAR-USD',      isMajor: false },
  { sym: 'SHIB', bn: '1000SHIBUSDT', name: 'Shiba Inu',   y: 'SHIB-USD',      isMajor: false, bnDiv: 1000 },
  { sym: 'DOT',  bn: 'DOTUSDT',      name: 'Polkadot',    y: 'DOT-USD',       isMajor: false },
  { sym: 'LTC',  bn: 'LTCUSDT',      name: 'Litecoin',    y: 'LTC-USD',       isMajor: false },
  { sym: 'BCH',  bn: 'BCHUSDT',      name: 'Bitcoin Cash',y: 'BCH-USD',       isMajor: false },
  { sym: 'UNI',  bn: 'UNIUSDT',      name: 'Uniswap',     y: 'UNI7083-USD',   isMajor: false },
  { sym: 'NEAR', bn: 'NEARUSDT',     name: 'NEAR',        y: 'NEAR-USD',      isMajor: false },
];

async function fetchCoinDerivOne(c, bnPremMap, bnTickMap) {
  const pair = c.bn || `${c.sym}USDT`;
  const okxId = `${c.sym}-USDT-SWAP`;
  const div = c.bnDiv || 1;
  let price = null, funding = null, oiUsd = null, longPct = null, shortPct = null, lsRatio = null, chg24h = null;

  // 1. Batch Binance PremiumIndex + 24hr Ticker (zero extra HTTP calls!)
  const pRow = bnPremMap.get(pair);
  if (pRow && Number.isFinite(Number(pRow.markPrice))) {
    price = Number(pRow.markPrice) / div;
    funding = Number(pRow.lastFundingRate);
  }
  const tRow = bnTickMap.get(pair);
  if (tRow && Number.isFinite(Number(tRow.priceChangePercent))) {
    chg24h = round(Number(tRow.priceChangePercent), 2);
  }

  // 2. Per-coin OI + Top Trader Long/Short Ratio (Binance with OKX fallback)
  try {
    const [oiRes, lsRes] = await Promise.allSettled([
      fetchJSON(`https://fapi.binance.com/fapi/v1/openInterest?symbol=${pair}`, 3500),
      fetchJSON(`https://fapi.binance.com/futures/data/topLongShortAccountRatio?symbol=${pair}&period=1d&limit=1`, 3500),
    ]);
    if (oiRes.status === 'fulfilled' && Number.isFinite(Number(oiRes.value?.openInterest)) && price) {
      oiUsd = Number(oiRes.value.openInterest) * (price * div);
    }
    if (lsRes.status === 'fulfilled' && Array.isArray(lsRes.value) && lsRes.value[0]) {
      const r0 = lsRes.value[0];
      longPct = round(Number(r0.longAccount) * 100, 1);
      shortPct = round(Number(r0.shortAccount) * 100, 1);
      lsRatio = round(Number(r0.longShortRatio), 2);
    }
  } catch {}

  if (funding === null || !oiUsd) {
    try {
      const [okFund, okOi, okLs] = await Promise.allSettled([
        fetchJSON(`https://www.okx.com/api/v5/public/funding-rate?instId=${okxId}`, 4000),
        fetchJSON(`https://www.okx.com/api/v5/public/open-interest?instType=SWAP&instId=${okxId}`, 4000),
        fetchJSON(`https://www.okx.com/api/v5/rubik/stat/contracts/long-short-account-ratio?ccy=${c.sym}&period=1D`, 4000),
      ]);
      if (funding === null && okFund.status === 'fulfilled' && okFund.value?.data?.[0]) {
        funding = Number(okFund.value.data[0].fundingRate);
      }
      if (!oiUsd && okOi.status === 'fulfilled' && okOi.value?.data?.[0]) {
        oiUsd = Number(okOi.value.data[0].oiUsd);
      }
      if (lsRatio === null && okLs.status === 'fulfilled' && Array.isArray(okLs.value?.data) && okLs.value.data[0]) {
        const ratio = Number(okLs.value.data[0][1]);
        if (Number.isFinite(ratio) && ratio > 0) {
          lsRatio = round(ratio, 2);
          longPct = round((ratio / (1 + ratio)) * 100, 1);
          shortPct = round(100 - longPct, 1);
        }
      }
    } catch {}
  }

  // 3. Yahoo 1y history for 7D / 90D % and 52W drawdown
  let chg7d = null, chg90d = null, dd52w = null;
  try {
    const yh = await fetchYahooSeries(c.y, '1y', '1d');
    const rows = yh.rows;
    const n = rows.length;
    if (n >= 2) {
      const cur = rows[n - 1].close;
      if (!price) price = cur;
      if (chg24h === null) chg24h = round(((cur - rows[n - 2].close) / rows[n - 2].close) * 100, 2);
      if (n >= 8) chg7d = round(((cur - rows[n - 8].close) / rows[n - 8].close) * 100, 2);
      if (n >= 91) chg90d = round(((cur - rows[n - 91].close) / rows[n - 91].close) * 100, 2);
      const hi = Math.max(...rows.map((r) => r.close));
      if (hi > 0) dd52w = round(((cur - hi) / hi) * 100, 1);
    }
  } catch {}

  const fundPct = Number.isFinite(funding) ? round(funding * 100, 4) : null;
  const fundAnn = Number.isFinite(funding) ? round(funding * 100 * 3 * 365, 1) : null;
  const prec = price >= 100 ? 2 : price >= 1 ? 3 : price >= 0.01 ? 4 : 6;
  return {
    sym: c.sym,
    name: c.name,
    is_major: c.isMajor,
    price: price ? round(price, prec) : null,
    chg_24h: chg24h,
    chg_7d: chg7d,
    chg_90d: chg90d,
    dd_52w: dd52w,
    funding_pct: fundPct,
    funding_ann_pct: fundAnn,
    oi_m: oiUsd ? round(oiUsd / 1e6, 1) : null,
    long_pct: longPct,
    short_pct: shortPct,
    ls_ratio: lsRatio,
  };
}

async function fetchCryptoDerivatives() {
  const [globalRes, bnPremRes, bnTickRes] = await Promise.allSettled([
    fetchJSON('https://api.coingecko.com/api/v3/global', 7000),
    fetchJSON('https://fapi.binance.com/fapi/v1/premiumIndex', 5000),
    fetchJSON('https://fapi.binance.com/fapi/v1/ticker/24hr', 5000),
  ]);
  const bnPremMap = new Map();
  if (bnPremRes.status === 'fulfilled' && Array.isArray(bnPremRes.value)) {
    for (const r of bnPremRes.value) if (r?.symbol) bnPremMap.set(r.symbol, r);
  }
  const bnTickMap = new Map();
  if (bnTickRes.status === 'fulfilled' && Array.isArray(bnTickRes.value)) {
    for (const r of bnTickRes.value) if (r?.symbol) bnTickMap.set(r.symbol, r);
  }

  const coinRes = await Promise.allSettled(DERIV_COINS.map((c) => fetchCoinDerivOne(c, bnPremMap, bnTickMap)));
  const coins = coinRes
    .filter((r) => r.status === 'fulfilled' && r.value && r.value.price !== null)
    .map((r) => r.value);

  let global = null;
  if (globalRes.status === 'fulfilled' && globalRes.value?.data) {
    const g = globalRes.value.data;
    global = {
      total_mcap_t: Number.isFinite(g.total_market_cap?.usd) ? round(g.total_market_cap.usd / 1e12, 2) : null,
      vol_24h_b: Number.isFinite(g.total_volume?.usd) ? round(g.total_volume.usd / 1e9, 1) : null,
      btc_dom: Number.isFinite(g.market_cap_percentage?.btc) ? round(g.market_cap_percentage.btc, 2) : null,
      eth_dom: Number.isFinite(g.market_cap_percentage?.eth) ? round(g.market_cap_percentage.eth, 2) : null,
      mcap_chg_24h: Number.isFinite(g.market_cap_change_percentage_24h_usd) ? round(g.market_cap_change_percentage_24h_usd, 2) : null,
    };
  }

  const totalOiB = round(coins.reduce((a, c) => a + (c.oi_m || 0), 0) / 1000, 2);
  const btc90 = coins.find((c) => c.sym === 'BTC')?.chg_90d;
  const alts = coins.filter((c) => c.sym !== 'BTC' && Number.isFinite(c.chg_90d));
  const altSeasonScore = Number.isFinite(btc90) && alts.length > 0
    ? Math.round((alts.filter((a) => a.chg_90d > btc90).length / alts.length) * 100)
    : null;

  return {
    updated_at: new Date().toISOString(),
    global,
    total_oi_b: totalOiB,
    alt_season_score: altSeasonScore,
    coins,
  };
}

async function buildCrypto() {
  const majors = [['BTC', 'Bitcoin', 'BTC-USD'], ['ETH', 'Ethereum', 'ETH-USD'], ['SOL', 'Solana', 'SOL-USD']];
  const reqs = await Promise.allSettled([
    ...majors.map(([sym, , y]) => fetchYahooSeries(y, sym === 'BTC' ? '10y' : '1y', '1d')),
    ...majors.map(([sym, , y]) => fetchYahooSeries(y, sym === 'BTC' ? '10y' : '2y', '1wk')),
    ...CRYPTO_ETFS.map((e) => fetchYahooSeries(e.ticker, '1mo', '1d')),
    fetchFundingRates(),
    fetchSpotEtfFlows('btc'),
    fetchSpotEtfFlows('eth'),
    fetchCryptoDerivatives(),
  ]);
  const ok = (i) => (reqs[i].status === 'fulfilled' ? reqs[i].value : null);
  const out = { updated_at: new Date().toISOString(), majors: {}, etfs: [] };
  majors.forEach(([sym, name], i) => {
    const d = ok(i), w = ok(i + 3);
    if (!d || !w) { console.warn(`[WARN] crypto ${sym} fetch failed`); return; }
    try {
      out.majors[sym] = buildCryptoMajor(sym, name, d, w);
      if (sym === 'BTC') {
        out.btc_history_1y = buildBtcHistory(d, w);
        out.btc_cycle = buildBtcCycle(d, w);
      }
    } catch (e) { console.warn('[WARN]', e.message); }
  });
  CRYPTO_ETFS.forEach((meta, i) => {
    const r = ok(6 + i);
    if (!r) return;
    try { out.etfs.push(buildCryptoEtf(meta, r)); } catch (e) { console.warn('[WARN]', e.message); }
  });
  const btcD = ok(0), ethD = ok(1);
  if (btcD && ethD) {
    const ethMap = new Map(ethD.rows.map((r) => [r.date, r.close]));
    const ratios = btcD.rows.filter((r) => ethMap.has(r.date)).map((r) => ({ date: r.date, ratio: ethMap.get(r.date) / r.close }));
    if (ratios.length > 21) {
      const cur = ratios[ratios.length - 1].ratio, prev = ratios[ratios.length - 21].ratio;
      const ch = ((cur - prev) / prev) * 100;
      out.eth_btc_ratio = {
        ratio: round(cur, 5), change_20d_pct: round(ch, 2),
        trend: ch > 3 ? 'ETH 相對轉強 (風險偏好上升)' : ch < -3 ? 'BTC 主導 (避險/資金回流 BTC)' : '盤整',
        history_60d: ratios.slice(-60).map((r) => ({ date: r.date, ratio: round(r.ratio, 5) })),
      };
    }
  }
  const fr = reqs[reqs.length - 4];
  out.funding_rates = fr.status === 'fulfilled' ? fr.value : null;
  const btcFlows = reqs[reqs.length - 3];
  out.btc_etf_flows = btcFlows.status === 'fulfilled' ? btcFlows.value : null;
  const ethFlows = reqs[reqs.length - 2];
  out.eth_etf_flows = ethFlows.status === 'fulfilled' ? ethFlows.value : null;
  const derivs = reqs[reqs.length - 1];
  out.derivatives = derivs.status === 'fulfilled' ? derivs.value : null;
  return out;
}

async function main() {
  console.log('=== Taiwan Market War Room: Fetching Live Data ===');

  let existing = {};
  if (fs.existsSync(DATA_PATH)) {
    try {
      existing = JSON.parse(fs.readFileSync(DATA_PATH, 'utf8'));
    } catch {
      existing = {};
    }
  }

  // Parallel fetches
  const [
    twiiDailyRes,
    twiiWeeklyRes,
    finmindRes,
    twseRecentRes,
    taifexRes,
    foreignTxHistRes,
    marginRes,
    vixRes,
    tnxRes,
    dxyRes,
    twdRes,
    soxRes,
    tsmRes,
    goldRes,
    pceRes,
    effrRes,
    hyRes,
    newsRes,
    spxRes,
    ixicRes,
    btcHomeRes,
    twoiiRes,
    vipRes,
    cryptoNewsRes,
    ...zqResults
  ] = await Promise.allSettled([
    fetchYahooSeries('^TWII', '2y', '1d'),
    fetchYahooSeries('^TWII', '10y', '1wk'),
    fetchFinMindInstitutional(),
    fetchTwseBfiRecent(12),
    fetchTaifexData(),
    fetchForeignTxHistory(existing.foreign_tx_daily || []),
    fetchTwseMargin(),
    fetchYahooSeries('^VIX', 'max', '1d'),
    fetchYahooSeries('^TNX', 'max', '1d'),
    fetchYahooSeries('DX-Y.NYB', 'max', '1d'),
    fetchYahooSeries('TWD=X', 'max', '1d'),
    fetchYahooSeries('^SOX', 'max', '1d'),
    fetchYahooSeries('TSM', 'max', '1d'),
    fetchYahooSeries('GC=F', 'max', '1d'),
    fetchFredSeries('PCEPILFE', { yoy: true, maxPoints: 9999 }),
    fetchFredSeries('DFF', { yoy: false, maxPoints: 9999, weekdaysOnly: true }),
    fetchFredSeries('BAMLH0A0HYM2', { yoy: false, maxPoints: 9999 }),
    fetchFinancialNews(),
    fetchYahooSeries('^GSPC', '3mo', '1d'),
    fetchYahooSeries('^IXIC', '3mo', '1d'),
    fetchYahooSeries('BTC-USD', '3mo', '1d'),
    fetchYahooSeries('0051.TW', '2y', '1d'),
    fetchVipFeed(),
    fetchCryptoNews(),
    ...ZQ_SYMBOLS.map((sym) => fetchYahooSeries(sym, '2mo', '1d')),
  ]);

  // Build TAIEX price map
  const taiexMap = new Map();
  const twiiDaily = twiiDailyRes.status === 'fulfilled' ? twiiDailyRes.value.rows : [];
  for (let i = 0; i < twiiDaily.length; i++) {
    const r = twiiDaily[i];
    const prev = i > 0 ? twiiDaily[i - 1].close : r.close;
    taiexMap.set(r.date, {
      close: round(r.close, 2),
      change: round(r.close - prev, 2),
      change_pct: prev > 0 ? round(((r.close - prev) / prev) * 100, 2) : 0,
    });
  }

  // Merge institutional daily series: existing -> FinMind -> TWSE BFI82U recent
  const instMap = new Map();
  for (const r of existing.institutional_daily || []) {
    instMap.set(r.date, { ...r });
  }
  if (finmindRes.status === 'fulfilled') {
    for (const r of finmindRes.value) {
      instMap.set(r.date, { ...(instMap.get(r.date) || {}), ...r });
    }
    console.log(`[OK] FinMind institutional rows: ${finmindRes.value.length}`);
  } else {
    console.warn('[WARN] FinMind failed:', finmindRes.reason?.message);
  }
  if (twseRecentRes.status === 'fulfilled') {
    for (const r of twseRecentRes.value) {
      instMap.set(r.date, { ...(instMap.get(r.date) || {}), ...r });
    }
    console.log(`[OK] TWSE BFI82U recent rows: ${twseRecentRes.value.length}`);
  }

  // Attach TAIEX close & change
  const institutional_daily = Array.from(instMap.values())
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((r) => {
      const px = taiexMap.get(r.date);
      return {
        ...r,
        taiex: px ? px.close : (r.taiex ?? null),
        taiex_change: px ? px.change : (r.taiex_change ?? null),
      };
    });

  // Compute Weekly EMA 20/50/100/200 from ^TWII 10y weekly
  let weekly_emas = existing.weekly_emas || {
    ema20: 41811,
    ema50: 39756,
    ema100: 34744,
    ema200: 28606,
    source: 'cached',
  };
  if (twiiWeeklyRes.status === 'fulfilled' && twiiWeeklyRes.value.rows.length >= 200) {
    const wCloses = twiiWeeklyRes.value.rows.map((r) => r.close);
    const e20 = calcEMA(wCloses, 20);
    const e50 = calcEMA(wCloses, 50);
    const e100 = calcEMA(wCloses, 100);
    const e200 = calcEMA(wCloses, 200);
    const lastIdx = wCloses.length - 1;
    weekly_emas = {
      ema20: round(e20[lastIdx], 0),
      ema50: round(e50[lastIdx], 0),
      ema100: round(e100[lastIdx], 0),
      ema200: round(e200[lastIdx], 0),
      source: 'yahoo_^TWII_1W',
    };
    console.log('[OK] Weekly EMAs computed:', weekly_emas);
  }

  // Compute Daily Technicals from ^TWII
  let technicals = existing.technicals || {
    close: 38040.02,
    txf_close: 37988,
    high_250d: 50265,
    drawdown_pct: -24.1,
    rsi14: 45.1,
    sma20: 38931,
    sma60: 42645,
    sma200: 42353,
    sma240: 40652,
  };
  if (twiiDaily.length >= 60) {
    const dCloses = twiiDaily.map((r) => r.close);
    const dHighs = twiiDaily.map((r) => r.high);
    const lastClose = dCloses[dCloses.length - 1];
    const hi250 = Math.max(...dHighs.slice(-250));
    const ddPct = ((lastClose - hi250) / hi250) * 100;
    const sma20 = calcSMA(dCloses, 20);
    const sma60 = calcSMA(dCloses, 60);
    const sma200 = calcSMA(dCloses, 200) ?? technicals.sma200;
    const sma240 = calcSMA(dCloses, 240) ?? technicals.sma240;
    const bias200 = sma200 ? ((lastClose - sma200) / sma200) * 100 : null;
    const rsi2 = calcRSI(dCloses, 2);

    // 近 15 日最低 RSI(14)（記憶視窗：避免「當日超賣」與「現貨翻買反彈」時序衝突）
    let rsi14Min15 = calcRSI(dCloses, 14);
    const rsiStart = Math.max(20, dCloses.length - 15);
    for (let i = rsiStart; i <= dCloses.length; i++) {
      const rv = calcRSI(dCloses.slice(0, i), 14);
      if (rv !== null && (rsi14Min15 === null || rv < rsi14Min15)) rsi14Min15 = rv;
    }

    // 近 30 日內自 250 日高點之最深回撤（判斷是否剛經歷 >= 20% 便宜區）
    let dd30Min = ddPct;
    const startIdx = Math.max(1, dCloses.length - 30);
    for (let i = startIdx; i < dCloses.length; i++) {
      const hWin = Math.max(...dHighs.slice(Math.max(0, i - 249), i + 1));
      if (hWin > 0) {
        const ddI = ((dCloses[i] - hWin) / hWin) * 100;
        if (ddI < dd30Min) dd30Min = ddI;
      }
    }

    // 標準 TradingView MACD (12, 26, 9)
    const e12 = calcEMA(dCloses, 12);
    const e26 = calcEMA(dCloses, 26);
    const difArr = dCloses.map((_, i) => (e12[i] !== null && e26[i] !== null ? e12[i] - e26[i] : null));
    const validDifs = difArr.filter((v) => v !== null);
    const deaValid = calcEMA(validDifs, 9);
    const macdDif = validDifs.length ? validDifs[validDifs.length - 1] : null;
    const macdDea = deaValid.length ? deaValid[deaValid.length - 1] : null;
    const macdHist = macdDif !== null && macdDea !== null ? macdDif - macdDea : null;

    technicals = {
      ...technicals,
      close: round(lastClose, 2),
      high_250d: round(hi250, 2),
      drawdown_pct: round(ddPct, 1),
      dd30_min_pct: round(dd30Min, 1),
      rsi14: round(calcRSI(dCloses, 14), 1),
      rsi14_min15: round(rsi14Min15, 1),
      rsi2: round(rsi2, 1),
      sma20: round(sma20, 0),
      sma60: round(sma60, 0),
      sma200: round(sma200, 0),
      sma240: round(sma240, 0),
      bias200_pct: round(bias200, 2),
      macd_dif: round(macdDif, 1),
      macd_dea: round(macdDea, 1),
      macd_hist: round(macdHist, 1),
    };
  }

  // Merge Futures / Retail Sentiment
  const prevChips = existing.futures_chips || {};
  const tf = taifexRes.status === 'fulfilled' ? taifexRes.value : {};
  const mg = marginRes.status === 'fulfilled' && marginRes.value ? marginRes.value : {};

  const futures_chips = {
    date: tf.date || prevChips.date || '2026-12-24',
    tx_foreign_net: tf.tx_foreign_net ?? prevChips.tx_foreign_net ?? -99484,
    tx_foreign_long: tf.tx_foreign_long ?? prevChips.tx_foreign_long ?? 6071,
    tx_foreign_short: tf.tx_foreign_short ?? prevChips.tx_foreign_short ?? 105555,
    mtx_retail_ratio: tf.mtx_retail_ratio ?? prevChips.mtx_retail_ratio ?? 20.96,
    tmf_retail_ratio: tf.tmf_retail_ratio ?? prevChips.tmf_retail_ratio ?? 19.16,
    pc_ratio: tf.pc_ratio ?? prevChips.pc_ratio ?? 59.95,
    put_oi: tf.put_oi ?? prevChips.put_oi ?? 57700,
    call_oi: tf.call_oi ?? prevChips.call_oi ?? 96253,
    margin_balance_yi: mg.margin_balance_yi ?? prevChips.margin_balance_yi ?? 4203.95,
    margin_maintenance_pct: prevChips.margin_maintenance_pct ?? 154.46,
  };

  // Append to futures history if new date
  const fHistMap = new Map();
  for (const h of existing.futures_history || []) fHistMap.set(h.date, h);
  if (futures_chips.date) {
    fHistMap.set(futures_chips.date, {
      date: futures_chips.date,
      tx_foreign_net: futures_chips.tx_foreign_net,
      mtx_retail_ratio: futures_chips.mtx_retail_ratio,
      pc_ratio: futures_chips.pc_ratio,
    });
  }
  const futures_history = Array.from(fHistMap.values())
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(-120);

  // Merge full daily Foreign TX Futures OI history (for interactive chart & 30d table)
  const txDailyMap = new Map();
  for (const r of existing.foreign_tx_daily || []) {
    txDailyMap.set(r.date, { ...r });
  }
  if (foreignTxHistRes.status === 'fulfilled') {
    for (const r of foreignTxHistRes.value) {
      txDailyMap.set(r.date, { ...(txDailyMap.get(r.date) || {}), ...r });
    }
    console.log(`[OK] FinMind Foreign TX history rows fetched: ${foreignTxHistRes.value.length}`);
  } else {
    console.warn('[WARN] FinMind Foreign TX history failed:', foreignTxHistRes.reason?.message);
  }
  if (futures_chips.date && futures_chips.tx_foreign_long !== null && futures_chips.tx_foreign_short !== null) {
    txDailyMap.set(futures_chips.date, {
      date: futures_chips.date,
      long_oi: Math.round(futures_chips.tx_foreign_long),
      short_oi: Math.round(futures_chips.tx_foreign_short),
      net_oi: Math.round(futures_chips.tx_foreign_net),
    });
  }

  const instTaiexMap = new Map();
  for (const r of institutional_daily) {
    if (r.taiex !== null && r.taiex !== undefined) instTaiexMap.set(r.date, r.taiex);
  }
  const txSorted = Array.from(txDailyMap.values()).sort((a, b) => a.date.localeCompare(b.date));
  const foreign_tx_daily = txSorted.map((r, i) => {
    const prev = i > 0 ? txSorted[i - 1] : null;
    const px = taiexMap.get(r.date)?.close ?? instTaiexMap.get(r.date) ?? r.taiex ?? null;
    return {
      date: r.date,
      long_oi: r.long_oi,
      short_oi: r.short_oi,
      net_oi: r.net_oi,
      long_change: prev ? r.long_oi - prev.long_oi : 0,
      short_change: prev ? r.short_oi - prev.short_oi : 0,
      net_change: prev ? r.net_oi - prev.net_oi : 0,
      taiex: px,
    };
  });
  console.log(`[OK] Foreign TX daily total rows: ${foreign_tx_daily.length}`);

  // Macro & Risk helper
  function latestYahoo(res, fallback) {
    if (res.status === 'fulfilled' && res.value.rows.length >= 2) {
      const rows = res.value.rows;
      const last = rows[rows.length - 1];
      const prev = rows[rows.length - 2];
      return {
        value: round(last.close, 2),
        change_pct: prev.close > 0 ? round(((last.close - prev.close) / prev.close) * 100, 2) : 0,
        date: last.date,
      };
    }
    return fallback;
  }

  const prevMacro = existing.macro || {};
  const macro = {
    vix: latestYahoo(vixRes, prevMacro.vix || { value: 14.82, change_pct: -4.1, date: '2026-12-24' }),
    us10y: latestYahoo(tnxRes, prevMacro.us10y || { value: 5.02, change_pct: 0.4, date: '2026-12-24' }),
    dxy: latestYahoo(dxyRes, prevMacro.dxy || { value: 105.46, change_pct: 0.2, date: '2026-12-24' }),
    usdtwd: latestYahoo(twdRes, prevMacro.usdtwd || { value: 33.06, change_pct: 0.15, date: '2026-12-24' }),
    sox: latestYahoo(soxRes, prevMacro.sox || { value: 9743.25, change_pct: -0.9, date: '2026-12-24' }),
    tsm: latestYahoo(tsmRes, prevMacro.tsm || { value: 348.11, change_pct: -0.5, date: '2026-12-24' }),
    gold: latestYahoo(goldRes, prevMacro.gold || { value: 3659.1, change_pct: -0.54, date: '2026-12-24' }),
    core_pce: pceRes.status === 'fulfilled' && pceRes.value?.latest ? pceRes.value.latest : (prevMacro.core_pce || { value: 3.4, date: '2026-11-01' }),
    effr: effrRes.status === 'fulfilled' && effrRes.value?.latest ? effrRes.value.latest : (prevMacro.effr || { value: 4.14, date: '2026-12-10' }),
    hy_spread: hyRes.status === 'fulfilled' && hyRes.value?.latest ? hyRes.value.latest : (prevMacro.hy_spread || { value: 3.76, date: '2026-12-10' }),
  };

  // Macro historical series for interactive ECharts trend charts (full multi-decade history)
  function yahooHistory(res, fallback = []) {
    if (res.status === 'fulfilled' && Array.isArray(res.value?.rows) && res.value.rows.length > 0) {
      const mapped = res.value.rows.map((r) => ({ date: r.date, value: round(r.close, 2) }));
      return compactMacroHistory(mapped);
    }
    return fallback;
  }
  const prevMacroHist = existing.macro_history || {};
  const macro_history = {
    vix: yahooHistory(vixRes, prevMacroHist.vix || []),
    us10y: yahooHistory(tnxRes, prevMacroHist.us10y || []),
    dxy: yahooHistory(dxyRes, prevMacroHist.dxy || []),
    usdtwd: yahooHistory(twdRes, prevMacroHist.usdtwd || []),
    sox: yahooHistory(soxRes, prevMacroHist.sox || []),
    tsm: yahooHistory(tsmRes, prevMacroHist.tsm || []),
    gold: yahooHistory(goldRes, prevMacroHist.gold || []),
    core_pce: pceRes.status === 'fulfilled' && pceRes.value?.history ? pceRes.value.history : (prevMacroHist.core_pce || []),
    effr: effrRes.status === 'fulfilled' && effrRes.value?.history ? effrRes.value.history : (prevMacroHist.effr || []),
    hy_spread: hyRes.status === 'fulfilled' && hyRes.value?.history ? hyRes.value.history : (prevMacroHist.hy_spread || []),
  };
  console.log(
    '[OK] macro_history lengths:',
    Object.fromEntries(Object.entries(macro_history).map(([k, v]) => [k, v.length]))
  );

  // FedWatch (ZQ futures) + Taiwan CBC Rates
  const zqMap = new Map();
  ZQ_SYMBOLS.forEach((sym, i) => {
    const res = zqResults[i];
    if (res?.status === 'fulfilled' && Array.isArray(res.value?.rows) && res.value.rows.length > 0) {
      zqMap.set(sym, res.value.rows);
    }
  });
  const rates = {
    fed: buildFedRatesFromZq(zqMap, macro.effr?.value ?? 4.14),
    taiwan: buildTaiwanRates(FED_CURRENT_RANGE_BPS),
  };
  console.log(`[OK] Rates computed (source=${rates.fed.source}, ZQ contracts=${zqMap.size}/${ZQ_SYMBOLS.length})`);

  // Summary KPIs for institutional
  const latestInst = institutional_daily[institutional_daily.length - 1] || {};
  const institutional_summary = {
    date: latestInst.date || '2026-12-24',
    taiex: latestInst.taiex || technicals.close,
    taiex_change: latestInst.taiex_change ?? 768.89,
    foreign: {
      today: latestInst.foreign ?? 253.0,
      d5: sumLast(institutional_daily, 'foreign', 5),
      d20: sumLast(institutional_daily, 'foreign', 20),
      d60: sumLast(institutional_daily, 'foreign', 60),
      streak: calcStreak(institutional_daily, 'foreign'),
    },
    trust: {
      today: latestInst.trust ?? -49.9,
      d5: sumLast(institutional_daily, 'trust', 5),
      d20: sumLast(institutional_daily, 'trust', 20),
      d60: sumLast(institutional_daily, 'trust', 60),
      streak: calcStreak(institutional_daily, 'trust'),
    },
    dealer: {
      today: latestInst.dealer_total ?? 20.69,
      d5: sumLast(institutional_daily, 'dealer_total', 5),
      d20: sumLast(institutional_daily, 'dealer_total', 20),
      d60: sumLast(institutional_daily, 'dealer_total', 60),
      streak: calcStreak(institutional_daily, 'dealer_total'),
    },
    total: {
      today: latestInst.total ?? 223.79,
      d5: sumLast(institutional_daily, 'total', 5),
      d20: sumLast(institutional_daily, 'total', 20),
      d60: sumLast(institutional_daily, 'total', 60),
      streak: calcStreak(institutional_daily, 'total'),
    },
  };

  // ===== Fear & Greed (computed before bottom_model so F&G <= 18 integrates into pure left-side signals) =====
  const vixRowsFg = vixRes.status === 'fulfilled'
    ? vixRes.value.rows.map((r) => ({ date: r.date, value: round(r.close, 2) }))
    : (macro_history.vix || []).map((r) => ({ date: r.date, value: r.value }));
  let taiwanFg = null;
  try {
    taiwanFg = buildTaiwanFearGreed({
      twiiRows: twiiDaily,
      instDaily: institutional_daily,
      vixRows: vixRowsFg,
      chips: futures_chips,
      futHist: futures_history,
    });
  } catch (e) { console.warn('[WARN] Taiwan F&G failed:', e.message); }
  const fgHist15 = (taiwanFg?.history_90d || []).slice(-15).map((r) => r.score).filter(Number.isFinite);
  const fgNow = taiwanFg?.score ?? 50;
  const fgMin15 = fgHist15.length ? round(Math.min(...fgHist15, fgNow), 1) : fgNow;
  const fgWashOk = fgMin15 <= 18;

  // VIX 近 10 日最高值（用於跨市場恐慌大底判定）
  let vixPeak10 = macro.vix.value;
  if (vixRes.status === 'fulfilled' && vixRes.value.rows.length > 0) {
    const recentVix = vixRes.value.rows.slice(-10).map((r) => r.close).filter(Number.isFinite);
    if (recentVix.length) vixPeak10 = round(Math.max(...recentVix), 2);
  }
  technicals.vix_peak10 = vixPeak10;

  // ===== Pure Left-Side Bottom Probability Model (Zero Right-Side Conflict) =====
  const dd30MinVal = technicals.dd30_min_pct ?? technicals.drawdown_pct ?? 0;
  const priceCheap = dd30MinVal <= -20 || (technicals.close ?? 999999) <= (weekly_emas.ema100 ?? 34800) * 1.03;
  const rsi14Now = technicals.rsi14 ?? 50;
  const rsi14Min15 = technicals.rsi14_min15 ?? rsi14Now;
  const rsiWashOk = rsi14Min15 <= 35;
  const vixPanicOk = vixPeak10 >= 28;
  const retailOk = futures_chips.mtx_retail_ratio <= 0;
  const retailOverheated = futures_chips.mtx_retail_ratio >= 15;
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
      detail: `小台 ${futures_chips.mtx_retail_ratio >= 0 ? '+' : ''}${futures_chips.mtx_retail_ratio}% ｜ 維持率 ${marginPct}%`,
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
  if (!retailOk) missingHints.push(`小台散戶仍偏多 (${futures_chips.mtx_retail_ratio >= 0 ? '+' : ''}${futures_chips.mtx_retail_ratio}%)`);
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

  // 長線景氣與地緣大底概率 (6-18月)：以「總體經濟週期 ＋ 地緣政治風險」為主
  const nextFedM = rates.fed?.meetings?.[0];
  let nextHikeProb = 0;
  if (nextFedM && Array.isArray(rates.fed?.current_range_bps)) {
    const curLow = rates.fed.current_range_bps[0];
    for (const [bk, pv] of Object.entries(nextFedM.probs || {})) {
      if (parseInt(String(bk).split('-')[0], 10) > curLow) nextHikeProb += Number(pv) || 0;
    }
  }
  const us10yV = macro.us10y?.value ?? 5.0;
  const pceV = macro.core_pce?.value ?? 3.4;
  const dxyV = macro.dxy?.value ?? 106;
  const hyV = macro.hy_spread?.value ?? 3.5;
  const goldV = macro.gold?.value ?? 3500;
  const vipArrTmp = vipRes.status === 'fulfilled' && Array.isArray(vipRes.value) ? vipRes.value : (existing.vip_feed || []);
  const geoHits = vipArrTmp.filter((v) => /戰|伊朗|俄烏|關稅|制裁|核|中東|衝突|台海/.test(v.title || '')).length;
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
  if (nextHikeProb >= 50) longReasons.push(`Fed 升息機率 ${round(nextHikeProb, 0)}%`);
  if (us10yV >= 4.8) longReasons.push(`美債10Y ${us10yV}%`);
  if (pceV >= 3.0) longReasons.push(`PCE ${pceV}%`);
  if (dxyV >= 105) longReasons.push(`DXY ${dxyV}`);
  if (geoHigh) longReasons.push('地緣/關稅風險偏高');
  const longBottomNote = longReasons.length > 0
    ? `壓抑因子：${longReasons.slice(0, 3).join('・')}`
    : '總經轉寬鬆、地緣風險降溫，有利長線大底成形';

  // 26 年真實回測驗證通過之 3 套進階左側抄底系統即時訊號
  const curClose = technicals.close ?? 0;
  const curSma60 = technicals.sma60 ?? 0;
  const curSma200 = technicals.sma200 ?? 0;
  const curBias200 = technicals.bias200_pct ?? (curSma200 ? round(((curClose - curSma200) / curSma200) * 100, 2) : 0);
  const curDd30 = technicals.dd30_min_pct ?? technicals.drawdown_pct ?? 0;
  const curRsi2 = technicals.rsi2 ?? 50;
  const distTo60 = curClose > 0 && curSma60 > 0 ? round(((curSma60 - curClose) / curClose) * 100, 1) : 0;

  const sys1Cond1 = curDd30 <= -20.0;
  const sys1Cond2 = curSma60 > 0 && curClose > curSma60;
  const sys2Cond1 = curBias200 <= -10.0;
  const sys2Cond2 = vixPeak10 >= 30.0;
  const sys3Cond1 = curSma200 > 0 && curClose > curSma200;
  const sys3Cond2 = curRsi2 <= 5.0;

  const verified_dip_systems = [
    {
      id: 'dd20_reclaim_60ma',
      name: '回撤 ≥ 20% ＋ 站回 60MA 季線確認',
      tag: '左側價格 × 右側確認',
      pf: 3.84,
      win_rate: 31.4,
      trades: 35,
      total_return_pct: 199.5,
      mdd: 25.1,
      triggered: sys1Cond1 && sys1Cond2,
      conditions: [
        { label: '近 30 日曾回撤 ≥ 20% 便宜區', current: `${curDd30}%`, passed: sys1Cond1 },
        { label: '收盤站回 60MA 季線確認止跌', current: `${fmtIntStr(curSma60)} (距 ${distTo60 >= 0 ? '+' : ''}${distTo60}%)`, passed: sys1Cond2 },
      ],
      exit_rule: '收盤跌破 60MA 季線或 -10% 止損',
    },
    {
      id: 'vix30_bias200',
      name: '雙重恐慌大底（VIX ≥ 30 ＋ 年線乖離 ≤ -10%）',
      tag: '跨市場恐慌共振',
      pf: 2.13,
      win_rate: 66.7,
      trades: 18,
      total_return_pct: 127.0,
      mdd: 35.2,
      triggered: sys2Cond1 && sys2Cond2,
      conditions: [
        { label: '200MA 年線負乖離 ≤ -10%', current: `${curBias200}%`, passed: sys2Cond1 },
        { label: '美股 VIX 10 日內飆破 30', current: `最高 ${vixPeak10} (現 ${macro.vix.value})`, passed: sys2Cond2 },
      ],
      exit_rule: '收盤站回 200MA 年線獲利了結',
    },
    {
      id: 'connors_rsi2',
      name: 'Connors RSI(2) ≤ 5 牛市急殺抄底',
      tag: '多頭格局短線撿便宜',
      pf: 1.25,
      win_rate: 62.0,
      trades: 108,
      total_return_pct: 20.2,
      mdd: 26.6,
      triggered: sys3Cond1 && sys3Cond2,
      conditions: [
        { label: '大盤位於 200MA 年線之上', current: `${curBias200 >= 0 ? '+' : ''}${curBias200}%`, passed: sys3Cond1 },
        { label: '2 日極端超賣 RSI(2) ≤ 5', current: `${curRsi2}`, passed: sys3Cond2 },
      ],
      exit_rule: '收盤站回 5MA 短線落袋出場',
    },
    {
      id: 'fg_extreme_fear',
      name: '極度恐慌左側抄底（台股恐慌貪婪 ≤ 18）',
      tag: '22 年情緒極值・距最低點中位數 5 日',
      pf: 4.12,
      win_rate: 85.7,
      trades: 7,
      total_return_pct: 174.5,
      mdd: 13.5,
      triggered: fgWashOk,
      conditions: [
        { label: '近 15 日恐慌貪婪觸及 ≤ 18 黃金抄底線', current: `最低 ${fgMin15} (現 ${fgNow})`, passed: fgWashOk },
        { label: '史詩級壓滿區：恐慌貪婪 ≤ 15 (半年勝率100%)', current: `現 ${fgNow} (距 15 差 ${round(fgNow - 15, 1)})`, passed: fgMin15 <= 15 },
      ],
      exit_rule: '左側分批買入並持有 3–6 個月（半年中位數 +17.8% / 1 年 +24.6%）',
    },
  ];

  function fmtIntStr(v) {
    return v ? Math.round(v).toLocaleString('en-US') : '--';
  }

  // ===== US & Crypto Fear & Greed + Crypto =====
  let usFg = null;
  try {
    usFg = buildUsFearGreed({
      macro,
      soxRows: soxRes.status === 'fulfilled' ? soxRes.value.rows : [],
      dxyRows: dxyRes.status === 'fulfilled' ? dxyRes.value.rows : [],
    });
  } catch (e) { console.warn('[WARN] US F&G failed:', e.message); }
  const [cryptoFgRes, cryptoRes, usChipsRes] = await Promise.allSettled([
    fetchCryptoFearGreed(),
    buildCrypto(),
    buildUsChips(existing.us_chips),
  ]);
  const us_chips = usChipsRes.status === 'fulfilled' ? usChipsRes.value : (existing.us_chips || null);
  if (us_chips?.cnn_fg && usFg) {
    usFg = {
      ...usFg,
      score: us_chips.cnn_fg.score,
      label: us_chips.cnn_fg.label,
      date: us_chips.cnn_fg.date || usFg.date,
      source: 'CNN Fear & Greed (Official)',
    };
  }
  const fear_greed = {
    updated_at: new Date().toISOString(),
    taiwan: taiwanFg || existing.fear_greed?.taiwan || null,
    us: usFg || existing.fear_greed?.us || null,
    crypto: cryptoFgRes.status === 'fulfilled' ? cryptoFgRes.value : (existing.fear_greed?.crypto || null),
  };
  const crypto = cryptoRes.status === 'fulfilled' && Object.keys(cryptoRes.value.majors).length ? cryptoRes.value : (existing.crypto || null);
  console.log(`[OK] Fear&Greed TW=${fear_greed.taiwan?.score} US=${fear_greed.us?.score} Crypto=${fear_greed.crypto?.score}; US chips COT_SPX=${us_chips?.cot_spx?.length} DIX=${us_chips?.dix_gex?.length} OI=${us_chips?.cluster_buys?.length}`);

  // Taiwan Breadth: TAIEX (^TWII) vs OTC (^TWOII) "拉積盤偵測"
  let tw_breadth = existing.tw_breadth || null;
  if (twiiDaily.length >= 60 && twoiiRes.status === 'fulfilled' && twoiiRes.value?.rows?.length >= 60) {
    const otcMap = new Map(twoiiRes.value.rows.map((r) => [r.date, r.close]));
    const paired = twiiDaily
      .filter((r) => otcMap.has(r.date))
      .map((r) => ({ date: r.date, twii: round(r.close, 2), otc: round(otcMap.get(r.date), 2) }))
      .slice(-250);
    if (paired.length >= 25) {
      const b0 = paired[0];
      const last = paired[paired.length - 1];
      const p20 = paired[Math.max(0, paired.length - 21)];
      const p60 = paired[Math.max(0, paired.length - 61)];
      const tw20 = round(((last.twii - p20.twii) / p20.twii) * 100, 2);
      const otc20 = round(((last.otc - p20.otc) / p20.otc) * 100, 2);
      const spread20 = round(tw20 - otc20, 2);
      const tw60 = round(((last.twii - p60.twii) / p60.twii) * 100, 2);
      const otc60 = round(((last.otc - p60.otc) / p60.otc) * 100, 2);
      const status = spread20 >= 4
        ? '⚠️ 拉積盤警戒（權值股獨強、中小型落後）'
        : spread20 <= -4
          ? '🚀 中小型補漲（內資主力活絡）'
          : '✅ 權值與中小型步調一致（結構健康）';
      tw_breadth = {
        date: last.date,
        twii_20d_pct: tw20,
        otc_20d_pct: otc20,
        spread_20d_pct: spread20,
        twii_60d_pct: tw60,
        otc_60d_pct: otc60,
        status,
        history: paired.map((p) => ({
          date: p.date,
          twii_idx: round((p.twii / b0.twii) * 100, 2),
          otc_idx: round((p.otc / b0.otc) * 100, 2),
          twii: p.twii,
          otc: p.otc,
        })),
      };
    }
  }

  const news =
    newsRes.status === 'fulfilled' && Array.isArray(newsRes.value) && newsRes.value.length > 0
      ? newsRes.value
      : (existing.news || []);
  console.log(`[OK] Financial news items: ${news.length}`);

  const home_markets = [
    buildHomeMarketItem({ key: 'twii', name: '加權指數', sub: 'TAIEX', symbol: '^TWII', jump: 'institutional' }, twiiDaily),
    buildHomeMarketItem({ key: 'spx', name: '標普 500', sub: 'S&P 500', symbol: '^GSPC', jump: 'macro' }, spxRes.status === 'fulfilled' ? spxRes.value.rows : []),
    buildHomeMarketItem({ key: 'ixic', name: '那斯達克', sub: 'NASDAQ', symbol: '^IXIC', jump: 'macro' }, ixicRes.status === 'fulfilled' ? ixicRes.value.rows : []),
    buildHomeMarketItem({ key: 'btc', name: '比特幣', sub: 'BTC / USD', symbol: 'BTC-USD', jump: 'crypto-etf' }, btcHomeRes.status === 'fulfilled' ? btcHomeRes.value.rows : []),
  ].filter(Boolean);
  const finalHomeMarkets = home_markets.length > 0 ? home_markets : (existing.home_markets || []);

  const vip_feed =
    vipRes.status === 'fulfilled' && Array.isArray(vipRes.value) && vipRes.value.length > 0
      ? vipRes.value
      : (existing.vip_feed || []);
  const crypto_news =
    cryptoNewsRes.status === 'fulfilled' && Array.isArray(cryptoNewsRes.value) && cryptoNewsRes.value.length > 0
      ? cryptoNewsRes.value
      : (existing.crypto_news || []);
  console.log(`[OK] Home markets: ${finalHomeMarkets.length}, VIP feed items: ${vip_feed.length}, Crypto news: ${crypto_news.length}`);

  const payload = {
    updated_at: new Date().toISOString(),
    data_date: institutional_summary.date,
    technicals,
    weekly_emas,
    verified_dip_systems,
    dca_plan: {
      tiers: [
        { name: '第 1 批（慢速 DCA 起手）', range_low: 31000, range_high: 32500, trigger: 32000, weight_pct: 20, desc: '4 月大平台 31,262 上緣、高點回撤 -36%' },
        { name: '第 2 批（大量 DCA 主力）', range_low: 29000, range_high: 31000, trigger: 30500, weight_pct: 50, desc: '逼近 2027 Q1 週線 EMA 200 黃金帶（實測 PF 40.3）' },
        { name: '第 3 批（終極恐慌掃貨）', range_low: 25000, range_high: 29000, trigger: 29000, weight_pct: 30, desc: '週線 EMA 200 鐵板插針／恐慌斷頭壓滿區' },
      ],
      backtest_benchmarks: [
        { name: '週線 EMA 200 觸碰', pf: 40.315, mdd: 3.40, win_rate: 77.78, trades: 9 },
        { name: '週線 EMA 100 觸碰', pf: 7.558, mdd: 6.87, win_rate: 76.19, trades: 21 },
        { name: '回撤≥20%+站回60MA', pf: 3.84, mdd: 25.1, win_rate: 31.4, trades: 35 },
        { name: '日線 60MA乖離+下影線 (M3)', pf: 2.968, mdd: 11.63, win_rate: 66.67, trades: 9 },
        { name: 'VIX≥30+年線負乖離-10%', pf: 2.13, mdd: 35.2, win_rate: 66.7, trades: 18 },
      ],
    },
    bottom_model: {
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
        { label: '跨市場美股 VIX 恐慌共振 (近10日最高 ≥ 28)', current: `最高 ${vixPeak10} (現 ${macro.vix.value})`, passed: vixPanicOk },
        { label: '散戶認賠籌碼洗淨 (小台散戶多空比 ≤ 0%)', current: `${futures_chips.mtx_retail_ratio >= 0 ? '+' : ''}${futures_chips.mtx_retail_ratio}%`, passed: retailOk },
        { label: '槓桿斷頭或深跌年線 (維持率 ≤ 145% 或年線乖離 ≤ -10%)', current: `維持率 ${marginPct}% ｜ 乖離 ${curBias200Tmp}%`, passed: leverageWashOk },
      ],
    },
    institutional_summary,
    institutional_daily, // preserve full 2004-present history
    futures_chips,
    futures_history,
    foreign_tx_daily,
    macro,
    macro_history,
    rates,
    news,
    crypto_news,
    home_markets: finalHomeMarkets,
    vip_feed,
    fear_greed,
    crypto,
    us_chips,
    tw_breadth,
  };

  fs.mkdirSync(path.dirname(DATA_PATH), { recursive: true });
  fs.writeFileSync(DATA_PATH, JSON.stringify(payload), 'utf8');
  console.log(`[DONE] Saved ${DATA_PATH} (${institutional_daily.length} daily rows, latest: ${payload.data_date})`);
}

main().catch((err) => {
  console.error('[FATAL]', err);
  process.exit(1);
});
