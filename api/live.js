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
const FED_DOT_PLOT_2027_MEDIAN = 4.6;

const FOMC_2027_MEETINGS = [
  { date: '2027-01-27', label: '2027/01 (1/27)', mode: 'clean', sym: 'ZQG27.CBT', fallbackRate: 4.350 },
  { date: '2027-03-17', label: '2027/03 (3/17)', mode: 'split', sym: 'ZQH27.CBT', prevSym: 'ZQG27.CBT', daysInMonth: 31, meetingDay: 17, fallbackRate: 4.549 },
  { date: '2027-04-28', label: '2027/04 (4/28)', mode: 'clean', sym: 'ZQK27.CBT', fallbackRate: 4.625 },
  { date: '2027-06-09', label: '2027/06 (6/9)',  mode: 'split', sym: 'ZQM27.CBT', prevSym: 'ZQK27.CBT', daysInMonth: 30, meetingDay: 9,  fallbackRate: 4.725 },
  { date: '2027-07-28', label: '2027/07 (7/28)', mode: 'clean', sym: 'ZQQ27.CBT', fallbackRate: 4.755 },
  { date: '2027-09-15', label: '2027/09 (9/15)', mode: 'clean', sym: 'ZQV27.CBT', fallbackRate: 4.755 },
  { date: '2027-11-17', label: '2027/11 (11/17)', mode: 'clean', sym: 'ZQZ27.CBT', fallbackRate: 4.705 },
];
const ZQ_SYMBOLS = ['ZQG27.CBT', 'ZQH27.CBT', 'ZQK27.CBT', 'ZQM27.CBT', 'ZQQ27.CBT', 'ZQV27.CBT', 'ZQZ27.CBT'];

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
  let liveCount = 0;

  const rawMeetings = FOMC_2027_MEETINGS.map((m) => {
    const liveRate = calcMeetingImpliedFromZq(m, zqMap, 0);
    if (liveRate !== null) liveCount++;
    const implied = liveRate !== null ? liveRate : m.fallbackRate;
    const rate1d = calcMeetingImpliedFromZq(m, zqMap, 1);
    const rate1w = calcMeetingImpliedFromZq(m, zqMap, 5);
    return {
      date: m.date,
      label: m.label,
      implied_rate: round(implied, 3),
      change_1d: liveRate !== null && rate1d !== null ? round((liveRate - rate1d) * 100, 1) : 0,
      change_1w: liveRate !== null && rate1w !== null ? round((liveRate - rate1w) * 100, 1) : 0,
    };
  });

  let dist = new Map([[0, 1.0]]);
  let prevRate = FED_DEFAULT_EFFR;
  const allSteps = new Set([0, 1, 2, 3, 4]);

  const meetingDists = rawMeetings.map((m) => {
    const steps = (m.implied_rate - prevRate) / 0.25;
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
    prevRate = m.implied_rate;
    for (const [k, p] of dist.entries()) {
      if (p >= 0.001) allSteps.add(k);
    }
    return new Map(dist);
  });

  const sortedSteps = Array.from(allSteps).sort((a, b) => a - b);
  const buckets = sortedSteps.map((k) => `${baseLow + k * 25}-${baseLow + (k + 1) * 25}`);

  const meetings = rawMeetings.map((m, idx) => {
    const d = meetingDists[idx];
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
    return { ...m, probs };
  });

  return {
    fed: {
      current_range_bps: FED_CURRENT_RANGE_BPS,
      current_range_label: FED_CURRENT_RANGE_LABEL,
      effr: FED_DEFAULT_EFFR,
      next_meeting_date: FOMC_2027_MEETINGS[0].date,
      dot_plot_2027_median: FED_DOT_PLOT_2027_MEDIAN,
      buckets,
      meetings,
      source: liveCount === FOMC_2027_MEETINGS.length ? 'yahoo_zq_futures_live' : 'yahoo_zq_futures_partial',
    },
  };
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
  const zqPromises = ZQ_SYMBOLS.map((sym) => fetchYahooSeries(sym, '10d', '1d'));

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
  });
}
