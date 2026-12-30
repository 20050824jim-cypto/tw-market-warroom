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
    ...bfiResults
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
  ]);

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

  // 5. Headers & JSON response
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
  });
}
