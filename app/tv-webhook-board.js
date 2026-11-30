"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  buildTvAlertJsonTemplate,
  buildTvPineScriptExample,
  buildTvPineStrategyAlertJson,
  parseTradingViewWebhook,
} from "../lib/engine/tv-webhook.mjs";

const AUTO_EXEC_KEY = "desk-tv-auto-exec-v1";
const PROCESSED_IDS_KEY = "desk-tv-processed-ids-v1";
const EXEC_PREFS_KEY = "desk-tv-exec-prefs-v1";
const LOCAL_EVENTS_KEY = "desk-tv-local-events-v1";

const FILTERS = [
  { key: "all", label: "全部信号" },
  { key: "entry", label: "开仓与反手" },
  { key: "close", label: "平仓" },
  { key: "alert", label: "仅预警" },
];

const DEMO_PRESETS = [
  {
    exchange: "BINANCE",
    ticker: "BTCUSDT",
    assetId: "btc",
    fallbackPrice: 64820,
    interval: "15",
    order_action: "buy",
    market_position: "long",
    prev_market_position: "flat",
    order_id: "TV多单#1",
    strategy: "EMA 20/50 顺势策略",
    comment: "15分级别均线金叉放量突破",
  },
  {
    exchange: "NASDAQ",
    ticker: "NVDA",
    assetId: "nvda",
    fallbackPrice: 156.4,
    interval: "60",
    signal: "open_short",
    strategy: "TV 会员阻力位警报",
    comment: "触及 1 小时反抽阻力带开空",
  },
  {
    exchange: "NASDAQ",
    ticker: "SPCX",
    assetId: "spacex",
    fallbackPrice: 138.6,
    interval: "15",
    signal: "open_long",
    strategy: "SpaceX 突破跟踪",
    comment: "站稳开盘区间上沿跟进做多",
  },
  {
    exchange: "BINANCE",
    ticker: "BTCUSDT",
    assetId: "btc",
    fallbackPrice: 64690,
    interval: "15",
    order_action: "sell",
    market_position: "short",
    prev_market_position: "long",
    order_id: "TV反手#2",
    strategy: "EMA 20/50 顺势策略",
    comment: "Pine 策略触发平多反手做空",
  },
];

function fmtPx(value, digits = 2) {
  if (value == null || !Number.isFinite(Number(value))) return "—";
  return Number(value).toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

function originTag(origin) {
  if (origin === "official-tv") return "TradingView 官方节点";
  if (origin === "local-test") return "本机演练推送";
  return "Webhook 推送";
}

function badgeClass(event) {
  if (event.action === "alert") return "neutral";
  if (event.action === "close") return "close";
  return event.side === "short" ? "short" : "long";
}

export default function TradingViewBoard({
  board,
  execResults,
  onEnqueueWalletSignal,
  onExternalQuotesChange,
  onJumpToChart,
  staticMode = false,
}) {
  const [payload, setPayload] = useState(null);
  const [localEvents, setLocalEvents] = useState([]);
  const [filter, setFilter] = useState("all");
  const [showSetup, setShowSetup] = useState(false);
  const [showPasteBox, setShowPasteBox] = useState(false);
  const [pasteInput, setPasteInput] = useState("");
  const [templateSignal, setTemplateSignal] = useState("open_long");
  const [autoExec, setAutoExec] = useState(false);
  const [defaultLeverage, setDefaultLeverage] = useState(10);
  const [defaultMargin, setDefaultMargin] = useState("200");
  const [copiedKey, setCopiedKey] = useState("");
  const [error, setError] = useState("");
  const [busyDemo, setBusyDemo] = useState(false);
  const [originUrl, setOriginUrl] = useState("");

  const demoIdxRef = useRef(0);
  const processedRef = useRef(new Set());
  const readyRef = useRef(false);
  const autoExecRef = useRef(false);
  const prefsRef = useRef({ defaultLeverage: 10, defaultMargin: 200 });

  useEffect(() => {
    if (typeof window !== "undefined") {
      setOriginUrl(window.location.origin);
    }
    try {
      const savedAuto = localStorage.getItem(AUTO_EXEC_KEY) === "1";
      setAutoExec(savedAuto);
      autoExecRef.current = savedAuto;

      const rawPrefs = localStorage.getItem(EXEC_PREFS_KEY);
      if (rawPrefs) {
        const parsed = JSON.parse(rawPrefs);
        if (Number.isFinite(Number(parsed?.leverage))) {
          const lev = Math.min(100, Math.max(1, Math.round(Number(parsed.leverage))));
          setDefaultLeverage(lev);
          prefsRef.current.defaultLeverage = lev;
        }
        if (Number.isFinite(Number(parsed?.margin)) && Number(parsed.margin) > 0) {
          setDefaultMargin(String(parsed.margin));
          prefsRef.current.defaultMargin = Number(parsed.margin);
        }
      }

      const rawIds = localStorage.getItem(PROCESSED_IDS_KEY);
      if (rawIds) {
        const list = JSON.parse(rawIds);
        if (Array.isArray(list)) processedRef.current = new Set(list.slice(-200));
      }

      const rawLocalEvents = localStorage.getItem(LOCAL_EVENTS_KEY);
      if (rawLocalEvents) {
        const list = JSON.parse(rawLocalEvents);
        if (Array.isArray(list)) setLocalEvents(list.slice(0, 40));
      }
    } catch {
      // ignore corrupted storage
    }
    readyRef.current = true;
  }, []);

  const pushLocalSignal = useCallback((signal) => {
    setLocalEvents((prev) => {
      const next = [signal, ...prev.filter((item) => item.id !== signal.id)].slice(0, 40);
      try {
        localStorage.setItem(LOCAL_EVENTS_KEY, JSON.stringify(next));
      } catch {
        // ignore storage quota
      }
      return next;
    });
  }, []);

  useEffect(() => {
    autoExecRef.current = autoExec;
    if (!readyRef.current) return;
    try {
      localStorage.setItem(AUTO_EXEC_KEY, autoExec ? "1" : "0");
    } catch {
      // ignore storage quota
    }
  }, [autoExec]);

  useEffect(() => {
    const marginNum = Math.max(5, Number(defaultMargin) || 200);
    prefsRef.current = { defaultLeverage, defaultMargin: marginNum };
    if (!readyRef.current) return;
    try {
      localStorage.setItem(EXEC_PREFS_KEY, JSON.stringify({ leverage: defaultLeverage, margin: marginNum }));
    } catch {
      // ignore storage quota
    }
  }, [defaultLeverage, defaultMargin]);

  const rememberProcessed = useCallback((id) => {
    processedRef.current.add(id);
    const trimmed = [...processedRef.current].slice(-200);
    processedRef.current = new Set(trimmed);
    try {
      localStorage.setItem(PROCESSED_IDS_KEY, JSON.stringify(trimmed));
    } catch {
      // ignore storage quota
    }
  }, []);

  const allEvents = useMemo(() => {
    const serverEvents = payload?.events || [];
    const seen = new Set(serverEvents.map((item) => item.id));
    const merged = [...serverEvents];
    for (const item of localEvents) {
      if (!seen.has(item.id)) merged.push(item);
    }
    merged.sort((a, b) => (b.receivedAt || b.signalTime || 0) - (a.receivedAt || a.signalTime || 0));
    return merged.slice(0, 80);
  }, [payload, localEvents]);

  useEffect(() => {
    if (!onExternalQuotesChange) return;
    const map = new Map();
    for (const ev of allEvents) {
      if (!ev.assetId && ev.walletAssetId && Number.isFinite(ev.price) && ev.price > 0 && !map.has(ev.walletAssetId)) {
        map.set(ev.walletAssetId, {
          id: ev.walletAssetId,
          symbol: ev.symbol,
          name: ev.name || ev.symbol,
          price: ev.price,
          actionScore: 0,
          digits: ev.digits ?? 2,
        });
      }
    }
    onExternalQuotesChange([...map.values()]);
  }, [allEvents, onExternalQuotesChange]);

  useEffect(() => {
    if (!readyRef.current || !autoExec || !onEnqueueWalletSignal) return;
    const cutoff = Date.now() - 5 * 60_000;
    for (const ev of [...allEvents].reverse()) {
      if (processedRef.current.has(ev.id)) continue;
      rememberProcessed(ev.id);
      if ((ev.receivedAt || ev.signalTime || 0) < cutoff) continue;
      if (ev.action === "alert") continue;
      onEnqueueWalletSignal(ev, prefsRef.current);
    }
  }, [allEvents, autoExec, onEnqueueWalletSignal, rememberProcessed]);

  const loadSignals = useCallback(async () => {
    if (staticMode) return;
    try {
      const response = await fetch("/api/tradingview", { cache: "no-store" });
      if (!response.ok) throw new Error(`信号接口 ${response.status}`);
      const body = await response.json();
      setPayload(body);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "TradingView 信号台暂时无法连接");
    }
  }, [staticMode]);

  useEffect(() => {
    if (staticMode) return undefined;
    loadSignals();
    const timer = setInterval(loadSignals, 2200);
    return () => clearInterval(timer);
  }, [loadSignals, staticMode]);

  const handleToggleAutoExec = () => {
    const next = !autoExec;
    if (next) {
      for (const ev of allEvents) rememberProcessed(ev.id);
    }
    setAutoExec(next);
  };

  const handleManualPasteSubmit = () => {
    setError("");
    const text = pasteInput.trim();
    if (!text) {
      setError("请先粘贴 TradingView 警报 JSON 或策略文本");
      return;
    }
    const contentType = text.startsWith("{") ? "application/json" : "text/plain";
    const parsed = parseTradingViewWebhook(text, contentType, {
      receivedAt: Date.now(),
      origin: "local-test",
    });
    if (!parsed.ok) {
      setError(parsed.error || "无法识别该警报内容");
      return;
    }
    const card = parsed.signal.assetId
      ? (board?.cards || []).find((c) => c.id === parsed.signal.assetId)
      : null;
    if ((parsed.signal.price == null || !Number.isFinite(parsed.signal.price)) && card?.price != null) {
      parsed.signal.price = Number(card.price);
    }
    pushLocalSignal(parsed.signal);
    setPasteInput("");
    setShowPasteBox(false);
  };

  const handleSendDemo = async () => {
    setBusyDemo(true);
    setError("");
    const preset = DEMO_PRESETS[demoIdxRef.current % DEMO_PRESETS.length];
    demoIdxRef.current += 1;
    const card = (board?.cards || []).find((c) => c.id === preset.assetId);
    const livePx = card?.price != null ? Number(card.price) : preset.fallbackPrice;
    const marginNum = Math.max(5, Number(defaultMargin) || 200);

    const sampleBody = {
      ...preset,
      price: livePx,
      leverage: defaultLeverage,
      margin: marginNum,
      timenow: new Date().toISOString(),
      local_test: true,
    };
    delete sampleBody.assetId;
    delete sampleBody.fallbackPrice;

    if (staticMode) {
      const parsed = parseTradingViewWebhook(sampleBody, "application/json", {
        receivedAt: Date.now(),
        origin: "local-test",
      });
      if (parsed.ok) {
        pushLocalSignal(parsed.signal);
      } else {
        setError(parsed.error || "演练推送失败");
      }
      setBusyDemo(false);
      return;
    }

    try {
      const res = await fetch("/api/tradingview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(sampleBody),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.ok) {
        await loadSignals();
      } else {
        const fallback = parseTradingViewWebhook(sampleBody, "application/json", {
          receivedAt: Date.now(),
          origin: "local-test",
        });
        if (fallback.ok) {
          pushLocalSignal(fallback.signal);
        } else {
          setError(data?.error || fallback.error || "演练推送失败");
        }
      }
    } catch {
      const fallback = parseTradingViewWebhook(sampleBody, "application/json", {
        receivedAt: Date.now(),
        origin: "local-test",
      });
      if (fallback.ok) {
        pushLocalSignal(fallback.signal);
      }
    } finally {
      setBusyDemo(false);
    }
  };

  const copyText = async (key, text) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((curr) => (curr === key ? "" : curr)), 1800);
    } catch {
      setCopiedKey("");
    }
  };

  const webhookUrl = staticMode
    ? "https://你的服务端域名/api/tradingview"
    : originUrl
      ? `${originUrl}/api/tradingview`
      : "/api/tradingview";
  const isLoopback = originUrl.includes("127.0.0.1") || originUrl.includes("localhost");
  const status = payload?.status;
  const marginNum = Math.max(5, Number(defaultMargin) || 200);

  const alertTemplate = useMemo(
    () =>
      buildTvAlertJsonTemplate({
        signal: templateSignal,
        leverage: defaultLeverage,
        margin: marginNum,
        secretConfigured: Boolean(status?.secretConfigured),
      }),
    [templateSignal, defaultLeverage, marginNum, status?.secretConfigured],
  );

  const pineAlertTemplate = useMemo(
    () =>
      buildTvPineStrategyAlertJson({
        leverage: defaultLeverage,
        margin: marginNum,
      }),
    [defaultLeverage, marginNum],
  );

  const pineScriptCode = useMemo(() => buildTvPineScriptExample(), []);

  const filteredRows = useMemo(() => {
    if (filter === "entry") return allEvents.filter((e) => e.action === "open" || e.action === "reverse");
    if (filter === "close") return allEvents.filter((e) => e.action === "close");
    if (filter === "alert") return allEvents.filter((e) => e.action === "alert");
    return allEvents;
  }, [allEvents, filter]);

  const entryCount = allEvents.filter((e) => e.action === "open" || e.action === "reverse").length;
  const closeCount = allEvents.filter((e) => e.action === "close").length;
  const alertCount = allEvents.filter((e) => e.action === "alert").length;

  return (
    <section className="tv-board" aria-label="TradingView 官方 Webhook 信号台">
      <div className="tv-head">
        <div>
          <div className="tv-title-row">
            <h2>TradingView 官方 Webhook 信号台</h2>
            <span className="pro-badge">付费会员专属通道 · Pine v6 策略兼容</span>
          </div>
          <p className="muted">
            接收你在 TradingView 会员端设置的实时价格警报、专属指标与 Pine 策略单，按上海时间即时播报，并可直接驱动下方模拟合约钱包自动开多、开空、反手或平仓。
          </p>
        </div>

        <div className="tv-tools">
          <button
            type="button"
            className={`chip-btn tv-auto-btn${autoExec ? " on" : ""}`}
            aria-pressed={autoExec}
            onClick={handleToggleAutoExec}
          >
            {autoExec ? "已联动模拟盘自动下单" : "联动模拟盘自动下单"}
          </button>
          <button
            type="button"
            className="chip-btn"
            disabled={busyDemo}
            onClick={handleSendDemo}
          >
            {busyDemo ? "推送中…" : "演练推送一条信号"}
          </button>
          <button
            type="button"
            className={`chip-btn${showPasteBox ? " on" : ""}`}
            onClick={() => setShowPasteBox((v) => !v)}
          >
            {showPasteBox ? "收起手动粘贴" : "粘贴警报实测"}
          </button>
          <button
            type="button"
            className={`chip-btn${showSetup ? " on" : ""}`}
            onClick={() => setShowSetup((v) => !v)}
          >
            {showSetup ? "收起接入指南与模板" : "接入指南与模板"}
          </button>
        </div>
      </div>

      <div className="tv-status-bar">
        <span className={`tv-dot${staticMode || payload ? " on" : ""}`} />
        <span>
          {staticMode
            ? "GitHack 纯网页直连已就绪（支持演练与粘贴警报 JSON 联动模拟盘；云端自动 Webhook 需 Node 服务端地址）"
            : status?.authMode === "secret"
              ? "Webhook 密钥鉴权已启用（TV_WEBHOOK_SECRET）"
              : status?.authMode === "locked"
                ? "线上待绑定 TV_WEBHOOK_SECRET 密钥"
                : "本机联调就绪（上线公网请设置 TV_WEBHOOK_SECRET）"}
        </span>
        <span>开仓/反手 {entryCount} · 平仓 {closeCount} · 预警 {alertCount}</span>
        <span className="tv-default-inline">
          默认执行参数：
          <label>
            杠杆
            <input
              type="number"
              min="1"
              max="100"
              className="tv-mini-input"
              aria-label="TradingView 默认杠杆"
              value={defaultLeverage}
              onChange={(e) => setDefaultLeverage(Math.min(100, Math.max(1, Math.round(Number(e.target.value) || 1))))}
            />
            x
          </label>
          <label>
            保证金
            <input
              type="number"
              min="5"
              step="10"
              className="tv-mini-input tv-margin-input"
              aria-label="TradingView 默认保证金"
              value={defaultMargin}
              onChange={(e) => setDefaultMargin(e.target.value)}
            />
            USDT
          </label>
        </span>
      </div>

      {showPasteBox ? (
        <div className="tv-paste-box">
          <textarea
            className="tv-paste-area"
            rows={3}
            placeholder='粘贴 TradingView 警报 JSON（例如 {"ticker":"BTCUSDT","signal":"open_long","price":64800,"leverage":20,"margin":300}）或纯文本信号'
            value={pasteInput}
            onChange={(e) => setPasteInput(e.target.value)}
          />
          <div className="tv-inline-btns">
            <button type="button" className="chip-btn on" onClick={handleManualPasteSubmit}>
              立即解析并推送到信号流
            </button>
            <button type="button" className="chip-btn" onClick={() => setPasteInput(alertTemplate)}>
              填入示例 JSON
            </button>
          </div>
        </div>
      ) : null}

      {showSetup ? (
        <div className="tv-setup-drawer">
          <div className="tv-setup-card">
            <div className="tv-card-head">
              <b>1. 填写 TradingView Webhook URL</b>
              <button type="button" className="chip-btn" onClick={() => copyText("url", webhookUrl)}>
                {copiedKey === "url" ? "已复制地址" : "复制 Webhook 地址"}
              </button>
            </div>
            <code className="tv-url-code">{webhookUrl}</code>
            <p className="note">
              在 TradingView 创建警报 → 切到「Notifications（通知）」→ 勾选「Webhook URL」粘贴上方地址。注意：TradingView 账号须开启双重验证（2FA），且官方服务器仅向公网 HTTPS 443 或 HTTP 80 端口推送
              {staticMode
                ? "（当前为 GitHack 静态网页模式，静态 CDN 不接收外部 POST；若需自动接收云端推送请将仓库部署到 Vercel / 云服务器，平时可直接用「粘贴警报实测」验证消息）"
                : isLoopback
                  ? "（当前为本机回环地址，部署到线上域名或使用 Cloudflare Tunnel 后即可接收 TradingView 云端实盘推送）"
                  : ""}。
            </p>
          </div>

          <div className="tv-setup-card">
            <div className="tv-card-head">
              <b>2. 普通价格 / 指标警报消息 JSON</b>
              <div className="tv-inline-btns">
                <select
                  className="sim-input"
                  aria-label="模板信号方向"
                  value={templateSignal}
                  onChange={(e) => setTemplateSignal(e.target.value)}
                >
                  <option value="open_long">开多 (open_long)</option>
                  <option value="open_short">开空 (open_short)</option>
                  <option value="close">平仓 (close)</option>
                  <option value="alert">仅预警 (alert)</option>
                </select>
                <button type="button" className="chip-btn on" onClick={() => copyText("alert", alertTemplate)}>
                  {copiedKey === "alert" ? "已复制 JSON" : "复制警报 JSON"}
                </button>
              </div>
            </div>
            <pre className="tv-code-block">{alertTemplate}</pre>
          </div>

          <div className="tv-setup-card">
            <div className="tv-card-head">
              <b>3. Pine Script v6 策略自动跟单（开多/反手/平仓全自动）</b>
              <div className="tv-inline-btns">
                <button type="button" className="chip-btn on" onClick={() => copyText("pineJson", pineAlertTemplate)}>
                  {copiedKey === "pineJson" ? "已复制策略 JSON" : "复制策略警报 JSON"}
                </button>
                <button type="button" className="chip-btn" onClick={() => copyText("pineCode", pineScriptCode)}>
                  {copiedKey === "pineCode" ? "已复制 Pine 代码" : "复制 Pine v6 示例脚本"}
                </button>
              </div>
            </div>
            <pre className="tv-code-block">{pineAlertTemplate}</pre>
          </div>
        </div>
      ) : null}

      <div className="tv-filter-row">
        <div className="tv-tools">
          {FILTERS.map((item) => (
            <button
              key={item.key}
              type="button"
              className={`chip-btn${filter === item.key ? " on" : ""}`}
              onClick={() => setFilter(item.key)}
            >
              {item.label}
            </button>
          ))}
        </div>
        <span className="muted tv-hint">
          警报 JSON 中自带 leverage / margin 时优先按警报参数执行，未带时按上方默认参数执行。
        </span>
      </div>

      {error ? <p className="tv-error">{error}</p> : null}

      <div className="tv-list" aria-live="polite">
        {filteredRows.length === 0 ? (
          <p className="tv-empty">
            还没有收到该分类下的 TradingView 信号。你可以点右上角「演练推送一条信号」立刻验证播报与模拟盘自动开平仓，或展开「接入指南与模板」把 Webhook 填进你的 TradingView 会员警报。
          </p>
        ) : (
          filteredRows.map((event) => {
            const execInfo = execResults?.[event.id] || null;
            const toneClass = badgeClass(event);
            return (
              <article key={event.id} className={`tv-row ${toneClass} ${event.action}`}>
                <div className="tv-time">
                  <b>{event.clock}</b>
                  <span>上海</span>
                </div>

                <div className={`tv-badge ${toneClass}`}>{event.label}</div>

                <div className="tv-main">
                  <div className="tv-row-title">
                    <b>{event.symbol}</b>
                    {event.name && event.name !== event.symbol ? <span>{event.name}</span> : null}
                    {event.price != null ? <span>@ {fmtPx(event.price, event.digits)}</span> : null}
                    <span className="tv-pill">{event.interval}</span>
                    <span className="muted">{originTag(event.origin)}</span>
                  </div>

                  <p className="tv-detail">
                    {event.strategy ? `策略/警报：${event.strategy}` : "TradingView 实时推送"}
                    {event.comment ? ` · ${event.comment}` : ""}
                    {event.orderId ? ` · 订单 ${event.orderId}` : ""}
                    {event.leverage ? ` · 指定 ${event.leverage}x` : ""}
                    {event.margin ? ` · 保证金 ${event.margin} USDT` : ""}
                    {event.stopLoss ? ` · SL ${fmtPx(event.stopLoss, event.digits)}` : ""}
                    {event.takeProfit ? ` · TP ${fmtPx(event.takeProfit, event.digits)}` : ""}
                  </p>

                  {execInfo ? (
                    <p className={`tv-exec-note ${execInfo.ok ? "up" : "down"}`}>
                      {execInfo.ok
                        ? `模拟盘已执行：${execInfo.summary}`
                        : `模拟盘未成交：${execInfo.error || "余额或参数不足"}`}
                    </p>
                  ) : null}
                </div>

                <div className="tv-row-actions">
                  {event.action !== "alert" && !execInfo?.executed && onEnqueueWalletSignal ? (
                    <button
                      type="button"
                      className="chip-btn"
                      onClick={() => {
                        rememberProcessed(event.id);
                        onEnqueueWalletSignal(event, prefsRef.current);
                      }}
                    >
                      按信号下单
                    </button>
                  ) : null}
                  {event.assetId && onJumpToChart ? (
                    <button
                      type="button"
                      className="chip-btn"
                      onClick={() => onJumpToChart(event.assetId, event.horizon)}
                    >
                      看 K 线
                    </button>
                  ) : null}
                </div>
              </article>
            );
          })
        )}
      </div>
    </section>
  );
}
