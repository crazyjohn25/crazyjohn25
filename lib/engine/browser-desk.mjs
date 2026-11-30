import { closedWeeks, returnOver, splitClosed, toEquity4h } from "./bars.mjs";
import { GUIDE, PROS_CONS } from "./catalog.mjs";
import { compute } from "./indicators.mjs";
import { ADVICE_LENSES, compactHorizonPlan, evaluate, SCORE_LEGEND, synthesizePlans } from "./scoring.mjs";
import { formatMDHM, isoOffset, nySessionBounds, SH, weekdayNY } from "./time.mjs";
import { ASSETS, BY_ID, HORIZONS, HORIZON_ORDER, normalizeHorizon } from "./universe.mjs";

const TV_SCANNER_EQUITY_MAP = {
  "NASDAQ:NVDA": "nvda",
  "NASDAQ:AMD": "amd",
  "NASDAQ:GOOGL": "googl",
  "NASDAQ:SPCX": "spacex",
  "NASDAQ:SOX": "sox",
  "NASDAQ:IXIC": "nasdaq",
};

const TV_SCANNER_CRYPTO_MAP = {
  "BINANCE:BTCUSDT": "btc",
  "BINANCE:HYPEUSDT": "hype",
};

function round(value, digits) {
  const factor = 10 ** digits;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

function num(value) {
  return value == null || !Number.isFinite(Number(value)) ? null : round(Number(value), 6);
}

export function unpackTupleBars(rows) {
  if (!Array.isArray(rows)) return [];
  return rows
    .filter((row) => Array.isArray(row) && row.length >= 5)
    .map((row) => ({
      t: Number(row[0]),
      o: Number(row[1]),
      h: Number(row[2]),
      l: Number(row[3]),
      c: Number(row[4]),
      v: Number(row[5] || 0),
    }));
}

export function mergeBarsByTime(olderBars, newerBars) {
  if (!olderBars?.length) return newerBars || [];
  if (!newerBars?.length) return olderBars;
  const cutoff = newerBars[0].t;
  const prefix = olderBars.filter((bar) => bar.t < cutoff);
  return [...prefix, ...newerBars];
}

export function patchBarsWithLiveQuote(baseBars, horizonKey, assetClass, quote, nowSec) {
  if (!Array.isArray(baseBars) || !baseBars.length || !quote || !Number.isFinite(quote.close) || quote.close <= 0) {
    return baseBars || [];
  }
  const bars = baseBars.map((bar) => ({ ...bar }));
  const last = bars[bars.length - 1];
  const px = Number(quote.close);
  const intervalSec = HORIZONS[horizonKey]?.interval_sec || 86400;

  if (assetClass === "crypto") {
    const bucketT = Math.floor(nowSec / intervalSec) * intervalSec;
    if (last.t < bucketT) {
      bars.push({
        t: bucketT,
        o: last.c,
        h: Math.max(last.c, px),
        l: Math.min(last.c, px),
        c: px,
        v: 0,
      });
    } else {
      last.h = Math.max(last.h, px);
      last.l = Math.min(last.l, px);
      last.c = px;
    }
    return bars;
  }

  const isWeekday = weekdayNY(nowSec) < 5;
  const bounds = nySessionBounds(nowSec);
  const sessionActiveOrClosedToday = isWeekday && nowSec >= bounds.start;

  if (horizonKey === "1d") {
    if (sessionActiveOrClosedToday) {
      const openPx = Number.isFinite(quote.open) && quote.open > 0 ? Number(quote.open) : last.c;
      const highPx = Number.isFinite(quote.high) && quote.high > 0 ? Math.max(Number(quote.high), px, openPx) : Math.max(openPx, px);
      const lowPx = Number.isFinite(quote.low) && quote.low > 0 ? Math.min(Number(quote.low), px, openPx) : Math.min(openPx, px);
      const vol = Number.isFinite(quote.volume) && quote.volume >= 0 ? Number(quote.volume) : 0;

      if (last.t < bounds.start - 12 * 3600) {
        bars.push({
          t: bounds.start,
          o: openPx,
          h: highPx,
          l: lowPx,
          c: px,
          v: vol,
        });
      } else {
        last.h = Math.max(last.h, highPx);
        last.l = Math.min(last.l, lowPx);
        last.c = px;
        if (vol > 0) last.v = Math.max(last.v, vol);
      }
    }
    return bars;
  }

  if (horizonKey === "1w") {
    if (sessionActiveOrClosedToday && nowSec - last.t < 7 * 86400) {
      last.h = Math.max(last.h, px);
      last.l = Math.min(last.l, px);
      last.c = px;
    }
    return bars;
  }

  if (isWeekday && nowSec >= bounds.start && nowSec <= bounds.end) {
    const bucketT = Math.floor(nowSec / intervalSec) * intervalSec;
    if (last.t < bucketT) {
      bars.push({
        t: bucketT,
        o: last.c,
        h: Math.max(last.c, px),
        l: Math.min(last.c, px),
        c: px,
        v: 0,
      });
    } else {
      last.h = Math.max(last.h, px);
      last.l = Math.min(last.l, px);
      last.c = px;
    }
  }
  return bars;
}

async function fetchJsonWithTimeout(url, options = {}, timeoutMs = 4200) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      ...options,
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchBinanceBarsBrowser(symbol, interval, limit = 420) {
  const query = new URLSearchParams({
    symbol,
    interval,
    limit: String(limit),
  });
  const rows = await fetchJsonWithTimeout(
    `https://data-api.binance.vision/api/v3/klines?${query}`,
    { cache: "no-store" },
    4200,
  );
  if (!Array.isArray(rows) || rows.length < 10) throw new Error("Binance K 线不足");
  return rows.map((row) => ({
    t: Math.trunc(Number(row[0]) / 1000),
    o: Number(row[1]),
    h: Number(row[2]),
    l: Number(row[3]),
    c: Number(row[4]),
    v: Number(row[5]),
  }));
}

async function fetchHyperliquidBarsBrowser(coin, interval, lookbackDays = 365) {
  const endMs = Date.now();
  const startMs = endMs - lookbackDays * 86400 * 1000;
  const rows = await fetchJsonWithTimeout(
    "https://api.hyperliquid.xyz/info",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "candleSnapshot",
        req: { coin, interval, startTime: startMs, endTime: endMs },
      }),
    },
    4500,
  );
  if (!Array.isArray(rows) || !rows.length) throw new Error("Hyperliquid K 线为空");
  const bars = rows.map((row) => ({
    t: Math.trunc(Number(row.t) / 1000),
    o: Number(row.o),
    h: Number(row.h),
    l: Number(row.l),
    c: Number(row.c),
    v: Number(row.v || 0),
  }));
  bars.sort((a, b) => a.t - b.t);
  return bars;
}

async function fetchTvScannerBatch(endpoint, tickerMap) {
  const tickers = Object.keys(tickerMap);
  const payload = await fetchJsonWithTimeout(
    endpoint,
    {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=UTF-8" },
      body: JSON.stringify({
        symbols: { tickers, query: { types: [] } },
        columns: [
          "close",
          "change",
          "volume",
          "open",
          "high",
          "low",
          "earnings_release_next_trading_date_fq",
        ],
      }),
    },
    4000,
  );
  const out = {};
  for (const item of payload?.data || []) {
    const assetId = tickerMap[item.s];
    const d = item.d || [];
    if (!assetId || d[0] == null) continue;
    out[assetId] = {
      close: Number(d[0]),
      changePct: d[1] != null ? Number(d[1]) : null,
      volume: d[2] != null ? Number(d[2]) : null,
      open: d[3] != null ? Number(d[3]) : null,
      high: d[4] != null ? Number(d[4]) : null,
      low: d[5] != null ? Number(d[5]) : null,
      nextEarningsTs: d[6] != null ? Number(d[6]) : null,
    };
  }
  return out;
}

async function fetchFundingMapBrowser(fallbackFunding = {}) {
  const result = { ...fallbackFunding };
  try {
    const payload = await fetchJsonWithTimeout(
      "https://api.hyperliquid.xyz/info",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "metaAndAssetCtxs" }),
      },
      3800,
    );
    const universe = payload?.[0]?.universe || [];
    const ctxs = payload?.[1] || [];
    for (let i = 0; i < universe.length; i += 1) {
      const name = universe[i]?.name;
      const fundingHourly = Number(ctxs[i]?.funding);
      if (!Number.isFinite(fundingHourly)) continue;
      if (name === "BTC") result["BTC-USDT-SWAP"] = fundingHourly * 8;
      if (name === "HYPE") result["HYPE-USDT-SWAP"] = fundingHourly * 8;
    }
  } catch {
    // fallback to OKX or snapshot funding
  }

  await Promise.all(
    ["BTC-USDT-SWAP", "HYPE-USDT-SWAP"].map(async (instId) => {
      try {
        const okx = await fetchJsonWithTimeout(
          `https://www.okx.com/api/v5/public/funding-rate?instId=${encodeURIComponent(instId)}`,
          {},
          3200,
        );
        const rate = Number(okx?.data?.[0]?.fundingRate);
        if (Number.isFinite(rate)) result[instId] = rate;
      } catch {
        // keep Hyperliquid or snapshot rate
      }
    }),
  );
  return result;
}

function sessionLabel(assetClass, now) {
  if (assetClass === "private") return "未上市";
  if (assetClass === "crypto") return "24h 实时连续交易";
  if (weekdayNY(now) >= 5) return "美股休市（周末）";
  const bounds = nySessionBounds(now);
  if (bounds.start <= now && now <= bounds.end) return "美股盘中交易";
  return "美股盘后/休市";
}

function publicScore(result) {
  if (!result.ok) return { ok: false, reason: result.reason, score_legend: SCORE_LEGEND };
  const data = { ...result };
  delete data.pack;
  delete data.decision_index;
  const level = {
    ...data.invalidation,
    level: round(data.invalidation.level, 4),
    atr: round(data.invalidation.atr, 4),
  };
  if (level.distance_atr != null) level.distance_atr = round(level.distance_atr, 2);
  data.invalidation = level;
  data.signals = data.signals.map((signal) => ({
    ...signal,
    points: signal.points == null ? null : round(signal.points, 1),
    effective_weight: round(signal.effective_weight, 2),
  }));
  const snap = {};
  for (const [key, value] of Object.entries(data.snapshot)) {
    snap[key] = typeof value === "number" ? round(value, 4) : value;
  }
  data.snapshot = snap;
  return data;
}

function buildChartCandles(full, decisionT) {
  const pack = compute(full);
  const start = Math.max(0, full.length - 320);
  const candles = [];
  for (let i = start; i < full.length; i += 1) {
    const bar = full[i];
    candles.push({
      t: bar.t,
      o: num(bar.o),
      h: num(bar.h),
      l: num(bar.l),
      c: num(bar.c),
      v: num(bar.v),
      ema20: num(pack.ema20[i]),
      ema50: num(pack.ema50[i]),
      ema200: num(pack.ema200[i]),
      bbi: num(pack.bbi[i]),
      bb_mid: num(pack.bb_mid[i]),
      bb_up: num(pack.bb_up[i]),
      bb_low: num(pack.bb_low[i]),
      supertrend: num(pack.supertrend[i]),
      st_dir: pack.supertrend_dir[i],
      vwap: num(pack.vwap[i]),
      rsi: num(pack.rsi[i]),
      macd: num(pack.macd[i]),
      macd_signal: num(pack.macd_signal[i]),
      macd_hist: num(pack.macd_hist[i]),
      k: num(pack.k[i]),
      d: num(pack.d[i]),
      j: num(pack.j[i]),
      adx: num(pack.adx[i]),
      plus_di: num(pack.plus_di[i]),
      minus_di: num(pack.minus_di[i]),
      obv: num(pack.obv[i]),
      vol_ma: num(pack.vol_ma[i]),
      decision: bar.t === decisionT,
    });
  }
  return candles;
}

function buildCluster(cards) {
  const byId = Object.fromEntries(cards.map((card) => [card.id, card]));
  const signed = [];
  for (const assetId of ["nvda", "amd", "sox", "nasdaq"]) {
    const score = byId[assetId]?.action_score;
    if (score == null || Math.abs(score) < 20) continue;
    signed.push([assetId, score]);
  }
  const same = signed.length >= 3 && new Set(signed.map(([, score]) => (score > 0 ? 1 : -1))).size === 1;
  let text =
    "组合相关性风控：英伟达、AMD、半导体指数与纳指高度同源。四者同向时代表同一股 AI/科技流动性风险，切勿把四张卡片叠加成四倍仓位。";
  if (same) text += " 当前科技板块已出现同向共振，请按单一风险敞口统筹仓位。";
  const btc = byId.btc || {};
  const nasdaq = byId.nasdaq || {};
  if (btc.action_score != null && nasdaq.action_score != null) {
    if (
      btc.action_score * nasdaq.action_score > 0 &&
      Math.abs(btc.action_score) >= 20 &&
      Math.abs(nasdaq.action_score) >= 20
    ) {
      text += " 比特币与纳指当前方向高度同步，跨市场风险资产相关性处于高位。";
    }
  }
  return { text, same_tech_direction: same };
}

function nextEventTitle(events, now) {
  const future = (events || []).filter((event) => event.t >= now - 6 * 3600);
  if (!future.length) return null;
  const event = future.reduce((best, item) => (item.t < best.t ? item : best));
  return `${event.title} · ${formatMDHM(event.t, SH)} 上海`;
}

export function createBrowserDeskAdapter({
  snapshotUrl = "./snapshot.json",
  initialSnapshot = null,
  enableNetwork = true,
} = {}) {
  let snapshotPromise = initialSnapshot ? Promise.resolve(initialSnapshot) : null;
  const liveBarsCache = new Map();
  let tvQuotesCache = { at: 0, data: {} };
  let fundingCache = { at: 0, data: null };

  async function ensureSnapshot() {
    if (!snapshotPromise) {
      snapshotPromise = fetchJsonWithTimeout(snapshotUrl, { cache: "no-cache" }, 8000).catch(() => ({
        bars: {},
        macro: [[], []],
        earnings: {},
        flows: [],
        funding: {},
        news: {},
      }));
    }
    return snapshotPromise;
  }

  async function getTvQuotes(fastOnly = false) {
    if (!enableNetwork || fastOnly) return tvQuotesCache.data;
    if (Date.now() - tvQuotesCache.at < 18_000 && Object.keys(tvQuotesCache.data).length > 0) {
      return tvQuotesCache.data;
    }
    const [equities, cryptos] = await Promise.all([
      fetchTvScannerBatch("https://scanner.tradingview.com/america/scan", TV_SCANNER_EQUITY_MAP).catch(() => ({})),
      fetchTvScannerBatch("https://scanner.tradingview.com/crypto/scan", TV_SCANNER_CRYPTO_MAP).catch(() => ({})),
    ]);
    const merged = { ...tvQuotesCache.data, ...equities, ...cryptos };
    if (Object.keys(merged).length > 0) {
      tvQuotesCache = { at: Date.now(), data: merged };
    }
    return merged;
  }

  async function getFundingMap(snapshot, fastOnly = false) {
    const fallback = snapshot?.funding || {};
    if (!enableNetwork || fastOnly) return fundingCache.data || fallback;
    if (fundingCache.data && Date.now() - fundingCache.at < 90_000) return fundingCache.data;
    const data = await fetchFundingMapBrowser(fallback);
    fundingCache = { at: Date.now(), data };
    return data;
  }

  function snapshotBarsFor(snapshot, asset, horizonKey) {
    const assetBars = snapshot?.bars?.[asset.id] || {};
    if (assetBars[horizonKey]?.length) {
      return unpackTupleBars(assetBars[horizonKey]);
    }
    if (horizonKey === "4h" && asset.source !== "binance" && assetBars["1h"]?.length) {
      return toEquity4h(unpackTupleBars(assetBars["1h"])).slice(-420);
    }
    return [];
  }

  async function loadBarsBrowser(snapshot, asset, horizonKey, nowSec, quotes, fastOnly = false) {
    const cacheKey = `${asset.id}:${horizonKey}`;
    const ttlMs = horizonKey === "5m" || horizonKey === "15m" ? 18_000 : 35_000;
    const hit = liveBarsCache.get(cacheKey);
    if (!fastOnly && hit && Date.now() - hit.at < ttlMs) {
      return hit.bars;
    }

    const snapBars = snapshotBarsFor(snapshot, asset, horizonKey);
    if (fastOnly || !enableNetwork) {
      const patched = patchBarsWithLiveQuote(snapBars, horizonKey, asset.asset_class, quotes[asset.id], nowSec);
      if (patched.length >= 10) return patched;
      throw new Error("本地快照暂无该周期 K 线");
    }

    if (asset.source === "binance") {
      let liveBars = null;
      try {
        liveBars = await fetchBinanceBarsBrowser(asset.binance, horizonKey, 420);
      } catch {
        liveBars = null;
      }

      if ((!liveBars || liveBars.length < 210) && (asset.hyperliquid || asset.id === "btc")) {
        const coin = asset.hyperliquid || "BTC";
        const lookback = horizonKey === "1w" ? 900 : horizonKey === "1d" ? 760 : horizonKey === "4h" ? 180 : 60;
        try {
          const hlBars = await fetchHyperliquidBarsBrowser(coin, horizonKey, lookback);
          liveBars = mergeBarsByTime(hlBars, liveBars).slice(-450);
        } catch {
          // keep liveBars or fallback to snapshot
        }
      }

      if (liveBars && liveBars.length >= 10) {
        const mergedWithSnap = liveBars.length < 210 && snapBars.length ? mergeBarsByTime(snapBars, liveBars).slice(-450) : liveBars;
        liveBarsCache.set(cacheKey, { at: Date.now(), bars: mergedWithSnap });
        return mergedWithSnap;
      }
    }

    const patched = patchBarsWithLiveQuote(snapBars, horizonKey, asset.asset_class, quotes[asset.id], nowSec);
    if (patched.length >= 10) {
      liveBarsCache.set(cacheKey, { at: Date.now(), bars: patched });
      return patched;
    }
    throw new Error("这个标的暂时没有可用 K 线");
  }

  async function loadHigherClosedBrowser(snapshot, asset, meta, nowSec, quotes, fastOnly) {
    if (!meta.higher) return null;
    if (meta.higher === "1w") {
      const daily = await loadBarsBrowser(snapshot, asset, "1d", nowSec, quotes, fastOnly);
      return closedWeeks(daily, nowSec);
    }
    const raw = await loadBarsBrowser(snapshot, asset, meta.higher, nowSec, quotes, fastOnly);
    const higherSec = HORIZONS[meta.higher].interval_sec;
    const [done] = splitClosed(raw, higherSec, asset.asset_class, nowSec);
    return done;
  }

  function eventsForAsset(snapshot, assetId, quotes) {
    const [macro = [], notes = []] = snapshot?.macro || [[], []];
    const events = macro.map((ev) => ({ ...ev }));
    const earnings = { ...(snapshot?.earnings || {}) };

    for (const asset of ASSETS) {
      if (!asset.earnings_symbol) continue;
      const liveTs = quotes[asset.id]?.nextEarningsTs;
      if (Number.isFinite(liveTs) && liveTs > 1_700_000_000) {
        const isoDate = new Date(liveTs * 1000).toISOString().slice(0, 10);
        earnings[asset.id] = {
          symbol: asset.earnings_symbol,
          date: isoDate,
          t: liveTs,
          estimate: false,
          affects: asset.earnings_affects || [asset.id],
        };
      }
    }

    for (const [owner, row] of Object.entries(earnings)) {
      if (!(row.affects || []).includes(assetId)) continue;
      const label = row.estimate ? "预计财报日" : "财报发布日";
      events.push({
        t: row.t,
        kind: "earnings",
        impact: "high",
        title: `${row.symbol} ${label} ${row.date}`,
        scope: "micro",
        source: "TradingView / Nasdaq",
        estimate: Boolean(row.estimate),
        owner,
      });
    }
    events.sort((a, b) => a.t - b.t);
    return [events, notes];
  }

  async function buildDailyClosedMap(snapshot, nowSec, quotes, fastOnly) {
    const closed = {};
    await Promise.all(
      ASSETS.filter((asset) => asset.tradable).map(async (asset) => {
        try {
          const bars = await loadBarsBrowser(snapshot, asset, "1d", nowSec, quotes, fastOnly);
          const [done] = splitClosed(bars, 86400, asset.asset_class, nowSec);
          closed[asset.id] = done;
        } catch {
          // ignore unavailable asset
        }
      }),
    );
    return closed;
  }

  function relativeStrength(asset, dailyClosed) {
    if (!asset.rs) return [null, null];
    const delta = (otherId) => {
      if (!otherId) return null;
      const own = returnOver(dailyClosed[asset.id] || [], 20);
      const other = returnOver(dailyClosed[otherId] || [], 20);
      if (own == null || other == null) return null;
      return own - other;
    };
    return [delta(asset.rs.primary), delta(asset.rs.secondary)];
  }

  async function analyzeAssetBrowser(snapshot, asset, horizonKey, nowSec, dailyClosed, quotes, fundingMap, fastOnly) {
    const meta = HORIZONS[horizonKey];
    const [full, higher] = await Promise.all([
      loadBarsBrowser(snapshot, asset, horizonKey, nowSec, quotes, fastOnly),
      loadHigherClosedBrowser(snapshot, asset, meta, nowSec, quotes, fastOnly).catch(() => null),
    ]);

    const [events, notes] = eventsForAsset(snapshot, asset.id, quotes);
    const [closed, live] = splitClosed(full, meta.interval_sec, asset.asset_class, nowSec);
    const warnings = [...notes];

    const cleanFlows = asset.id === "btc" && Array.isArray(snapshot?.flows) && snapshot.flows.length ? snapshot.flows : null;
    const cleanFunding =
      asset.funding && Number.isFinite(fundingMap?.[asset.funding]) ? Number(fundingMap[asset.funding]) : null;

    const [primary, secondary] = relativeStrength(asset, dailyClosed);
    if (asset.rs && primary == null) warnings.push("相对强弱缺少基准样本，本次暂不计分");

    const result = evaluate(closed, higher, {
      asset_id: asset.id,
      asset_class: asset.asset_class,
      now: nowSec,
      interval_sec: meta.interval_sec,
      events,
      flows: cleanFlows,
      funding_rate: cleanFunding,
      rs_primary: primary,
      rs_secondary: secondary,
      rs_label: asset.rs?.label,
      higher_name: meta.higher_label,
    });

    const priceBar = live || (closed.length ? closed[closed.length - 1] : null);
    let prevClose = null;
    if (live != null && closed.length) prevClose = closed[closed.length - 1].c;
    else if (closed.length >= 2) prevClose = closed[closed.length - 2].c;

    const tvQuote = quotes[asset.id];
    const displayPrice =
      asset.source !== "binance" && tvQuote?.close ? tvQuote.close : priceBar ? priceBar.c : tvQuote?.close ?? null;
    const displayChangePct =
      asset.source !== "binance" && tvQuote?.changePct != null
        ? tvQuote.changePct / 100
        : priceBar && prevClose
          ? priceBar.c / prevClose - 1
          : tvQuote?.changePct != null
            ? tvQuote.changePct / 100
            : null;

    return {
      score: publicScore(result),
      candles: buildChartCandles(full, closed.length ? closed[closed.length - 1].t : null),
      events,
      flows: cleanFlows ? cleanFlows.slice(-14) : null,
      funding_rate: cleanFunding,
      warnings,
      price: displayPrice,
      change_pct: displayChangePct,
      decision_t: closed.length ? closed[closed.length - 1].t : null,
      live_bar: live != null || Boolean(tvQuote?.close),
      horizon: horizonKey,
      horizon_label: meta.label,
      horizon_full_label: meta.full_label,
      higher_label: meta.higher_label,
      interval_sec: meta.interval_sec,
    };
  }

  async function getBoard({ fastOnly = false } = {}) {
    const nowSec = Date.now() / 1000;
    const snapshot = await ensureSnapshot();
    const [quotes, fundingMap] = await Promise.all([
      getTvQuotes(fastOnly),
      getFundingMap(snapshot, fastOnly),
    ]);
    const dailyClosed = await buildDailyClosedMap(snapshot, nowSec, quotes, fastOnly);

    const cards = await Promise.all(
      ASSETS.map(async (asset) => {
        const card = {
          id: asset.id,
          name: asset.name,
          symbol: asset.symbol,
          pair: asset.pair,
          tradable: asset.tradable,
          asset_class: asset.asset_class,
          digits: asset.digits,
        };
        try {
          const analyzed = await analyzeAssetBrowser(
            snapshot,
            asset,
            "1d",
            nowSec,
            dailyClosed,
            quotes,
            fundingMap,
            fastOnly,
          );
          const score = analyzed.score;
          Object.assign(card, {
            price: analyzed.price,
            change_pct: analyzed.change_pct,
            session: sessionLabel(asset.asset_class, nowSec),
            action_score: score.action_score,
            direction_score: score.direction_score,
            execution_score: score.execution_score,
            stance_label: score.stance_label || "周期样本不足",
            verdict_title: score.playbook?.verdict_title || score.stance_label,
            regime_label: score.regime_label,
            risk_score: score.risk_score,
            next_event: nextEventTitle(analyzed.events, nowSec),
            error: score.ok ? null : score.reason,
          });
        } catch (err) {
          card.error = err instanceof Error ? err.message : "行情暂不可用";
        }
        return card;
      }),
    );

    return {
      as_of: isoOffset(nowSec, SH),
      horizons: HORIZON_ORDER.map((key) => HORIZONS[key]),
      score_legend: SCORE_LEGEND,
      cards,
      cluster: buildCluster(cards),
    };
  }

  async function getAsset(assetId, horizon = "1d", { fastOnly = false } = {}) {
    const asset = BY_ID[assetId];
    if (!asset) throw new Error(`未知标的：${assetId}`);
    const horizonKey = normalizeHorizon(horizon) || "1d";
    const nowSec = Date.now() / 1000;
    const snapshot = await ensureSnapshot();
    const [quotes, fundingMap] = await Promise.all([
      getTvQuotes(fastOnly),
      getFundingMap(snapshot, fastOnly),
    ]);
    const dailyClosed = await buildDailyClosedMap(snapshot, nowSec, quotes, fastOnly);
    const [events] = eventsForAsset(snapshot, asset.id, quotes);
    const news = snapshot?.news?.[asset.id] || [];
    const recent = news.filter((item) => item.t >= nowSec - 86400);

    const base = {
      id: asset.id,
      name: asset.name,
      symbol: asset.symbol,
      pair: asset.pair,
      asset_class: asset.asset_class,
      source_name:
        asset.source === "binance"
          ? "Binance 现货 + Hyperliquid 实时流"
          : "TradingView 实时扫描 + 纳斯达克复权 K 线",
      ws_symbol: asset.ws_symbol || null,
      tv_symbol: asset.tv_symbol || null,
      ipo_date: asset.ipo_date || null,
      ipo_price: asset.ipo_price || null,
      tradable: asset.tradable,
      note: asset.note,
      digits: asset.digits,
      session: sessionLabel(asset.asset_class, nowSec),
      as_of: isoOffset(nowSec, SH),
      horizons: HORIZON_ORDER.map((key) => HORIZONS[key]),
      events,
      news,
      news_burst: recent.length >= 4,
      warnings: [],
      guide: GUIDE,
      catalog: PROS_CONS,
    };

    const lensKeys = ADVICE_LENSES.map((lens) => lens.horizon);
    const keys = [...new Set([horizonKey, ...lensKeys])];
    const rows = await Promise.all(
      keys.map(async (key) => {
        try {
          return await analyzeAssetBrowser(snapshot, asset, key, nowSec, dailyClosed, quotes, fundingMap, fastOnly);
        } catch (err) {
          const message = err instanceof Error ? err.message : "这个周期暂时没有可用 K 线";
          return {
            failed: true,
            message,
            score: { ok: false, reason: message, score_legend: SCORE_LEGEND },
          };
        }
      }),
    );
    const analyzed = Object.fromEntries(keys.map((key, index) => [key, rows[index]]));
    const plans = ADVICE_LENSES.map((lens) => compactHorizonPlan(analyzed[lens.horizon]?.score, lens));
    base.horizon_plans = plans;
    base.synthesis = synthesizePlans(plans);

    const primary = analyzed[horizonKey];
    if (!primary || primary.failed) {
      base.error = primary?.message || "这个周期暂时没有可用 K 线";
      base.score = primary?.score || { ok: false, reason: base.error, score_legend: SCORE_LEGEND };
      return base;
    }

    Object.assign(base, primary);
    const mergedWarnings = [...(primary.warnings || [])];
    if (recent.length >= 4) {
      mergedWarnings.push(
        "过去 24 小时该标的相关新闻密集发布。突发新闻不会自动计入技术分，操作前请务必先核对下方新闻正文。",
      );
    }
    base.warnings = [...new Set(mergedWarnings)];
    base.horizon_plans = plans;
    base.synthesis = synthesizePlans(plans);
    return base;
  }

  return {
    getBoard,
    getAsset,
  };
}
