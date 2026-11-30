import assert from "node:assert/strict";
import test from "node:test";

import { createWallet } from "./sim-wallet.mjs";
import { authorizeTvPost, recordTvSignal, verifyTvSecret } from "./tv-store.mjs";
import {
  buildTvAlertJsonTemplate,
  buildTvPineStrategyAlertJson,
  classifyTvAction,
  executeTvSignalOnWallet,
  normalizeTvInterval,
  parseTradingViewWebhook,
  resolveTvSymbol,
} from "./tv-webhook.mjs";

test("resolves TradingView tickers into desk assets and preserves custom external symbols", () => {
  assert.equal(resolveTvSymbol("BINANCE:BTCUSDT.P").assetId, "btc");
  assert.equal(resolveTvSymbol("HYPERLIQUID:HYPEUSDC").assetId, "hype");
  assert.equal(resolveTvSymbol("NASDAQ:SPCX").assetId, "spacex");
  assert.equal(resolveTvSymbol("NASDAQ:SOXX").assetId, "sox");
  assert.equal(resolveTvSymbol("NQ1!", "CME_MINI").assetId, "nasdaq");

  const external = resolveTvSymbol("BINANCE:SOLUSDT");
  assert.equal(external.assetId, null);
  assert.equal(external.walletAssetId, "tv:SOLUSDT");
  assert.equal(external.symbol, "SOLUSDT");

  assert.deepEqual(normalizeTvInterval("15"), { raw: "15", label: "15分", horizon: "15m" });
  assert.deepEqual(normalizeTvInterval("240"), { raw: "240", label: "4小时", horizon: "4h" });
  assert.deepEqual(normalizeTvInterval("D"), { raw: "D", label: "日线", horizon: "1d" });
});

test("classifies Pine Script strategy transitions and strips webhook secrets", () => {
  assert.equal(classifyTvAction({ order_action: "buy", market_position: "long", prev_market_position: "flat" }).label, "开多");
  assert.equal(classifyTvAction({ order_action: "sell", market_position: "short", prev_market_position: "long" }).label, "反手做空");
  assert.equal(classifyTvAction({ order_action: "sell", market_position: "flat", prev_market_position: "long" }).label, "平多");
  assert.equal(classifyTvAction({ order_action: "buy", market_position: "flat", prev_market_position: "short" }).label, "平空");

  const parsed = parseTradingViewWebhook(JSON.stringify({
    secret: "my-super-secret",
    exchange: "NASDAQ",
    ticker: "NVDA",
    interval: "60",
    order_action: "buy",
    market_position: "long",
    prev_market_position: "short",
    price: "158.45",
    contracts: "12",
    order_id: "TV多单",
    comment: "EMA20上穿EMA50",
    leverage: 20,
    margin: 250,
    strategy: "双均线趋势",
    timenow: "2026-11-30T03:05:12Z",
  }), "application/json", { receivedAt: 1796007912000, origin: "official-tv" });

  assert.equal(parsed.ok, true);
  assert.equal("secret" in parsed.signal, false);
  assert.equal(parsed.signal.assetId, "nvda");
  assert.equal(parsed.signal.horizon, "1h");
  assert.equal(parsed.signal.action, "reverse");
  assert.equal(parsed.signal.side, "long");
  assert.equal(parsed.signal.label, "反手做多");
  assert.equal(parsed.signal.clock, "11:05:12");
  assert.equal(parsed.signal.price, 158.45);
  assert.equal(parsed.signal.leverage, 20);
  assert.equal(parsed.signal.margin, 250);
  assert.equal(parsed.signal.origin, "official-tv");
});

test("parses plain-text alerts and rejects unexpanded TradingView placeholders", () => {
  const textAlert = parseTradingViewWebhook("NASDAQ:SPCX 15m 突破关键阻力开多 @ 141.80", "text/plain", {
    receivedAt: 1796007912000,
  });
  assert.equal(textAlert.ok, true);
  assert.equal(textAlert.signal.assetId, "spacex");
  assert.equal(textAlert.signal.horizon, "15m");
  assert.equal(textAlert.signal.label, "开多");
  assert.equal(textAlert.signal.price, 141.8);

  const unexpanded = parseTradingViewWebhook(buildTvAlertJsonTemplate(), "application/json");
  assert.equal(unexpanded.ok, false);
  assert.match(unexpanded.error, /占位符/);
  assert.ok(buildTvPineStrategyAlertJson().includes("{{strategy.market_position}}"));
});

test("verifies secrets in constant time, locks production without secret, and dedupes retries", () => {
  assert.equal(verifyTvSecret("alpha-99", "alpha-99"), true);
  assert.equal(verifyTvSecret("alpha-98", "alpha-99"), false);
  assert.equal(verifyTvSecret("", "alpha-99"), false);

  assert.equal(authorizeTvPost({ envSecret: "", nodeEnv: "production" }).ok, false);
  assert.equal(authorizeTvPost({ envSecret: "", nodeEnv: "production" }).status, 503);
  assert.equal(authorizeTvPost({ envSecret: "s3cr3t", bodySecret: "wrong", nodeEnv: "production" }).status, 401);
  assert.equal(authorizeTvPost({ envSecret: "s3cr3t", bodySecret: "s3cr3t", nodeEnv: "production" }).ok, true);
  assert.equal(authorizeTvPost({ envSecret: "", nodeEnv: "development", originHeader: "https://evil.example" }).status, 403);
  assert.equal(authorizeTvPost({ envSecret: "", nodeEnv: "development", originHeader: "http://127.0.0.1:8766" }).ok, true);

  const store = { events: [], recentKeys: new Map(), totalReceived: 0, lastSignalAt: 0 };
  const sample = parseTradingViewWebhook({ ticker: "BTCUSDT", signal: "open_long", price: 65000 }, "application/json", {
    receivedAt: 1000,
  }).signal;
  assert.equal(recordTvSignal(sample, store).duplicate, false);
  assert.equal(recordTvSignal({ ...sample, receivedAt: 2000 }, store).duplicate, true);
  assert.equal(store.events.length, 1);
});

test("executes open, Pine reversal, close, and alert-only signals against the simulated Binance wallet", () => {
  let wallet = createWallet(2000, 1);
  const quotes = [{ id: "btc", symbol: "BTCUSDT", name: "比特币", price: 64000 }];

  const openShort = parseTradingViewWebhook({
    ticker: "BINANCE:BTCUSDT",
    signal: "open_short",
    price: 64000,
    leverage: 20,
    margin: 100,
  }).signal;
  const r1 = executeTvSignalOnWallet(wallet, openShort, quotes, { defaultLeverage: 10, defaultMargin: 150 }, 10);
  assert.equal(r1.ok, true);
  assert.equal(r1.executed, true);
  assert.equal(r1.wallet.positions.length, 1);
  assert.equal(r1.wallet.positions[0].side, "short");
  assert.equal(r1.wallet.positions[0].source, "tv");
  wallet = r1.wallet;

  const reverseLong = parseTradingViewWebhook({
    ticker: "BINANCE:BTCUSDT",
    order_action: "buy",
    market_position: "long",
    prev_market_position: "short",
    price: 63500,
    leverage: 10,
    margin: 200,
  }).signal;
  const r2 = executeTvSignalOnWallet(wallet, reverseLong, quotes, {}, 20);
  assert.equal(r2.ok, true);
  assert.equal(r2.wallet.positions.length, 1);
  assert.equal(r2.wallet.positions[0].side, "long");
  assert.ok(r2.wallet.realized > 0);
  wallet = r2.wallet;

  const alertOnly = parseTradingViewWebhook({
    ticker: "BINANCE:BTCUSDT",
    signal: "alert",
    price: 63600,
    comment: "触及布林上轨",
  }).signal;
  const r3 = executeTvSignalOnWallet(wallet, alertOnly, quotes, {}, 30);
  assert.equal(r3.ok, true);
  assert.equal(r3.executed, false);
  assert.equal(r3.wallet.positions.length, 1);

  const closeLong = parseTradingViewWebhook({
    ticker: "BINANCE:BTCUSDT",
    order_action: "sell",
    market_position: "flat",
    prev_market_position: "long",
    price: 64200,
  }).signal;
  const r4 = executeTvSignalOnWallet(wallet, closeLong, quotes, {}, 40);
  assert.equal(r4.ok, true);
  assert.equal(r4.executed, true);
  assert.equal(r4.wallet.positions.length, 0);
});
