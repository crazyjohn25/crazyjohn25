import { closePosition, openPosition, roundMoney } from "./sim-wallet.mjs";
import { ASSETS } from "./universe.mjs";

export const TRADINGVIEW_WEBHOOK_IPS = [
  "52.89.214.238",
  "34.212.75.30",
  "54.218.53.128",
  "52.32.178.7",
];

const SH_CLOCK = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

const SH_DATETIME = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

const SYMBOL_ALIASES = {
  BTC: "btc",
  BTCUSD: "btc",
  BTCUSDT: "btc",
  BTCUSDC: "btc",
  XBTUSD: "btc",
  HYPE: "hype",
  HYPEUSD: "hype",
  HYPEUSDT: "hype",
  HYPEUSDC: "hype",
  NVDA: "nvda",
  AMD: "amd",
  GOOGL: "googl",
  GOOG: "googl",
  SPCX: "spacex",
  SPACEX: "spacex",
  SOX: "sox",
  "^SOX": "sox",
  SOXX: "sox",
  IXIC: "nasdaq",
  "^IXIC": "nasdaq",
  QQQ: "nasdaq",
  NDX: "nasdaq",
  "NQ1!": "nasdaq",
  MNQ1: "nasdaq",
};

const ASSET_BY_ID = Object.fromEntries(ASSETS.map((item) => [item.id, item]));

export function shanghaiClock(ms) {
  const parts = SH_CLOCK.formatToParts(new Date(ms));
  const pick = (type) => parts.find((part) => part.type === type)?.value ?? "";
  return `${pick("hour")}:${pick("minute")}:${pick("second")}`;
}

export function shanghaiDateTime(ms) {
  const parts = SH_DATETIME.formatToParts(new Date(ms));
  const pick = (type) => parts.find((part) => part.type === type)?.value ?? "";
  return `${pick("month")}-${pick("day")} ${pick("hour")}:${pick("minute")}:${pick("second")}`;
}

function cleanText(value, maxLen = 140) {
  if (value == null) return "";
  return String(value).replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, maxLen);
}

function hasUnexpandedPlaceholder(value) {
  if (value == null) return false;
  const text = String(value);
  return text.includes("{{") && text.includes("}}");
}

function finitePositive(value) {
  if (value == null || value === "") return null;
  const parsed = Number(String(value).replace(/,/g, "").trim());
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export function resolveTvSymbol(rawTicker, rawExchange = "") {
  const rawInput = cleanText(rawTicker, 64).toUpperCase();
  const exchInput = cleanText(rawExchange, 32).toUpperCase();
  let exchange = exchInput;
  let ticker = rawInput;

  if (rawInput.includes(":")) {
    const [prefix, rest] = rawInput.split(":", 2);
    if (!exchange) exchange = prefix;
    ticker = rest || prefix;
  }

  const normalizedBase = ticker
    .replace(/\.P$/i, "")
    .replace(/PERP$/i, "")
    .replace(/-SWAP$/i, "")
    .replace(/\//g, "");

  const matchedId = SYMBOL_ALIASES[ticker] || SYMBOL_ALIASES[normalizedBase] || null;
  const asset = matchedId ? ASSET_BY_ID[matchedId] : null;
  const cleanTicker = ticker || "UNKNOWN";
  const raw = exchange ? `${exchange}:${cleanTicker}` : cleanTicker;

  if (asset) {
    return {
      raw,
      exchange: exchange || (asset.tv_symbol?.split(":")[0] ?? ""),
      ticker: cleanTicker,
      assetId: asset.id,
      walletAssetId: asset.id,
      symbol: asset.symbol,
      name: asset.name,
      tvSymbol: asset.tv_symbol,
      digits: asset.digits ?? 2,
    };
  }

  return {
    raw,
    exchange,
    ticker: cleanTicker,
    assetId: null,
    walletAssetId: `tv:${normalizedBase || cleanTicker}`,
    symbol: normalizedBase || cleanTicker,
    name: normalizedBase || cleanTicker,
    tvSymbol: raw,
    digits: cleanTicker.includes("PEPE") || cleanTicker.includes("SHIB") ? 6 : 2,
  };
}

export function normalizeTvInterval(rawInterval) {
  const raw = cleanText(rawInterval, 16);
  if (!raw) return { raw: "", label: "未标周期", horizon: null };
  const upper = raw.toUpperCase();
  if (upper === "1" || upper === "1M" && raw === "1m") return { raw, label: "1分", horizon: "5m" };
  if (upper === "3" || raw === "3m") return { raw, label: "3分", horizon: "5m" };
  if (upper === "5" || upper === "5M") return { raw, label: "5分", horizon: "5m" };
  if (upper === "15" || upper === "15M") return { raw, label: "15分", horizon: "15m" };
  if (upper === "30" || upper === "30M") return { raw, label: "30分", horizon: "15m" };
  if (upper === "60" || upper === "1H") return { raw, label: "1小时", horizon: "1h" };
  if (upper === "120" || upper === "2H") return { raw, label: "2小时", horizon: "4h" };
  if (upper === "180" || upper === "3H") return { raw, label: "3小时", horizon: "4h" };
  if (upper === "240" || upper === "4H") return { raw, label: "4小时", horizon: "4h" };
  if (upper === "D" || upper === "1D" || upper === "DAILY") return { raw, label: "日线", horizon: "1d" };
  if (upper === "W" || upper === "1W" || upper === "WEEKLY") return { raw, label: "周线", horizon: "1w" };
  if (upper === "M" || raw === "1M") return { raw, label: "月线", horizon: "1w" };
  return { raw, label: raw, horizon: null };
}

const DIRECT_SIGNAL_MAP = {
  open_long: { kind: "open", side: "long", label: "开多" },
  "open long": { kind: "open", side: "long", label: "开多" },
  enter_long: { kind: "open", side: "long", label: "开多" },
  long_entry: { kind: "open", side: "long", label: "开多" },
  "开多": { kind: "open", side: "long", label: "开多" },
  "做多": { kind: "open", side: "long", label: "开多" },
  open_short: { kind: "open", side: "short", label: "开空" },
  "open short": { kind: "open", side: "short", label: "开空" },
  enter_short: { kind: "open", side: "short", label: "开空" },
  short_entry: { kind: "open", side: "short", label: "开空" },
  "开空": { kind: "open", side: "short", label: "开空" },
  "做空": { kind: "open", side: "short", label: "开空" },
  close_long: { kind: "close", side: "long", label: "平多" },
  "close long": { kind: "close", side: "long", label: "平多" },
  exit_long: { kind: "close", side: "long", label: "平多" },
  "平多": { kind: "close", side: "long", label: "平多" },
  close_short: { kind: "close", side: "short", label: "平空" },
  "close short": { kind: "close", side: "short", label: "平空" },
  exit_short: { kind: "close", side: "short", label: "平空" },
  "平空": { kind: "close", side: "short", label: "平空" },
  close: { kind: "close", side: "both", label: "平仓" },
  close_all: { kind: "close", side: "both", label: "平仓" },
  exit: { kind: "close", side: "both", label: "平仓" },
  flat: { kind: "close", side: "both", label: "平仓" },
  "平仓": { kind: "close", side: "both", label: "平仓" },
  "全平": { kind: "close", side: "both", label: "平仓" },
  reverse_long: { kind: "reverse", side: "long", label: "反手做多" },
  short_to_long: { kind: "reverse", side: "long", label: "反手做多" },
  "short > long": { kind: "reverse", side: "long", label: "反手做多" },
  "反手做多": { kind: "reverse", side: "long", label: "反手做多" },
  "空转多": { kind: "reverse", side: "long", label: "反手做多" },
  reverse_short: { kind: "reverse", side: "short", label: "反手做空" },
  long_to_short: { kind: "reverse", side: "short", label: "反手做空" },
  "long > short": { kind: "reverse", side: "short", label: "反手做空" },
  "反手做空": { kind: "reverse", side: "short", label: "反手做空" },
  "多转空": { kind: "reverse", side: "short", label: "反手做空" },
  alert: { kind: "alert", side: "neutral", label: "预警提醒" },
  alert_only: { kind: "alert", side: "neutral", label: "预警提醒" },
  notify: { kind: "alert", side: "neutral", label: "预警提醒" },
  watch: { kind: "alert", side: "neutral", label: "预警提醒" },
  "预警": { kind: "alert", side: "neutral", label: "预警提醒" },
  "提醒": { kind: "alert", side: "neutral", label: "预警提醒" },
};

export function classifyTvAction(payload = {}) {
  const stratObj = payload.strategy && typeof payload.strategy === "object" ? payload.strategy : null;
  const orderObj = stratObj?.order && typeof stratObj.order === "object" ? stratObj.order : null;

  const marketPos = cleanText(
    payload.market_position ?? payload.marketPosition ?? stratObj?.market_position ?? stratObj?.marketPosition,
    24,
  ).toLowerCase();
  const prevMarketPos = cleanText(
    payload.prev_market_position ?? payload.prevMarketPosition ?? stratObj?.prev_market_position ?? stratObj?.prevMarketPosition,
    24,
  ).toLowerCase();
  const orderAction = cleanText(
    payload.order_action ?? payload.orderAction ?? orderObj?.action ?? payload.action,
    24,
  ).toLowerCase();

  if (marketPos === "flat" || marketPos === "long" || marketPos === "short") {
    if (marketPos === "flat") {
      if (prevMarketPos === "long" || orderAction === "sell") return { kind: "close", side: "long", label: "平多" };
      if (prevMarketPos === "short" || orderAction === "buy") return { kind: "close", side: "short", label: "平空" };
      return { kind: "close", side: "both", label: "平仓" };
    }
    if (marketPos === "long") {
      if (prevMarketPos === "short") return { kind: "reverse", side: "long", label: "反手做多" };
      return { kind: "open", side: "long", label: "开多" };
    }
    if (marketPos === "short") {
      if (prevMarketPos === "long") return { kind: "reverse", side: "short", label: "反手做空" };
      return { kind: "open", side: "short", label: "开空" };
    }
  }

  for (const candidate of [payload.signal, payload.dir, payload.intent, payload.action]) {
    const key = cleanText(candidate, 32).toLowerCase();
    if (key && DIRECT_SIGNAL_MAP[key]) return DIRECT_SIGNAL_MAP[key];
  }

  const sideRaw = cleanText(payload.side ?? payload.direction, 24).toLowerCase();
  const actionRaw = orderAction;

  if (actionRaw === "close" || actionRaw === "exit") {
    if (sideRaw === "long" || sideRaw === "buy" || sideRaw === "多") return { kind: "close", side: "long", label: "平多" };
    if (sideRaw === "short" || sideRaw === "sell" || sideRaw === "空") return { kind: "close", side: "short", label: "平空" };
    return { kind: "close", side: "both", label: "平仓" };
  }

  if (actionRaw === "reverse" || actionRaw === "flip") {
    if (sideRaw === "short" || sideRaw === "sell" || sideRaw === "空") return { kind: "reverse", side: "short", label: "反手做空" };
    if (sideRaw === "long" || sideRaw === "buy" || sideRaw === "多") return { kind: "reverse", side: "long", label: "反手做多" };
  }

  if (DIRECT_SIGNAL_MAP[sideRaw]) return DIRECT_SIGNAL_MAP[sideRaw];
  if (sideRaw === "long" || sideRaw === "buy" || sideRaw === "bull" || sideRaw === "多") {
    return { kind: "open", side: "long", label: "开多" };
  }
  if (sideRaw === "short" || sideRaw === "sell" || sideRaw === "bear" || sideRaw === "空") {
    return { kind: "open", side: "short", label: "开空" };
  }
  if (actionRaw === "buy" || actionRaw === "long") {
    return { kind: "open", side: "long", label: "开多" };
  }
  if (actionRaw === "sell" || actionRaw === "short") {
    return { kind: "open", side: "short", label: "开空" };
  }

  return { kind: "alert", side: "neutral", label: "预警提醒" };
}

function parsePlainTextAlert(text) {
  const cleaned = cleanText(text, 400);
  if (!cleaned) return null;
  if (hasUnexpandedPlaceholder(cleaned)) {
    return { error: "收到未展开的 TradingView 占位符，请通过真实警报触发或填写真实数值测试" };
  }

  const symbolMatch = cleaned.match(/\b([A-Z0-9_]+:[A-Z0-9.!^_-]+|\^?(?:BTCUSDT|HYPEUSDT|HYPE|BTC|ETHUSDT|SOLUSDT|NVDA|AMD|GOOGL|SPCX|SOXX|SOX|QQQ|IXIC|[A-Z]{2,6}USDT|[A-Z]{2,5}))\b/i);
  const tfMatch = cleaned.match(/\b(1m|3m|5m|15m|30m|1h|2h|4h|1d|1w|60|240)\b/i);
  const atPriceMatch = cleaned.match(/(?:@\s*|price[:=\s]+|价格[:：\s]*)([0-9]+(?:\.[0-9]+)?)/i);

  let signal = "alert";
  if (/反手做多|空转多|reverse\s+long/i.test(cleaned)) signal = "reverse_long";
  else if (/反手做空|多转空|reverse\s+short/i.test(cleaned)) signal = "reverse_short";
  else if (/平多|close\s+long|exit\s+long/i.test(cleaned)) signal = "close_long";
  else if (/平空|close\s+short|exit\s+short/i.test(cleaned)) signal = "close_short";
  else if (/平仓|全平|\bflat\b|\bclose\b/i.test(cleaned)) signal = "close";
  else if (/开多|做多|open\s+long|enter\s+long|\bbuy\b/i.test(cleaned)) signal = "open_long";
  else if (/开空|做空|open\s+short|enter\s+short|\bsell\b/i.test(cleaned)) signal = "open_short";

  return {
    ticker: symbolMatch ? symbolMatch[1].toUpperCase() : "BTCUSDT",
    interval: tfMatch ? tfMatch[1] : "",
    price: atPriceMatch ? Number(atPriceMatch[1]) : null,
    signal,
    comment: cleaned,
  };
}

function parseSignalTimestamp(rawTime, fallbackMs) {
  if (rawTime == null || rawTime === "" || hasUnexpandedPlaceholder(rawTime)) return fallbackMs;
  if (typeof rawTime === "number" && Number.isFinite(rawTime)) {
    return rawTime > 1e12 ? Math.round(rawTime) : Math.round(rawTime * 1000);
  }
  const text = String(rawTime).trim();
  if (/^\d{10,13}$/.test(text)) {
    const num = Number(text);
    return text.length >= 13 ? num : num * 1000;
  }
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? parsed : fallbackMs;
}

export function parseTradingViewWebhook(rawInput, contentType = "application/json", meta = {}) {
  const receivedAt = Number.isFinite(meta.receivedAt) ? meta.receivedAt : Date.now();
  let payload = null;

  if (rawInput && typeof rawInput === "object" && !Array.isArray(rawInput)) {
    payload = { ...rawInput };
  } else {
    const text = typeof rawInput === "string" ? rawInput.trim() : "";
    if (!text) return { ok: false, error: "Webhook 消息体为空" };
    if (text.length > 16_384) return { ok: false, error: "Webhook 消息体超过 16KB 限制" };

    const looksJson = text.startsWith("{") || String(contentType).toLowerCase().includes("application/json");
    if (looksJson && text.startsWith("{")) {
      try {
        payload = JSON.parse(text);
      } catch {
        return { ok: false, error: "Webhook JSON 格式不合法，请检查引号与大括号" };
      }
    } else {
      const parsedText = parsePlainTextAlert(text);
      if (!parsedText) return { ok: false, error: "无法解析纯文本警报内容" };
      if (parsedText.error) return { ok: false, error: parsedText.error };
      payload = parsedText;
    }
  }

  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return { ok: false, error: "Webhook 载荷必须是 JSON 对象或警报文本" };
  }

  const sanitized = { ...payload };
  delete sanitized.secret;
  delete sanitized.passphrase;
  delete sanitized.token;
  delete sanitized.apiKey;

  const stratObj = sanitized.strategy && typeof sanitized.strategy === "object" ? sanitized.strategy : null;
  const orderObj = stratObj?.order && typeof stratObj.order === "object" ? stratObj.order : null;

  const rawTicker = sanitized.ticker ?? sanitized.symbol ?? sanitized.pair ?? sanitized.coin ?? "";
  const rawExchange = sanitized.exchange ?? "";

  if (!cleanText(rawTicker, 64)) {
    return { ok: false, error: "缺少标的代码（ticker 或 symbol）" };
  }
  if (hasUnexpandedPlaceholder(rawTicker) || hasUnexpandedPlaceholder(rawExchange)) {
    return { ok: false, error: "收到未展开的 {{ticker}} 占位符，真实 TradingView 警报触发时会自动填入标的" };
  }

  const rawPrice = sanitized.price ?? sanitized.close ?? sanitized.order_price ?? orderObj?.price ?? null;
  if (hasUnexpandedPlaceholder(rawPrice)) {
    return { ok: false, error: "收到未展开的价格占位符 {{close}}，真实 TradingView 警报触发时会自动填入价格" };
  }

  const resolved = resolveTvSymbol(rawTicker, rawExchange);
  const intervalInfo = normalizeTvInterval(sanitized.interval ?? sanitized.timeframe ?? sanitized.tf ?? "");
  const actionInfo = classifyTvAction(sanitized);

  const price = finitePositive(rawPrice);
  const rawLev = sanitized.leverage ?? sanitized.lev;
  const leverage = rawLev != null && rawLev !== ""
    ? Math.min(100, Math.max(1, Math.round(Number(rawLev) || 10)))
    : null;
  const margin = finitePositive(sanitized.margin ?? sanitized.margin_usdt ?? sanitized.marginUsdt);
  const notional = finitePositive(sanitized.notional ?? sanitized.amount_usdt);
  const contracts = finitePositive(sanitized.contracts ?? sanitized.qty ?? sanitized.size ?? orderObj?.contracts);
  const stopLoss = finitePositive(sanitized.sl ?? sanitized.stop_loss ?? sanitized.stopLoss ?? sanitized.stop);
  const takeProfit = finitePositive(sanitized.tp ?? sanitized.take_profit ?? sanitized.takeProfit ?? sanitized.target);

  const strategyName = cleanText(
    sanitized.strategy_name
      ?? sanitized.strategyName
      ?? (typeof sanitized.strategy === "string" ? sanitized.strategy : stratObj?.name)
      ?? sanitized.indicator
      ?? sanitized.alert_name
      ?? "",
    80,
  );
  const orderId = cleanText(sanitized.order_id ?? sanitized.orderId ?? orderObj?.id ?? "", 48);
  const comment = cleanText(
    sanitized.comment ?? sanitized.note ?? sanitized.message ?? orderObj?.comment ?? "",
    180,
  );

  const signalTime = parseSignalTimestamp(sanitized.timenow ?? sanitized.time ?? sanitized.timestamp, receivedAt);
  const dedupeKey = [
    resolved.symbol,
    intervalInfo.raw,
    actionInfo.kind,
    actionInfo.side,
    price ?? "na",
    orderId,
    strategyName,
  ].join("|");

  const id = cleanText(sanitized.id, 48) || `tv-${signalTime}-${Math.random().toString(36).slice(2, 8)}`;

  return {
    ok: true,
    signal: {
      id,
      dedupeKey,
      receivedAt,
      signalTime,
      clock: shanghaiClock(signalTime),
      dateTime: shanghaiDateTime(signalTime),
      rawSymbol: resolved.raw,
      exchange: resolved.exchange,
      ticker: resolved.ticker,
      symbol: resolved.symbol,
      name: resolved.name,
      assetId: resolved.assetId,
      walletAssetId: resolved.walletAssetId,
      tvSymbol: resolved.tvSymbol,
      digits: resolved.digits,
      interval: intervalInfo.label,
      horizon: intervalInfo.horizon,
      action: actionInfo.kind,
      side: actionInfo.side,
      label: actionInfo.label,
      price,
      leverage,
      margin,
      notional,
      contracts,
      stopLoss,
      takeProfit,
      strategy: strategyName,
      orderId,
      comment,
      origin: meta.origin || "webhook",
    },
  };
}

export function executeTvSignalOnWallet(wallet, signal, quotes = [], options = {}, now = Date.now()) {
  if (!wallet || !signal) {
    return { ok: false, executed: false, wallet, error: "缺少钱包或信号数据", notes: [] };
  }

  if (signal.action === "alert") {
    const msg = `TV 预警仅播报：${signal.symbol} ${signal.strategy || signal.comment || signal.label}`;
    return { ok: true, executed: false, wallet, summary: "仅预警不下单", notes: [msg] };
  }

  const quote = quotes.find((item) => item.id === signal.walletAssetId || item.symbol === signal.symbol);
  const execPrice = finitePositive(signal.price) ?? finitePositive(quote?.price);

  const matchesSymbol = (pos) => pos.assetId === signal.walletAssetId || pos.symbol === signal.symbol;
  let nextWallet = wallet;
  const notes = [];

  if (signal.action === "close") {
    const targets = nextWallet.positions.filter((pos) => {
      if (!matchesSymbol(pos)) return false;
      if (signal.side === "long") return pos.side === "long";
      if (signal.side === "short") return pos.side === "short";
      return true;
    });
    if (!targets.length) {
      const msg = `TV ${signal.symbol} ${signal.label}：模拟盘当前无对应仓位可平`;
      return { ok: true, executed: false, wallet: nextWallet, summary: "无对应持仓", notes: [msg] };
    }
    for (const pos of targets) {
      const closePx = execPrice ?? finitePositive(pos.lastPrice) ?? finitePositive(pos.entry);
      const closed = closePosition(nextWallet, pos.id, closePx, now);
      if (!closed.ok) {
        return { ok: false, executed: false, wallet: nextWallet, error: closed.error, notes };
      }
      nextWallet = closed.wallet;
      notes.push(`TV 信号平仓：${nextWallet.fills[0].note}`);
    }
    return {
      ok: true,
      executed: true,
      wallet: nextWallet,
      summary: `已平 ${targets.length} 笔仓位`,
      notes,
    };
  }

  if (signal.action === "reverse") {
    const oppositeSide = signal.side === "long" ? "short" : "long";
    const opposing = nextWallet.positions.filter((pos) => matchesSymbol(pos) && pos.side === oppositeSide);
    for (const pos of opposing) {
      const closePx = execPrice ?? finitePositive(pos.lastPrice) ?? finitePositive(pos.entry);
      const closed = closePosition(nextWallet, pos.id, closePx, now);
      if (!closed.ok) {
        return { ok: false, executed: false, wallet: nextWallet, error: closed.error, notes };
      }
      nextWallet = closed.wallet;
      notes.push(`TV 反手先平旧仓：${nextWallet.fills[0].note}`);
    }
  }

  if (signal.action === "open" || signal.action === "reverse") {
    if (!execPrice) {
      return {
        ok: false,
        executed: false,
        wallet: nextWallet,
        error: `${signal.symbol} 缺少可用成交价，模拟盘未开仓`,
        notes,
      };
    }
    const defaultLev = Math.min(100, Math.max(1, Math.round(Number(options.defaultLeverage) || 10)));
    const leverage = signal.leverage ?? defaultLev;
    const defaultMargin = Math.max(1, Number(options.defaultMargin) || 200);
    const margin = roundMoney(
      signal.margin != null
        ? signal.margin
        : signal.notional != null
          ? signal.notional / leverage
          : defaultMargin,
    );

    const opened = openPosition(nextWallet, {
      assetId: signal.walletAssetId,
      symbol: signal.symbol,
      name: signal.name || signal.symbol,
      side: signal.side,
      leverage,
      margin,
      price: execPrice,
      nonce: `tv-${signal.id}`,
      source: "tv",
      strategy: signal.strategy || "",
      stopLoss: signal.stopLoss ?? null,
      takeProfit: signal.takeProfit ?? null,
    }, now);

    if (!opened.ok) {
      return {
        ok: false,
        executed: notes.length > 0,
        wallet: nextWallet,
        error: opened.error,
        notes,
      };
    }

    nextWallet = opened.wallet;
    notes.push(`TV 信号开仓：${nextWallet.fills[0].note}`);
    return {
      ok: true,
      executed: true,
      wallet: nextWallet,
      summary: `${signal.label} ${leverage}x · 保证金 ${margin} USDT`,
      notes,
    };
  }

  return { ok: false, executed: false, wallet: nextWallet, error: "未知信号类型", notes };
}

export function buildTvAlertJsonTemplate({
  signal = "open_long",
  leverage = 10,
  margin = 200,
  strategy = "TV 会员突破警报",
  secretConfigured = false,
} = {}) {
  const payload = {
    ...(secretConfigured ? { secret: "<填入你的 TV_WEBHOOK_SECRET>" } : { secret: "<线上部署填入 TV_WEBHOOK_SECRET>" }),
    exchange: "{{exchange}}",
    ticker: "{{ticker}}",
    interval: "{{interval}}",
    signal,
    price: "{{close}}",
    leverage,
    margin,
    strategy,
    timenow: "{{timenow}}",
  };
  return JSON.stringify(payload, null, 2);
}

export function buildTvPineStrategyAlertJson({
  leverage = 10,
  margin = 200,
  strategy = "Pine 自动策略",
} = {}) {
  const payload = {
    secret: "<填入你的 TV_WEBHOOK_SECRET>",
    exchange: "{{exchange}}",
    ticker: "{{ticker}}",
    interval: "{{interval}}",
    order_action: "{{strategy.order.action}}",
    market_position: "{{strategy.market_position}}",
    prev_market_position: "{{strategy.prev_market_position}}",
    price: "{{strategy.order.price}}",
    contracts: "{{strategy.order.contracts}}",
    order_id: "{{strategy.order.id}}",
    comment: "{{strategy.order.comment}}",
    leverage,
    margin,
    strategy,
    timenow: "{{timenow}}",
  };
  return JSON.stringify(payload, null, 2);
}

export function buildTvPineScriptExample() {
  return [
    "//@version=6",
    'strategy("核对台 Pro · EMA 双均线联动策略", overlay=true, initial_capital=10000, default_qty_type=strategy.percent_of_equity, default_qty_value=10)',
    "",
    "fast = ta.ema(close, 20)",
    "slow = ta.ema(close, 50)",
    "plot(fast, 'EMA 20', color=color.new(#f0b90b, 0), linewidth=2)",
    "plot(slow, 'EMA 50', color=color.new(#59a9ff, 0), linewidth=2)",
    "",
    "if ta.crossover(fast, slow)",
    '    strategy.entry("TV多单", strategy.long, comment="EMA20上穿EMA50")',
    "",
    "if ta.crossunder(fast, slow)",
    '    strategy.entry("TV空单", strategy.short, comment="EMA20下穿EMA50")',
  ].join("\n");
}
