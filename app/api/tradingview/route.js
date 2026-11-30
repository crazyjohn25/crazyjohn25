import {
  authorizeTvPost,
  detectTvOrigin,
  getTvSignalStore,
  recordTvSignal,
} from "../../../lib/engine/tv-store.mjs";
import {
  TRADINGVIEW_WEBHOOK_IPS,
  parseTradingViewWebhook,
} from "../../../lib/engine/tv-webhook.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" };

export function GET() {
  const store = getTvSignalStore();
  const secretConfigured = Boolean(process.env.TV_WEBHOOK_SECRET && process.env.TV_WEBHOOK_SECRET.trim());
  const authMode = secretConfigured
    ? "secret"
    : process.env.NODE_ENV === "production"
      ? "locked"
      : "dev-local";

  return Response.json(
    {
      ok: true,
      events: store.events,
      status: {
        secretConfigured,
        authMode,
        officialIps: TRADINGVIEW_WEBHOOK_IPS,
        totalReceived: store.totalReceived,
        lastSignalAt: store.lastSignalAt,
      },
    },
    { headers: NO_STORE },
  );
}

export async function POST(request) {
  const contentLength = Number(request.headers.get("content-length") || 0);
  if (contentLength > 16_384) {
    return Response.json({ ok: false, error: "Webhook 消息体超过 16KB 限制" }, { status: 413, headers: NO_STORE });
  }

  let rawText = "";
  try {
    rawText = await request.text();
  } catch {
    return Response.json({ ok: false, error: "读取请求体失败" }, { status: 400, headers: NO_STORE });
  }

  if (rawText.length > 16_384) {
    return Response.json({ ok: false, error: "Webhook 消息体超过 16KB 限制" }, { status: 413, headers: NO_STORE });
  }

  let bodySecret = "";
  let isLocalTest = false;
  if (rawText.trim().startsWith("{")) {
    try {
      const peek = JSON.parse(rawText);
      if (peek && typeof peek === "object" && !Array.isArray(peek)) {
        bodySecret = typeof peek.secret === "string"
          ? peek.secret
          : typeof peek.passphrase === "string"
            ? peek.passphrase
            : "";
        isLocalTest = peek.local_test === true;
      }
    } catch {
      return Response.json(
        { ok: false, error: "Webhook JSON 格式不合法，请检查引号与大括号" },
        { status: 400, headers: NO_STORE },
      );
    }
  }

  const auth = authorizeTvPost({
    bodySecret,
    headerSecret: request.headers.get("x-tv-webhook-secret") || "",
    envSecret: process.env.TV_WEBHOOK_SECRET || "",
    nodeEnv: process.env.NODE_ENV || "development",
    originHeader: request.headers.get("origin") || "",
    secFetchSite: request.headers.get("sec-fetch-site") || "",
  });

  if (!auth.ok) {
    return Response.json({ ok: false, error: auth.error }, { status: auth.status, headers: NO_STORE });
  }

  const forwarded = request.headers.get("x-forwarded-for") || request.headers.get("x-real-ip") || "";
  const origin = detectTvOrigin(forwarded, isLocalTest && auth.mode === "dev-local");
  const parsed = parseTradingViewWebhook(rawText, request.headers.get("content-type") || "", {
    receivedAt: Date.now(),
    origin,
  });

  if (!parsed.ok) {
    return Response.json({ ok: false, error: parsed.error }, { status: 400, headers: NO_STORE });
  }

  const saved = recordTvSignal(parsed.signal);
  return Response.json(
    {
      ok: true,
      duplicate: saved.duplicate,
      signal: saved.signal,
    },
    { headers: NO_STORE },
  );
}
