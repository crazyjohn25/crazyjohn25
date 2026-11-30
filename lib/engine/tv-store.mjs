import { createHash, timingSafeEqual } from "node:crypto";
import { TRADINGVIEW_WEBHOOK_IPS } from "./tv-webhook.mjs";

const STORE_KEY = "__tvWebhookStore";
const MAX_EVENTS = 80;
const DEDUPE_WINDOW_MS = 3000;

function sha256Bytes(text) {
  return createHash("sha256").update(String(text), "utf8").digest();
}

export function verifyTvSecret(provided, expected) {
  if (typeof provided !== "string" || typeof expected !== "string") return false;
  const cleanExpected = expected.trim();
  const cleanProvided = provided.trim();
  if (!cleanExpected || !cleanProvided) return false;
  return timingSafeEqual(sha256Bytes(cleanProvided), sha256Bytes(cleanExpected));
}

function isLoopbackOrigin(originHeader) {
  if (!originHeader) return true;
  try {
    const parsed = new URL(originHeader);
    return parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "[::1]";
  } catch {
    return false;
  }
}

export function authorizeTvPost({
  bodySecret = "",
  headerSecret = "",
  envSecret = "",
  nodeEnv = "development",
  originHeader = "",
  secFetchSite = "",
} = {}) {
  const configured = typeof envSecret === "string" && envSecret.trim().length > 0;
  if (configured) {
    const candidate = typeof bodySecret === "string" && bodySecret.trim()
      ? bodySecret
      : typeof headerSecret === "string"
        ? headerSecret
        : "";
    if (verifyTvSecret(candidate, envSecret)) {
      return { ok: true, mode: "secret" };
    }
    return {
      ok: false,
      status: 401,
      error: "Webhook 密钥校验未通过，请确认警报 JSON 中的 secret 与环境变量 TV_WEBHOOK_SECRET 一致",
    };
  }

  if (nodeEnv === "production") {
    return {
      ok: false,
      status: 503,
      error: "线上环境尚未设置 TV_WEBHOOK_SECRET，请在密钥设置中添加后再从 TradingView 推送",
    };
  }

  if (secFetchSite === "cross-site" || !isLoopbackOrigin(originHeader)) {
    return {
      ok: false,
      status: 403,
      error: "未设置 TV_WEBHOOK_SECRET 时仅允许本机回环调试推送",
    };
  }

  return { ok: true, mode: "dev-local" };
}

export function detectTvOrigin(forwardedFor = "", isLocalTest = false) {
  if (isLocalTest) return "local-test";
  const firstIp = String(forwardedFor || "")
    .split(",")[0]
    .trim()
    .replace(/^::ffff:/, "");
  if (TRADINGVIEW_WEBHOOK_IPS.includes(firstIp)) return "official-tv";
  return "webhook";
}

function createStore() {
  return {
    events: [],
    recentKeys: new Map(),
    totalReceived: 0,
    lastSignalAt: 0,
  };
}

export function getTvSignalStore() {
  if (!globalThis[STORE_KEY]) {
    globalThis[STORE_KEY] = createStore();
  }
  return globalThis[STORE_KEY];
}

export function recordTvSignal(signal, store = getTvSignalStore()) {
  const now = signal.receivedAt || Date.now();
  for (const [key, ts] of store.recentKeys.entries()) {
    if (now - ts > DEDUPE_WINDOW_MS) store.recentKeys.delete(key);
  }

  if (signal.dedupeKey && store.recentKeys.has(signal.dedupeKey)) {
    const existing = store.events.find((item) => item.dedupeKey === signal.dedupeKey);
    return { duplicate: true, signal: existing || signal };
  }

  if (signal.dedupeKey) {
    store.recentKeys.set(signal.dedupeKey, now);
  }

  store.events.unshift(signal);
  if (store.events.length > MAX_EVENTS) {
    store.events.length = MAX_EVENTS;
  }
  store.totalReceived += 1;
  store.lastSignalAt = Math.max(store.lastSignalAt, signal.signalTime || now);
  return { duplicate: false, signal };
}
