import { extractJsonVar, extractStringVar, formatShanghaiDate } from './_lib/eastmoneyScript.js';
import { getAshareExchangePrefix } from './_lib/quoteSources.js';

// Daily price history for portfolio backtesting.
// GET /api/history?items=CN:600519,Fund:110011,Index:000300&start=2018-01-01
//   CN    -> A-share daily close, back-adjusted (后复权, dividends reinvested); Tencent first,
//            Eastmoney as fallback
//   Fund  -> total-return index chained from Eastmoney daily growth (equityReturn)
//   Index -> allowlisted index daily close (price index, not adjusted); Sina first,
//            Eastmoney as fallback
// Eastmoney push2his answers Cloudflare egress with HTTP 520, so it is only a fallback for
// CN and Index. Items whose upstream calls would exceed SUBREQUEST_BUDGET come back in
// `deferredItems` for the client to request again.

const MAX_ITEMS = 25;
const DEFAULT_YEARS = 10;
const FETCH_TIMEOUT_MS = 10000;
const KLINE_UT = 'fa5fd1943c7b386f172d6893dbfba10b';
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36';

// Eastmoney secid prefix: 1 = Shanghai (Sina "sh"), 0 = Shenzhen (Sina "sz").
export const INDEX_SECIDS = {
  '000300': '1.000300',
  '000905': '1.000905',
  '000852': '1.000852',
  '000001': '1.000001',
  '399006': '0.399006',
  '000016': '1.000016'
};

const INDEX_NAMES = {
  '000300': '沪深300',
  '000905': '中证500',
  '000852': '中证1000',
  '000001': '上证指数',
  '399006': '创业板指',
  '000016': '上证50'
};

// Sina returns the latest `datalen` daily bars; it serves a full history (6000+ bars) in one call.
const SINA_MAX_BARS = 10000;

// Tencent caps a kline response at 640 bars, so CN history is fetched in date windows.
// 900 calendar days hold at most ~610 trading days.
const TENCENT_WINDOW_DAYS = 900;
// Cloudflare's free plan allows 50 subrequests per invocation; keep a margin.
const SUBREQUEST_BUDGET = 45;
// No A-share traded before the Shanghai exchange opened, so earlier windows are skipped.
const ASHARE_FIRST_DATE = '1990-12-01';
// Tencent answers bursts of parallel kline requests with HTTP 501, so cap them per invocation.
const TENCENT_CONCURRENCY = 4;

const SUPPORTED_MARKETS = ['CN', 'Fund', 'Index'];

export async function onRequest(context) {
  const url = new URL(context.request.url);
  const parsed = parseItems(url.searchParams.get('items'));

  if (parsed.invalid.length > 0) {
    return jsonResponse({ error: `Invalid items: ${parsed.invalid.join(',')}` }, 400);
  }
  if (parsed.items.length === 0) {
    return jsonResponse({ error: 'Missing items' }, 400);
  }
  if (parsed.items.length > MAX_ITEMS) {
    return jsonResponse({ error: `History supports up to ${MAX_ITEMS} items` }, 400);
  }

  const startParam = url.searchParams.get('start');
  if (startParam && !isValidDateKey(startParam)) {
    return jsonResponse({ error: 'Invalid start date, expected YYYY-MM-DD' }, 400);
  }
  const start = startParam || defaultStartDate();

  const { batch, deferred } = planBatch(parsed.items, start);
  const tencentLimit = createLimiter(TENCENT_CONCURRENCY);
  const results = await Promise.allSettled(batch.map(item => fetchSeries(item, start, tencentLimit)));
  const series = [];
  const failedItems = [];
  const deferredItems = deferred.map(item => ({ market: item.market, symbol: item.symbol }));

  results.forEach((result, index) => {
    const item = batch[index];
    if (result.status === 'fulfilled' && result.value && result.value.points.length > 0) {
      series.push(result.value);
    } else {
      failedItems.push({
        market: item.market,
        symbol: item.symbol,
        error: result.status === 'rejected' ? String(result.reason?.message || result.reason) : 'No data'
      });
    }
  });

  return jsonResponse({
    source: 'mixed',
    start,
    updatedAt: new Date().toISOString(),
    series,
    failedItems,
    deferredItems
  }, series.length > 0 || deferredItems.length > 0 ? 200 : 502, {
    'Cache-Control': series.length > 0 && failedItems.length === 0 && deferredItems.length === 0
      ? 'public, max-age=3600'
      : 'no-store, max-age=0'
  });
}

function parseItems(param) {
  const items = [];
  const invalid = [];
  const seen = new Set();

  String(param || '')
    .split(',')
    .map(raw => raw.trim())
    .filter(Boolean)
    .forEach(raw => {
      const [market, symbol] = raw.split(':').map(part => (part || '').trim());
      const valid = SUPPORTED_MARKETS.includes(market)
        && /^\d{6}$/.test(symbol)
        && (market !== 'Index' || Object.prototype.hasOwnProperty.call(INDEX_SECIDS, symbol));
      if (!valid) {
        invalid.push(raw);
        return;
      }
      const key = `${market}:${symbol}`;
      if (seen.has(key)) return;
      seen.add(key);
      items.push({ market, symbol });
    });

  return { items, invalid };
}

// Worst-case upstream requests per item, primary source plus fallback.
function subrequestCost(item, start) {
  if (item.market === 'Fund') return 1;
  if (item.market === 'Index') return 2;
  return (getTencentSymbol(item.symbol) ? tencentWindows(start).length : 0) + 1;
}

// Takes items in order while they fit the budget; always takes the first so every call progresses.
export function planBatch(items, start) {
  const batch = [];
  const deferred = [];
  let used = 0;
  items.forEach(item => {
    const cost = subrequestCost(item, start);
    if (deferred.length === 0 && (batch.length === 0 || used + cost <= SUBREQUEST_BUDGET)) {
      batch.push(item);
      used += cost;
    } else {
      deferred.push(item);
    }
  });
  return { batch, deferred };
}

function fetchSeries(item, start, tencentLimit) {
  if (item.market === 'Fund') return fetchFundSeries(item.symbol, start);
  if (item.market === 'Index') return fetchIndexSeries(item, start);
  return fetchAshareSeries(item, start, tencentLimit);
}

// Runs at most `size` tasks at once; the rest wait in FIFO order.
function createLimiter(size) {
  let active = 0;
  const waiting = [];
  const next = () => {
    if (active >= size || waiting.length === 0) return;
    active += 1;
    const { task, resolve, reject } = waiting.shift();
    task().then(resolve, reject).finally(() => {
      active -= 1;
      next();
    });
  };
  return task => new Promise((resolve, reject) => {
    waiting.push({ task, resolve, reject });
    next();
  });
}

async function fetchAshareSeries(item, start, tencentLimit) {
  const secid = `${getAshareExchangePrefix(item.symbol)}.${item.symbol}`;
  if (!getTencentSymbol(item.symbol)) return fetchKlineSeries(item, secid, start);
  try {
    const series = await fetchTencentAshareSeries(item, start, tencentLimit);
    if (series.points.length > 0) return series;
    throw new Error('No Tencent kline data');
  } catch (tencentError) {
    try {
      return await fetchKlineSeries(item, secid, start);
    } catch (eastmoneyError) {
      throw new Error(`Tencent: ${tencentError.message}; Eastmoney: ${eastmoneyError.message}`);
    }
  }
}

// Tencent has no usable Beijing Stock Exchange history, so those codes go straight to Eastmoney.
function getTencentSymbol(symbol) {
  if (/^(4|8|92)/.test(symbol)) return null;
  return `${getAshareExchangePrefix(symbol) === '1' ? 'sh' : 'sz'}${symbol}`;
}

// Non-overlapping [from, to] windows from `start` through tomorrow (UTC), oldest first.
export function tencentWindows(start, now = Date.now()) {
  const windows = [];
  const end = now + 86400000;
  let from = Date.parse(`${start > ASHARE_FIRST_DATE ? start : ASHARE_FIRST_DATE}T00:00:00Z`);
  while (from <= end) {
    const to = Math.min(from + (TENCENT_WINDOW_DAYS - 1) * 86400000, end);
    windows.push([toDateKey(from), toDateKey(to)]);
    from = to + 86400000;
  }
  return windows;
}

async function fetchTencentAshareSeries(item, start, tencentLimit) {
  const symbol = getTencentSymbol(item.symbol);
  // A window before listing or during a long suspension is empty, not an error. Any failed
  // window rejects the whole series, because a gap would distort returns.
  const pages = await Promise.all(tencentWindows(start)
    .map(([from, to]) => tencentLimit(() => fetchTencentWindow(symbol, from, to))));

  const byDate = new Map();
  let name = '';
  pages.forEach(page => {
    if (page.name) name = page.name;
    page.bars.forEach(([date, value]) => byDate.set(date, value));
  });
  const points = [...byDate.entries()]
    .filter(([date]) => date >= start)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));

  return { market: 'CN', symbol: item.symbol, name: name || item.symbol, adjust: 'hfq', points };
}

async function fetchTencentWindow(symbol, from, to) {
  const response = await fetchWithTimeout(
    `https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${symbol},day,${from},${to},640,hfq`,
    { headers: { 'Referer': 'https://gu.qq.com/', 'User-Agent': USER_AGENT } }
  );
  if (!response.ok) throw new Error(`Tencent kline request failed: ${response.status}`);

  const payload = await response.json();
  const data = payload?.data?.[symbol];
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error(`Unexpected Tencent kline payload: ${payload?.msg || 'no data'}`);
  }
  // `hfqday` when the stock has adjustment events; plain `day` (already equal) when it has none.
  const rows = Array.isArray(data.hfqday) ? data.hfqday : (Array.isArray(data.day) ? data.day : []);
  if (rows.length >= 640) throw new Error('Tencent kline window truncated');

  const bars = rows
    .map(row => {
      const date = String(row?.[0] || '');
      const value = Number(row?.[2]);
      return isValidDateKey(date) && Number.isFinite(value) && value > 0 ? [date, value] : null;
    })
    .filter(Boolean);
  const quote = data.qt?.[symbol];
  return { name: Array.isArray(quote) ? String(quote[1] || '') : '', bars };
}

async function fetchIndexSeries(item, start) {
  const secid = INDEX_SECIDS[item.symbol];
  try {
    const series = await fetchSinaIndexSeries(item, secid, start);
    if (series.points.length > 0) return series;
    throw new Error('No Sina kline data');
  } catch (sinaError) {
    try {
      const series = await fetchKlineSeries(item, secid, start);
      return { ...series, name: INDEX_NAMES[item.symbol] || series.name };
    } catch (eastmoneyError) {
      throw new Error(`Sina: ${sinaError.message}; Eastmoney: ${eastmoneyError.message}`);
    }
  }
}

async function fetchSinaIndexSeries(item, secid, start) {
  const symbol = `${secid.startsWith('0.') ? 'sz' : 'sh'}${item.symbol}`;
  const params = new URLSearchParams({
    symbol,
    scale: '240',
    ma: 'no',
    datalen: String(sinaBarCount(start))
  });
  const response = await fetchWithTimeout(
    `https://money.finance.sina.com.cn/quotes_service/api/json_v2.php/CN_MarketData.getKLineData?${params}`,
    { headers: { 'Referer': 'https://finance.sina.com.cn/', 'User-Agent': USER_AGENT } }
  );
  if (!response.ok) throw new Error(`Sina kline request failed: ${response.status}`);

  const bars = await response.json();
  if (!Array.isArray(bars)) throw new Error('Unexpected Sina kline payload');

  const points = bars
    .map(bar => {
      const date = String(bar?.day || '').slice(0, 10);
      const value = Number(bar?.close);
      return isValidDateKey(date) && Number.isFinite(value) && value > 0 ? [date, value] : null;
    })
    .filter(Boolean)
    .filter(([date]) => date >= start)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));

  return {
    market: item.market,
    symbol: item.symbol,
    name: INDEX_NAMES[item.symbol] || item.symbol,
    adjust: 'none',
    points
  };
}

// Calendar days since `start` bound the trading days, plus slack; capped for very old starts.
function sinaBarCount(start) {
  const days = Math.ceil((Date.now() - Date.parse(`${start}T00:00:00Z`)) / 86400000);
  return Math.min(SINA_MAX_BARS, Math.max(30, days + 30));
}

async function fetchKlineSeries(item, secid, start) {
  const fqt = item.market === 'CN' ? '2' : '0';
  const params = new URLSearchParams({
    secid,
    ut: KLINE_UT,
    fields1: 'f1,f2,f3',
    fields2: 'f51,f53',
    klt: '101',
    fqt,
    beg: start.replace(/-/g, ''),
    end: '20500101'
  });
  const response = await fetchWithTimeout(`https://push2his.eastmoney.com/api/qt/stock/kline/get?${params}`, {
    headers: { 'Referer': 'https://quote.eastmoney.com/', 'User-Agent': USER_AGENT }
  });
  if (!response.ok) throw new Error(`Eastmoney kline request failed: ${response.status}`);

  const payload = await response.json();
  const data = payload?.data;
  const klines = Array.isArray(data?.klines) ? data.klines : [];
  if (klines.length === 0) throw new Error('No kline data');

  const points = klines
    .map(line => {
      const [date, close] = String(line).split(',');
      const value = Number(close);
      return isValidDateKey(date) && Number.isFinite(value) && value > 0 ? [date, value] : null;
    })
    .filter(Boolean)
    .filter(([date]) => date >= start);

  return {
    market: item.market,
    symbol: item.symbol,
    name: data.name || item.symbol,
    adjust: item.market === 'CN' ? 'hfq' : 'none',
    points
  };
}

async function fetchFundSeries(code, start) {
  const response = await fetchWithTimeout(
    `https://fund.eastmoney.com/pingzhongdata/${encodeURIComponent(code)}.js?v=${Date.now()}`,
    { headers: { 'Referer': 'https://fund.eastmoney.com/', 'User-Agent': USER_AGENT } }
  );
  if (!response.ok) throw new Error(`Eastmoney fund request failed: ${response.status}`);

  const script = await response.text();
  const name = extractStringVar(script, 'fS_name') || code;
  const trend = extractJsonVar(script, 'Data_netWorthTrend');
  if (!Array.isArray(trend) || trend.length === 0) throw new Error('Missing net worth trend');

  const points = chainFundTrend(trend).filter(([date]) => date >= start);
  return { market: 'Fund', symbol: code, name, adjust: 'nav-chained', points };
}

// Builds a dividend-reinvested NAV index: starts at the first unit NAV and compounds
// Eastmoney's daily growth rate (equityReturn, %), which already accounts for
// distributions. Falls back to the unit NAV ratio when the growth rate is missing.
export function chainFundTrend(trend) {
  const rows = trend
    .map(point => {
      const timestamp = Number(point?.x);
      const unitNav = Number(point?.y);
      const date = formatShanghaiDate(timestamp);
      if (!date || !Number.isFinite(unitNav) || unitNav <= 0) return null;
      const growth = point?.equityReturn;
      const dailyReturn = growth === null || growth === undefined || growth === '' ? null : Number(growth);
      return { timestamp, date, unitNav, dailyReturn: Number.isFinite(dailyReturn) ? dailyReturn : null };
    })
    .filter(Boolean)
    .sort((a, b) => a.timestamp - b.timestamp);

  const points = [];
  let value = null;
  let previous = null;

  rows.forEach(row => {
    if (value === null) {
      value = row.unitNav;
    } else if (row.dailyReturn !== null) {
      value *= 1 + row.dailyReturn / 100;
    } else {
      value *= row.unitNav / previous.unitNav;
    }
    previous = row;

    const rounded = Number(value.toFixed(6));
    const last = points[points.length - 1];
    if (last && last[0] === row.date) {
      last[1] = rounded;
    } else {
      points.push([row.date, rounded]);
    }
  });

  return points;
}

async function fetchWithTimeout(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (error) {
    if (error?.name === 'AbortError') throw new Error('Upstream request timed out');
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function isValidDateKey(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ''))) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function toDateKey(timestamp) {
  return new Date(timestamp).toISOString().slice(0, 10);
}

function defaultStartDate() {
  const now = new Date();
  now.setUTCFullYear(now.getUTCFullYear() - DEFAULT_YEARS);
  return now.toISOString().slice(0, 10);
}

function jsonResponse(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json;charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      ...headers
    }
  });
}
