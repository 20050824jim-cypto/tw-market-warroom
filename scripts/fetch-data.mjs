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

// 6. FRED Public CSV Fetcher
async function fetchFredLatest(seriesId, yoy = false) {
  const csv = await fetchText(`https://fred.stlouisfed.org/graph/fredgraph.csv?id=${seriesId}`, 12000);
  const lines = csv.trim().split('\n').slice(1);
  const pts = [];
  for (const line of lines) {
    const [date, val] = line.split(',');
    const n = num(val);
    if (date && n !== null) pts.push({ date: date.trim(), value: n });
  }
  if (pts.length === 0) return null;
  const last = pts[pts.length - 1];
  if (!yoy) {
    const prev = pts.length >= 2 ? pts[pts.length - 2] : null;
    return {
      date: last.date,
      value: round(last.value, 2),
      change: prev ? round(last.value - prev.value, 2) : null,
    };
  }
  // Monthly YoY (12 observations back)
  if (pts.length >= 13) {
    const yrAgo = pts[pts.length - 13];
    const yoyVal = ((last.value - yrAgo.value) / yrAgo.value) * 100;
    return {
      date: last.date,
      value: round(yoyVal, 2),
      change: null,
    };
  }
  return null;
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
  ] = await Promise.allSettled([
    fetchYahooSeries('^TWII', '2y', '1d'),
    fetchYahooSeries('^TWII', '10y', '1wk'),
    fetchFinMindInstitutional(),
    fetchTwseBfiRecent(12),
    fetchTaifexData(),
    fetchForeignTxHistory(existing.foreign_tx_daily || []),
    fetchTwseMargin(),
    fetchYahooSeries('^VIX', '1mo', '1d'),
    fetchYahooSeries('^TNX', '1mo', '1d'),
    fetchYahooSeries('DX-Y.NYB', '1mo', '1d'),
    fetchYahooSeries('TWD=X', '1mo', '1d'),
    fetchYahooSeries('^SOX', '1mo', '1d'),
    fetchYahooSeries('TSM', '1mo', '1d'),
    fetchYahooSeries('GC=F', '1mo', '1d'),
    fetchFredLatest('PCEPILFE', true),
    fetchFredLatest('DFF', false),
    fetchFredLatest('BAMLH0A0HYM2', false),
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
    core_pce: pceRes.status === 'fulfilled' && pceRes.value ? pceRes.value : (prevMacro.core_pce || { value: 3.4, date: '2026-11-01' }),
    effr: effrRes.status === 'fulfilled' && effrRes.value ? effrRes.value : (prevMacro.effr || { value: 4.14, date: '2026-12-10' }),
    hy_spread: hyRes.status === 'fulfilled' && hyRes.value ? hyRes.value : (prevMacro.hy_spread || { value: 3.76, date: '2026-12-10' }),
  };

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

  // Dynamic Bottom Probability Model (0-100) + 3-Layer SOP Awakening (Zero Phase-Conflict Design)
  // 所有條件皆採「先洗盤（記憶視窗）＋後點火（期現貨／散戶同向共振）」，消除當日超賣與現貨翻買互斥問題
  const rsi14Now = technicals.rsi14 ?? 50;
  const rsi14Min15 = technicals.rsi14_min15 ?? rsi14Now;
  const rsiWashOk = rsi14Min15 <= 35; // 近 15 個交易日內曾出現 RSI(14) <= 35 洗盤超賣

  const retailOk = futures_chips.mtx_retail_ratio <= 0; // 散戶轉空/退場（與起漲同向呼應）
  const retailOverheated = futures_chips.mtx_retail_ratio >= 15;

  // 外資大台相對回補（淘汰隨指數漂移的固定 -7萬口門檻，改用 20 日均線 / 5 日回補）
  const txLen = foreign_tx_daily.length;
  const txNow = txLen > 0 ? foreign_tx_daily[txLen - 1].net_oi : futures_chips.tx_foreign_net;
  const tx5dChange = txLen >= 6 ? txNow - foreign_tx_daily[txLen - 6].net_oi : 0;
  const tx20Slice = foreign_tx_daily.slice(-20);
  const tx20Avg = tx20Slice.length > 0
    ? Math.round(tx20Slice.reduce((a, r) => a + r.net_oi, 0) / tx20Slice.length)
    : txNow;
  const futUnwindOk = tx5dChange >= 3000 || txNow > tx20Avg;

  // 外資現貨點火（真金白銀翻買）
  const spotD5 = institutional_summary.foreign.d5 ?? 0;
  const spotStreak = institutional_summary.foreign.streak || { dir: 'flat', days: 0 };
  const spotBuyOk = spotD5 > 0 && spotStreak.dir === 'buy' && spotStreak.days >= 2;
  const spotPartial = spotD5 > 0 || (spotStreak.dir === 'buy' && spotStreak.days >= 1);

  // 選擇權莊家撐盤（P/C >= 100%）與總經/融資輔助
  const pcOk = futures_chips.pc_ratio >= 100;
  const rateOk = macro.us10y.value <= 4.8;
  const marginOk = futures_chips.margin_maintenance_pct <= 140;

  // 5 大無衝突硬指標（全為同向呼應，不會互相打架）
  const factorsPassed = [rsiWashOk, retailOk, futUnwindOk, spotBuyOk, pcOk].filter(Boolean).length;

  // SOP Layer 1: 位階 + 五大無衝突因子
  const dd30MinVal = technicals.dd30_min_pct ?? technicals.drawdown_pct ?? 0;
  const priceCheap = dd30MinVal <= -20 || (technicals.close ?? 999999) <= (weekly_emas.ema100 ?? 34800) * 1.03;
  const sop1Status = priceCheap && factorsPassed >= 3 ? 'pass' : (priceCheap || factorsPassed >= 2 ? 'partial' : 'fail');

  // SOP Layer 2: 現貨三大法人（外資現貨點火）
  const sop2Status = spotBuyOk ? 'pass' : (spotPartial ? 'partial' : 'fail');

  // SOP Layer 3: 期貨空單相對回補 + 散戶洗盤
  const sop3Status = futUnwindOk && retailOk ? 'pass' : (futUnwindOk || retailOk ? 'partial' : 'fail');

  const sopLayers = [
    {
      step: 1,
      title: '位階 × 五大因子',
      status: sop1Status,
      detail: `近30日回撤 ${dd30MinVal}% ｜ 因子 ${factorsPassed}/5`,
      target_page: 'bottom',
    },
    {
      step: 2,
      title: '現貨外資點火',
      status: sop2Status,
      detail: `連${spotStreak.dir === 'buy' ? '買' : '賣'} ${spotStreak.days} 日 ｜ 5日 ${spotD5 >= 0 ? '+' : ''}${spotD5} 億`,
      target_page: 'institutional',
    },
    {
      step: 3,
      title: '大台回補 × 散戶洗盤',
      status: sop3Status,
      detail: `大台5日 ${tx5dChange >= 0 ? '+' : ''}${tx5dChange.toLocaleString('en-US')} 口 ｜ 小台 ${futures_chips.mtx_retail_ratio >= 0 ? '+' : ''}${futures_chips.mtx_retail_ratio}%`,
      target_page: 'futures',
    },
  ];

  const sopPassedCount = sopLayers.filter((l) => l.status === 'pass').length;
  const sopWeighted = sopLayers.reduce((acc, l) => acc + (l.status === 'pass' ? 1 : l.status === 'partial' ? 0.5 : 0), 0);
  const sopLevel = sopWeighted >= 2.5 ? 'awake' : (sopWeighted >= 1.5 ? 'warming' : 'sleep');
  const sopStatusText = sopLevel === 'awake'
    ? `🔥 底部喚醒（${sopPassedCount}/3 層達標・可分批佈局）`
    : sopLevel === 'warming'
      ? `🟡 喚醒預備（${sopPassedCount}/3 層達標・籌碼轉向觀察中）`
      : `🧊 休眠警戒（${sopPassedCount}/3 層達標・嚴守現金紀律）`;

  const missingHints = [];
  if (!rsiWashOk) missingHints.push(`近15日最低 RSI(14) 為 ${rsi14Min15}（未深洗至 ≤35）`);
  if (!spotBuyOk) missingHints.push('外資現貨尚未連續翻買');
  if (!retailOk) missingHints.push(`小台散戶仍偏多 (${futures_chips.mtx_retail_ratio >= 0 ? '+' : ''}${futures_chips.mtx_retail_ratio}%)`);
  if (!futUnwindOk) missingHints.push('外資大台空單尚未相對回補');
  if (!pcOk) missingHints.push(`選擇權 P/C 偏空 (${futures_chips.pc_ratio}%)`);
  const sopSummaryText = missingHints.length === 0
    ? '超賣洗盤、現貨點火、大台回補、散戶退場與 P/C 撐盤五線共振到位，符合分批進場條件。'
    : `尚缺確認條件：${missingHints.join('、')}。`;

  // 短線波段底機率 (2-4週)：100% 同向無衝突加權 (基準 15% -> 最高 95%)
  let shortBottomProb = 15;
  if (rsiWashOk) shortBottomProb += 15;                        // 前提：近15日曾洗出超賣
  if (spotBuyOk) shortBottomProb += 20;                        // 點火：外資現貨翻買
  else if (spotD5 < 0 && spotStreak.dir === 'sell') shortBottomProb -= 5;
  if (futUnwindOk) shortBottomProb += 15;                      // 避險鬆綁：大台相對回補
  else if (tx5dChange <= -5000 && spotD5 < 0) shortBottomProb -= 10;
  if (retailOk) shortBottomProb += 20;                         // 籌碼乾淨：散戶翻空退場
  else if (retailOverheated) shortBottomProb -= 10;            // 散戶過度摸底扣分
  if (pcOk) shortBottomProb += 15;                             // 莊家撐盤：P/C >= 100%
  shortBottomProb = Math.max(10, Math.min(95, shortBottomProb));

  // 中線趨勢大底機率 (3-6月)：位階深度 + 籌碼共振 + 總經/斷頭 (基準 10% -> 最高 95%)
  let majorBottomProb = 10;
  if (priceCheap) majorBottomProb += 20;                       // 近30日回撤 >=20% 或近週線EMA100
  if ((technicals.close ?? 40000) <= (weekly_emas.ema200 ?? 28606) * 1.05) majorBottomProb += 10;
  if (retailOk) majorBottomProb += 20;                         // 散戶洗淨
  else if (retailOverheated) majorBottomProb -= 5;
  if (spotBuyOk && futUnwindOk) majorBottomProb += 15;         // 期現貨同步轉多共振
  else if (spotBuyOk || futUnwindOk) majorBottomProb += 8;
  else if (tx5dChange <= -5000 && spotD5 < 0) majorBottomProb -= 8;
  if (pcOk) majorBottomProb += 10;                             // P/C 撐盤
  if (rateOk || marginOk) majorBottomProb += 15;               // 美債壓力緩解或融資斷頭潮
  majorBottomProb = Math.max(10, Math.min(95, majorBottomProb));

  // VIX 近 10 日最高值（用於跨市場恐慌大底判定）
  let vixPeak10 = macro.vix.value;
  if (vixRes.status === 'fulfilled' && vixRes.value.rows.length > 0) {
    const recentVix = vixRes.value.rows.slice(-10).map((r) => r.close).filter(Number.isFinite);
    if (recentVix.length) vixPeak10 = round(Math.max(...recentVix), 2);
  }
  technicals.vix_peak10 = vixPeak10;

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
  ];

  function fmtIntStr(v) {
    return v ? Math.round(v).toLocaleString('en-US') : '--';
  }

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
      sop_awakening: {
        level: sopLevel,
        passed_layers: sopPassedCount,
        status_text: sopStatusText,
        summary_text: sopSummaryText,
        layers: sopLayers,
      },
      checklist: [
        { label: '近 15 日曾深洗超賣 (最低 RSI14 ≤ 35)', current: `最低 ${rsi14Min15} (現 ${rsi14Now})`, passed: rsiWashOk },
        { label: '外資現貨翻多連買 (5日>0 且連買≥2日)', current: `連${spotStreak.dir === 'buy' ? '買' : '賣'}${spotStreak.days}日｜${spotD5 >= 0 ? '+' : ''}${spotD5}億`, passed: spotBuyOk },
        { label: '外資大台空單轉回補 (高於20日均或5日補≥3千口)', current: `5日 ${tx5dChange >= 0 ? '+' : ''}${tx5dChange.toLocaleString('en-US')} 口`, passed: futUnwindOk },
        { label: '小台散戶多空比轉負 (籌碼洗淨 ≤ 0%)', current: `${futures_chips.mtx_retail_ratio >= 0 ? '+' : ''}${futures_chips.mtx_retail_ratio}%`, passed: retailOk },
        { label: '選擇權未平倉 P/C Ratio ≥ 100% (莊家撐盤)', current: `${futures_chips.pc_ratio}%`, passed: pcOk },
      ],
    },
    institutional_summary,
    institutional_daily, // preserve full 2004-present history
    futures_chips,
    futures_history,
    foreign_tx_daily,
    macro,
  };

  fs.mkdirSync(path.dirname(DATA_PATH), { recursive: true });
  fs.writeFileSync(DATA_PATH, JSON.stringify(payload), 'utf8');
  console.log(`[DONE] Saved ${DATA_PATH} (${institutional_daily.length} daily rows, latest: ${payload.data_date})`);
}

main().catch((err) => {
  console.error('[FATAL]', err);
  process.exit(1);
});
