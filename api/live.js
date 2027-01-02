/**
 * Taiwan Market War Room — On-Demand Live Data Serverless Function (Zero Dependencies)
 * Endpoint: GET /api/live (?fresh=1 to bypass CDN cache)
 * Fetches same-day post-market TWSE / TAIFEX / FinMind / Yahoo Finance data in parallel (< 5s).
 */

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const REQ_TIMEOUT_MS = 5000;

async function fetchJSON(url, timeoutMs = REQ_TIMEOUT_MS) {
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

async function fetchText(url, timeoutMs = REQ_TIMEOUT_MS) {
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
    const published_at =
      Number.isFinite(sec) && sec > 0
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
    } catch {
      // ignore fallback error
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
  return deduped.length > 0 ? deduped.slice(0, 22) : null;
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

/** Return YYYY-MM-DD in Asia/Taipei (UTC+8) shifted by offsetDays */
function getTaipeiDateStr(offsetDays = 0) {
  const ms = Date.now() + 8 * 3600 * 1000 + offsetDays * 86400 * 1000;
  const d = new Date(ms);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** Return the most recent N weekdays (Mon-Fri) in Asia/Taipei as YYYY-MM-DD */
function getRecentWeekdays(count = 5) {
  const dates = [];
  for (let offset = 0; dates.length < count && offset < 15; offset--) {
    const ms = Date.now() + 8 * 3600 * 1000 + offset * 86400 * 1000;
    const d = new Date(ms);
    const dow = d.getUTCDay();
    if (dow === 0 || dow === 6) continue;
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, '0');
    const day = String(d.getUTCDate()).padStart(2, '0');
    dates.push(`${y}-${m}-${day}`);
  }
  return dates;
}

async function fetchTwseBfiDay(isoDate) {
  const ymd = isoDate.replace(/-/g, '');
  const j = await fetchJSON(
    `https://www.twse.com.tw/rwd/zh/fund/BFI82U?type=day&dayDate=${ymd}&response=json`,
    REQ_TIMEOUT_MS
  );
  if (j?.stat !== 'OK' || !Array.isArray(j.data)) return null;
  let foreign = 0;
  let trust = 0;
  let dealer_self = 0;
  let dealer_hedge = 0;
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
  return {
    date: isoDate,
    foreign: round(foreign, 2),
    trust: round(trust, 2),
    dealer_self: round(dealer_self, 2),
    dealer_hedge: round(dealer_hedge, 2),
    dealer_total: round(dealer_total, 2),
    total: round(total, 2),
  };
}

async function fetchYahooSeries(symbol, range = '5d', interval = '1d', useTaipeiDate = false) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
    symbol
  )}?range=${range}&interval=${interval}`;
  const j = await fetchJSON(url, REQ_TIMEOUT_MS);
  const r = j?.chart?.result?.[0];
  if (!r) throw new Error(`No Yahoo data for ${symbol}`);
  const ts = r.timestamp || [];
  const closes = r.indicators?.quote?.[0]?.close || [];
  const byDate = new Map();
  for (let i = 0; i < ts.length; i++) {
    const c = closes[i];
    if (c === null || c === undefined || !Number.isFinite(c)) continue;
    const ms = ts[i] * 1000 + (useTaipeiDate ? 8 * 3600 * 1000 : 0);
    const iso = new Date(ms).toISOString().slice(0, 10);
    byDate.set(iso, { date: iso, close: c });
  }
  return Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));
}

async function fetchTaifexPcCsv(startIso, endIso) {
  const startSlash = startIso.replace(/-/g, '/');
  const endSlash = endIso.replace(/-/g, '/');
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), REQ_TIMEOUT_MS);
  try {
    const res = await fetch('https://www.taifex.com.tw/cht/3/pcRatioDown', {
      method: 'POST',
      headers: { 'User-Agent': UA, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `queryStartDate=${startSlash}&queryEndDate=${endSlash}`,
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const txt = await res.text();
    const lines = txt
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => /^\d{4}\/\d{1,2}\/\d{1,2},/.test(l));
    if (lines.length === 0) return null;
    const cols = lines[0].split(',');
    const parts = cols[0].split('/');
    const isoDate =
      parts.length === 3
        ? `${parts[0]}-${parts[1].padStart(2, '0')}-${parts[2].padStart(2, '0')}`
        : null;
    return {
      date: isoDate,
      put_oi: num(cols[4]),
      call_oi: num(cols[5]),
      pc_ratio: num(cols[6]),
    };
  } finally {
    clearTimeout(t);
  }
}

async function fetchTwseMargin() {
  const j = await fetchJSON(
    'https://www.twse.com.tw/rwd/zh/marginTrading/MI_MARGN?response=json',
    REQ_TIMEOUT_MS
  );
  const tables = j?.tables || [];
  for (const t of tables) {
    for (const row of t.data || []) {
      if (String(row[0] || '').includes('融資金額')) {
        const balK = num(row[5]); // 千元
        if (balK !== null) {
          return round(balK / 1e5, 2); // 千元 -> 億元
        }
      }
    }
  }
  return null;
}

function buildMacroPoint(res) {
  if (res.status !== 'fulfilled' || !Array.isArray(res.value) || res.value.length === 0) {
    return null;
  }
  const rows = res.value;
  const last = rows[rows.length - 1];
  const prev = rows.length >= 2 ? rows[rows.length - 2] : null;
  return {
    value: round(last.close, 2),
    change_pct:
      prev && prev.close > 0 ? round(((last.close - prev.close) / prev.close) * 100, 2) : 0,
    date: last.date,
  };
}

// CME FedWatch live ZQ futures configuration (2027 FOMC decision dates)
const FED_CURRENT_RANGE_BPS = [400, 425];
const FED_CURRENT_RANGE_LABEL = '4.00% - 4.25%';
const FED_DEFAULT_EFFR = 4.14;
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

const FOMC_2027_MEETINGS = [
  { date: '2027-01-27', label: '2027/01 (1/27)', mode: 'clean', sym: 'ZQG27.CBT', fallbackRate: 4.350 },
  { date: '2027-03-17', label: '2027/03 (3/17)', mode: 'split', sym: 'ZQH27.CBT', prevSym: 'ZQG27.CBT', daysInMonth: 31, meetingDay: 17, fallbackRate: 4.549 },
  { date: '2027-04-28', label: '2027/04 (4/28)', mode: 'clean', sym: 'ZQK27.CBT', fallbackRate: 4.625 },
  { date: '2027-06-09', label: '2027/06 (6/9)',  mode: 'split', sym: 'ZQM27.CBT', prevSym: 'ZQK27.CBT', daysInMonth: 30, meetingDay: 9,  fallbackRate: 4.725 },
  { date: '2027-07-28', label: '2027/07 (7/28)', mode: 'clean', sym: 'ZQQ27.CBT', fallbackRate: 4.755 },
  { date: '2027-09-15', label: '2027/09 (9/15)', mode: 'clean', sym: 'ZQV27.CBT', fallbackRate: 4.755 },
  { date: '2027-11-17', label: '2027/11 (11/17)', mode: 'clean', sym: 'ZQZ27.CBT', fallbackRate: 4.705 },
];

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
  return (rCurr * m.daysInMonth - rPrev * m.meetingDay) / (m.daysInMonth - m.meetingDay);
}

function convolveMeetingDists(ratesArr, baseEffr) {
  let dist = new Map([[0, 1.0]]);
  let prevRate = baseEffr;
  return ratesArr.map((rate) => {
    const steps = (rate - prevRate) / 0.25;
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

function buildRatesPatch(zqResults) {
  const zqMap = new Map();
  ZQ_SYMBOLS.forEach((sym, i) => {
    const r = zqResults[i];
    if (r?.status === 'fulfilled' && Array.isArray(r.value) && r.value.length > 0) {
      zqMap.set(sym, r.value);
    }
  });
  if (zqMap.size === 0) return null;

  const baseLow = FED_CURRENT_RANGE_BPS[0];
  const baseEffr = FED_DEFAULT_EFFR;
  let liveCount = 0;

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

  const condNow = convolveMeetingDists(ratesNow, baseEffr);
  const cond1d = convolveMeetingDists(rates1d, baseEffr);
  const cond1w = convolveMeetingDists(rates1w, baseEffr);

  const aggNow = directAggregatedDists(ratesNow, baseEffr);
  const agg1d = directAggregatedDists(rates1d, baseEffr);
  const agg1w = directAggregatedDists(rates1w, baseEffr);

  const allSteps = new Set([0, 1, 2, 3, 4]);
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
    fed: {
      current_range_bps: FED_CURRENT_RANGE_BPS,
      current_range_label: FED_CURRENT_RANGE_LABEL,
      effr: baseEffr,
      next_meeting_date: FOMC_2027_MEETINGS[0].date,
      dot_plot_2027_median: FED_DOT_PLOT_2027_MEDIAN,
      buckets,
      zq_quotes,
      meetings,
      aggregated_meetings,
      historical_implied,
      source: liveCount === FOMC_2027_MEETINGS.length ? 'yahoo_zq_futures_live' : 'yahoo_zq_futures_partial',
    },
  };
}

// ===== Fear & Crypto patch (compact, <6s budget) =====
async function yahooQuoteCompact(symbol, range = '1mo') {
  const j = await fetchJSON(
    `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=${range}&interval=1d`,
    4000
  );
  const r = j?.chart?.result?.[0];
  const closes = r?.indicators?.quote?.[0]?.close || [];
  const vols = r?.indicators?.quote?.[0]?.volume || [];
  const rows = [];
  (r?.timestamp || []).forEach((t, i) => {
    if (Number.isFinite(closes[i])) rows.push({ date: new Date(t * 1000).toISOString().slice(0, 10), close: closes[i], volume: vols[i] ?? null });
  });
  if (rows.length < 2) throw new Error('no data ' + symbol);
  return rows;
}

async function buildFearCryptoPatch() {
  const majors = [['BTC', 'BTC-USD'], ['ETH', 'ETH-USD'], ['SOL', 'SOL-USD']];
  const etfs = [['IBIT', 'BTC'], ['FBTC', 'BTC'], ['ARKB', 'BTC'], ['GBTC', 'BTC'], ['ETHA', 'ETH'], ['FETH', 'ETH']];
  const [fngRes, ...rest] = await Promise.allSettled([
    fetchJSON('https://api.alternative.me/fng/?limit=2', 4000),
    ...majors.map(([, y]) => yahooQuoteCompact(y)),
    ...etfs.map(([t]) => yahooQuoteCompact(t)),
  ]);
  const label = (s) => (s < 20 ? '極度恐慌' : s < 40 ? '恐慌' : s < 60 ? '中立' : s < 80 ? '貪婪' : '極度貪婪');
  let crypto_fng = null;
  const d0 = fngRes.status === 'fulfilled' ? fngRes.value?.data?.[0] : null;
  if (d0 && Number.isFinite(Number(d0.value))) {
    const s = Number(d0.value);
    crypto_fng = {
      score: s,
      label: label(s),
      label_en: d0.value_classification,
      updated: new Date(Number(d0.timestamp) * 1000).toISOString().slice(0, 10),
      prev_score: fngRes.value.data[1] ? Number(fngRes.value.data[1].value) : null,
    };
  }
  const prices = {};
  majors.forEach(([sym], i) => {
    const r = rest[i];
    if (r.status !== 'fulfilled') return;
    const rows = r.value;
    const p = rows[rows.length - 1].close;
    const pv = rows[rows.length - 2].close;
    prices[sym] = { price: round(p, p < 10 ? 3 : 2), change_24h_pct: round(((p - pv) / pv) * 100, 2), date: rows[rows.length - 1].date };
  });
  const etf_quotes = [];
  etfs.forEach(([ticker, asset], i) => {
    const r = rest[majors.length + i];
    if (r.status !== 'fulfilled') return;
    const rows = r.value;
    const n = rows.length;
    const p = rows[n - 1].close;
    const chg = (k) => { const b = rows[Math.max(0, n - 1 - k)].close; return round(((p - b) / b) * 100, 2); };
    const v = rows[n - 1].volume;
    etf_quotes.push({ ticker, asset, price: round(p, 2), change_1d_pct: chg(1), change_5d_pct: chg(5), change_20d_pct: chg(20), volume: v, dollar_vol_m: v ? round((v * p) / 1e6, 1) : null, date: rows[n - 1].date });
  });
  if (!crypto_fng && !Object.keys(prices).length && !etf_quotes.length) return null;
  const eb = prices.BTC && prices.ETH ? round(prices.ETH.price / prices.BTC.price, 5) : null;
  return { crypto_fng, prices, eth_btc_ratio: eb, etf_quotes };
}

function withTimeout(promise, ms) {
  return Promise.race([promise, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);
}

// ===== Home 4-Market Sparklines + VIP / Trump Truth Patch =====
const TRUMP_MACRO_RE = /tariff|trade|china|iran|russia|ukraine|israel|taiwan|fed|federal reserve|powell|interest rate|inflation|economy|oil|energy|dollar|treasury|debt|tax|sanction|ceasefire|nuclear|semiconductor|chip|export control|jobs|gdp|opec|market|stock|crypto|bitcoin/i;
const TRUMP_NOISE_RE = /\bgolf\b|\bbirthday\b|\bendorsement\b|foxnews|happy birthday|merry christmas|happy easter/i;

function stripHtmlLive(s) {
  return decodeHtmlEntities(String(s || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
}

async function translateToZhTwLive(text) {
  const q = String(text || '').trim().slice(0, 200);
  if (!q) return '';
  try {
    const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=zh-TW&dt=t&q=${encodeURIComponent(q)}`;
    const j = await fetchJSON(url, 2500);
    if (Array.isArray(j?.[0])) {
      const translated = j[0].map((seg) => (Array.isArray(seg) ? seg[0] : '')).join('').trim();
      if (translated) return translated;
    }
  } catch {}
  return q;
}

async function buildHomeMarketsPatch() {
  const specs = [
    { key: 'twii', name: '加權指數', sub: 'TAIEX', symbol: '^TWII', jump: 'institutional' },
    { key: 'spx', name: '標普 500', sub: 'S&P 500', symbol: '^GSPC', jump: 'macro' },
    { key: 'ixic', name: '那斯達克', sub: 'NASDAQ', symbol: '^IXIC', jump: 'macro' },
    { key: 'btc', name: '比特幣', sub: 'BTC / USD', symbol: 'BTC-USD', jump: 'crypto-etf' },
  ];
  const res = await Promise.allSettled(specs.map((s) => yahooQuoteCompact(s.symbol, '3mo')));
  const out = [];
  specs.forEach((meta, i) => {
    const r = res[i];
    if (r.status !== 'fulfilled' || !Array.isArray(r.value) || r.value.length < 2) return;
    const rows = r.value;
    const last = rows[rows.length - 1];
    const prev = rows[rows.length - 2];
    out.push({
      key: meta.key,
      name: meta.name,
      sub: meta.sub,
      symbol: meta.symbol,
      jump: meta.jump,
      price: round(last.close, 2),
      change: round(last.close - prev.close, 2),
      change_pct: prev.close > 0 ? round(((last.close - prev.close) / prev.close) * 100, 2) : 0,
      date: last.date,
      spark: rows.slice(-45).map((x) => ({ date: x.date, value: round(x.close, 2) })),
    });
  });
  return out.length > 0 ? out : null;
}

async function fetchVipLive() {
  const fetchTruth = async () => {
    const xml = await fetchText('https://trumpstruth.org/feed', 3500);
    const raw = [];
    for (const m of String(xml || '').matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)) {
      const b = m[1];
      const titleRaw = stripHtmlLive(b.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1]);
      const descRaw = stripHtmlLive(b.match(/<description\b[^>]*>([\s\S]*?)<\/description>/i)?.[1]);
      const link = decodeHtmlEntities(b.match(/<link\b[^>]*>([\s\S]*?)<\/link>/i)?.[1] || '').trim();
      const pubRaw = decodeHtmlEntities(b.match(/<pubDate\b[^>]*>([\s\S]*?)<\/pubDate>/i)?.[1] || '').trim();
      const body = (descRaw.length > titleRaw.length ? descRaw : titleRaw).replace(/https?:\/\/\S+/g, '').trim();
      if (!body || body.length < 18 || TRUMP_NOISE_RE.test(body)) continue;
      const d = pubRaw ? new Date(pubRaw) : new Date();
      raw.push({ body, isMacro: TRUMP_MACRO_RE.test(body), url: link || 'https://trumpstruth.org/', published_at: Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString() });
      if (raw.length >= 20) break;
    }
    const macro = raw.filter((x) => x.isMacro).slice(0, 3);
    const picked = macro.length >= 2 ? macro : [...macro, ...raw.filter((x) => !x.isMacro)].slice(0, 3);
    return Promise.all(picked.map(async (it) => {
      const zh = await translateToZhTwLive(it.body.slice(0, 170));
      return {
        tag: '川普 Truth',
        cat: 'trump',
        color: '#ef4444',
        title: zh.length > 110 ? zh.slice(0, 108) + '…' : zh,
        source: 'Truth Social',
        url: it.url,
        published_at: it.published_at,
      };
    }));
  };
  const fetchGn = async (q, tag, cat, color) => {
    const xml = await fetchText(`https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=zh-TW&gl=TW&ceid=TW:zh-Hant`, 3500);
    const items = [];
    for (const m of String(xml || '').matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)) {
      const b = m[1];
      const fullTitle = stripHtmlLive(b.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1]);
      const link = decodeHtmlEntities(b.match(/<link\b[^>]*>([\s\S]*?)<\/link>/i)?.[1] || '').trim();
      const pubRaw = decodeHtmlEntities(b.match(/<pubDate\b[^>]*>([\s\S]*?)<\/pubDate>/i)?.[1] || '').trim();
      if (!fullTitle || !link) continue;
      const parts = fullTitle.split(' - ');
      const source = parts.length > 1 ? parts.pop().trim() : 'Google News';
      const title = parts.join(' - ').trim() || fullTitle;
      const d = pubRaw ? new Date(pubRaw) : new Date();
      items.push({ tag, cat, color, title, source, url: link, published_at: Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString() });
      if (items.length >= 3) break;
    }
    return items;
  };
  const results = await Promise.allSettled([
    fetchTruth(),
    fetchGn('(馬斯克 OR "Elon Musk") (發文 OR 貼文 OR X平台 OR 推特 OR 警告 OR 星鏈 OR AI OR 美國 OR 政府) when:4d', '馬斯克・X', 'musk', '#38bdf8'),
    fetchGn('(川普 OR 貝森特 OR 白宮) (關稅 OR 聯準會 OR 伊朗 OR 俄烏 OR 美債 OR 美元 OR 貿易) when:3d', '川普/白宮', 'trump', '#ef4444'),
    fetchGn('(鮑爾 OR 華勒 OR 達里歐 OR 巴菲特 OR 戴蒙 OR 阿克曼 OR 橋水 OR 貝森特) (降息 OR 升息 OR 通膨 OR 美債 OR 美元 OR 經濟 OR 警告) when:4d', 'Fed/華爾街', 'fed', '#f5c451'),
    fetchGn('(黃仁勳 OR 奧特曼 OR OpenAI OR 蘇姿丰) (晶片 OR AI OR 出口管制 OR 國會 OR 談話 OR 發文) when:3d', '科技巨頭', 'tech', '#a78bfa'),
  ]);
  const combined = results.flatMap((r) => (r.status === 'fulfilled' && Array.isArray(r.value) ? r.value : []));
  const seen = new Set();
  const deduped = [];
  for (const it of combined) {
    const k = it.title.slice(0, 26);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    deduped.push(it);
  }
  deduped.sort((a, b) => b.published_at.localeCompare(a.published_at));
  return deduped.length > 0 ? deduped.slice(0, 14) : null;
}

function isFreshRequest(req) {
  if (req?.query?.fresh === '1') return true;
  if (typeof req?.url === 'string' && req.url.includes('?')) {
    try {
      const u = new URL(req.url, 'http://localhost');
      return u.searchParams.get('fresh') === '1';
    } catch {
      return false;
    }
  }
  return false;
}

export default async function handler(req, res) {
  const weekdays = getRecentWeekdays(5);
  const startIso = getTaipeiDateStr(-7);
  const endIso = getTaipeiDateStr(0);

  const bfiPromises = weekdays.map((d) => fetchTwseBfiDay(d));
  const zqPromises = ZQ_SYMBOLS.map((sym) => fetchYahooSeries(sym, '2mo', '1d'));

  const [
    twiiRes,
    txInstRes,
    mtxInstRes,
    tmfInstRes,
    mtxDailyRes,
    tmfDailyRes,
    pcCsvRes,
    marginRes,
    vixRes,
    tnxRes,
    dxyRes,
    twdRes,
    soxRes,
    tsmRes,
    goldRes,
    newsRes,
    fearCryptoRes,
    homeMarketsRes,
    vipRes,
    ...restResults
  ] = await Promise.allSettled([
    fetchYahooSeries('^TWII', '1mo', '1d', true),
    fetchJSON(
      `https://api.finmindtrade.com/api/v4/data?dataset=TaiwanFuturesInstitutionalInvestors&data_id=TX&start_date=${startIso}&end_date=${endIso}`,
      REQ_TIMEOUT_MS
    ),
    fetchJSON(
      `https://api.finmindtrade.com/api/v4/data?dataset=TaiwanFuturesInstitutionalInvestors&data_id=MTX&start_date=${startIso}&end_date=${endIso}`,
      REQ_TIMEOUT_MS
    ),
    fetchJSON(
      `https://api.finmindtrade.com/api/v4/data?dataset=TaiwanFuturesInstitutionalInvestors&data_id=TMF&start_date=${startIso}&end_date=${endIso}`,
      REQ_TIMEOUT_MS
    ),
    fetchJSON(
      `https://api.finmindtrade.com/api/v4/data?dataset=TaiwanFuturesDaily&data_id=MTX&start_date=${startIso}&end_date=${endIso}`,
      REQ_TIMEOUT_MS
    ),
    fetchJSON(
      `https://api.finmindtrade.com/api/v4/data?dataset=TaiwanFuturesDaily&data_id=TMF&start_date=${startIso}&end_date=${endIso}`,
      REQ_TIMEOUT_MS
    ),
    fetchTaifexPcCsv(startIso, endIso),
    fetchTwseMargin(),
    fetchYahooSeries('^VIX', '5d', '1d'),
    fetchYahooSeries('^TNX', '5d', '1d'),
    fetchYahooSeries('DX-Y.NYB', '5d', '1d'),
    fetchYahooSeries('TWD=X', '5d', '1d'),
    fetchYahooSeries('^SOX', '5d', '1d'),
    fetchYahooSeries('TSM', '5d', '1d'),
    fetchYahooSeries('GC=F', '5d', '1d'),
    fetchFinancialNews(),
    withTimeout(buildFearCryptoPatch(), 5500),
    withTimeout(buildHomeMarketsPatch(), 4500),
    withTimeout(fetchVipLive(), 5000),
    ...bfiPromises,
    ...zqPromises,
  ]);

  const bfiResults = restResults.slice(0, bfiPromises.length);
  const zqResults = restResults.slice(bfiPromises.length);

  // 1. Build TAIEX price map & technicals_patch
  const taiexMap = new Map();
  let technicals_patch = null;
  if (twiiRes.status === 'fulfilled' && twiiRes.value.length > 0) {
    const rows = twiiRes.value;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const prev = i > 0 ? rows[i - 1].close : r.close;
      taiexMap.set(r.date, {
        close: round(r.close, 2),
        change: round(r.close - prev, 2),
      });
    }
    const latest = rows[rows.length - 1];
    technicals_patch = {
      close: round(latest.close, 2),
      taiex_date: latest.date,
    };
  }

  // 2. Build recent_institutional (ascending by date) with taiex & taiex_change attached
  const recent_institutional = bfiResults
    .filter((r) => r.status === 'fulfilled' && r.value !== null)
    .map((r) => {
      const row = r.value;
      const px = taiexMap.get(row.date);
      return {
        ...row,
        taiex: px ? px.close : null,
        taiex_change: px ? px.change : null,
      };
    })
    .sort((a, b) => a.date.localeCompare(b.date));

  // 3. Build futures_chips
  const futures_chips = {
    date: null,
    tx_foreign_long: null,
    tx_foreign_short: null,
    tx_foreign_net: null,
    mtx_retail_ratio: null,
    tmf_retail_ratio: null,
    pc_ratio: null,
    put_oi: null,
    call_oi: null,
    margin_balance_yi: null,
  };

  const txRows =
    txInstRes.status === 'fulfilled' && Array.isArray(txInstRes.value?.data)
      ? txInstRes.value.data
      : [];
  if (txRows.length > 0) {
    const latestDate = txRows.reduce((m, r) => (r.date > m ? r.date : m), '');
    futures_chips.date = latestDate;
    const foreignTx = txRows.find(
      (r) => r.date === latestDate && String(r.institutional_investors || '').includes('外資')
    );
    if (foreignTx) {
      const l = num(foreignTx.long_open_interest_balance_volume) || 0;
      const s = num(foreignTx.short_open_interest_balance_volume) || 0;
      futures_chips.tx_foreign_long = l;
      futures_chips.tx_foreign_short = s;
      futures_chips.tx_foreign_net = l - s;
    }

    const mtxInstRows =
      mtxInstRes.status === 'fulfilled' && Array.isArray(mtxInstRes.value?.data)
        ? mtxInstRes.value.data
        : [];
    const mtxDailyRows =
      mtxDailyRes.status === 'fulfilled' && Array.isArray(mtxDailyRes.value?.data)
        ? mtxDailyRes.value.data
        : [];
    const mtxInstDay = mtxInstRows.filter((r) => r.date === latestDate);
    const mtxDailyDay = mtxDailyRows.filter(
      (r) =>
        r.date === latestDate &&
        r.trading_session === 'position' &&
        !String(r.contract_date || '').includes('/')
    );
    if (mtxInstDay.length > 0 && mtxDailyDay.length > 0) {
      const mtxInstNet = mtxInstDay.reduce(
        (acc, r) =>
          acc +
          ((num(r.long_open_interest_balance_volume) || 0) -
            (num(r.short_open_interest_balance_volume) || 0)),
        0
      );
      const mtxTotalOi = mtxDailyDay.reduce((acc, r) => acc + (num(r.open_interest) || 0), 0);
      if (mtxTotalOi > 0) {
        futures_chips.mtx_retail_ratio = round((-mtxInstNet / mtxTotalOi) * 100, 2);
      }
    }

    const tmfInstRows =
      tmfInstRes.status === 'fulfilled' && Array.isArray(tmfInstRes.value?.data)
        ? tmfInstRes.value.data
        : [];
    const tmfDailyRows =
      tmfDailyRes.status === 'fulfilled' && Array.isArray(tmfDailyRes.value?.data)
        ? tmfDailyRes.value.data
        : [];
    const tmfInstDay = tmfInstRows.filter((r) => r.date === latestDate);
    const tmfDailyDay = tmfDailyRows.filter(
      (r) =>
        r.date === latestDate &&
        r.trading_session === 'position' &&
        !String(r.contract_date || '').includes('/')
    );
    if (tmfInstDay.length > 0 && tmfDailyDay.length > 0) {
      const tmfInstNet = tmfInstDay.reduce(
        (acc, r) =>
          acc +
          ((num(r.long_open_interest_balance_volume) || 0) -
            (num(r.short_open_interest_balance_volume) || 0)),
        0
      );
      const tmfTotalOi = tmfDailyDay.reduce((acc, r) => acc + (num(r.open_interest) || 0), 0);
      if (tmfTotalOi > 0) {
        futures_chips.tmf_retail_ratio = round((-tmfInstNet / tmfTotalOi) * 100, 2);
      }
    }
  }

  if (pcCsvRes.status === 'fulfilled' && pcCsvRes.value) {
    futures_chips.pc_ratio = pcCsvRes.value.pc_ratio;
    futures_chips.put_oi = pcCsvRes.value.put_oi;
    futures_chips.call_oi = pcCsvRes.value.call_oi;
    if (!futures_chips.date && pcCsvRes.value.date) {
      futures_chips.date = pcCsvRes.value.date;
    }
  }

  if (marginRes.status === 'fulfilled' && marginRes.value !== null) {
    futures_chips.margin_balance_yi = marginRes.value;
  }

  // 4. Build macro_patch
  const macro_patch = {
    vix: buildMacroPoint(vixRes),
    us10y: buildMacroPoint(tnxRes),
    dxy: buildMacroPoint(dxyRes),
    usdtwd: buildMacroPoint(twdRes),
    sox: buildMacroPoint(soxRes),
    tsm: buildMacroPoint(tsmRes),
    gold: buildMacroPoint(goldRes),
  };

  // 5. Build rates_patch (live CME FedWatch from ZQ futures)
  const rates_patch = buildRatesPatch(zqResults);

  // 5b. Build news_patch
  const news_patch =
    newsRes.status === 'fulfilled' && Array.isArray(newsRes.value) && newsRes.value.length > 0
      ? newsRes.value
      : null;

  const fear_crypto_patch = fearCryptoRes.status === 'fulfilled' ? fearCryptoRes.value : null;
  const home_markets_patch = homeMarketsRes.status === 'fulfilled' ? homeMarketsRes.value : null;
  const vip_patch = vipRes.status === 'fulfilled' ? vipRes.value : null;

  // 6. Headers & JSON response
  const cacheControl = isFreshRequest(req)
    ? 'no-store'
    : 'public, s-maxage=300, stale-while-revalidate=600';
  res.setHeader('Cache-Control', cacheControl);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');

  return res.status(200).json({
    ok: true,
    fetched_at: new Date().toISOString(),
    recent_institutional,
    futures_chips,
    technicals_patch,
    macro_patch,
    rates_patch,
    news_patch,
    fear_crypto_patch,
    home_markets_patch,
    vip_patch,
  });
}
