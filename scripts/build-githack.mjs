import { copyFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";
import {
  collectNews,
  fastFallbackCalendar,
  fetchEarnings,
  fetchEtfFlows,
  fetchMacroCalendar,
  fundingRate,
} from "../lib/engine/datasources.mjs";
import { loadBars } from "../lib/engine/service.mjs";
import { ASSETS, MACRO_NEWS } from "../lib/engine/universe.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const OUT_DIR = path.join(ROOT, "githack");

function roundNum(value, digits = 4) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  const f = 10 ** digits;
  return Math.round((n + Number.EPSILON) * f) / f;
}

function packTupleBars(bars, digits = 4, maxLen = 320) {
  return (bars || []).slice(-maxLen).map((bar) => [
    Math.trunc(Number(bar.t)),
    roundNum(bar.o, digits),
    roundNum(bar.h, digits),
    roundNum(bar.l, digits),
    roundNum(bar.c, digits),
    Math.round(Number(bar.v || 0)),
  ]);
}

async function buildSnapshot() {
  console.log("[build-githack] Pulling multi-timeframe bars & macro context...");
  const bars = {};

  for (const asset of ASSETS) {
    const horizons = ["5m", "15m", "1h", "4h", "1d", "1w"];
    bars[asset.id] = {};
    const digits = Math.max(asset.digits ?? 2, 4);

    await Promise.all(
      horizons.map(async (h) => {
        try {
          const rows = await loadBars(asset, h);
          const keep = h === "1d" ? 520 : 320;
          bars[asset.id][h] = packTupleBars(rows, digits, keep);
        } catch (err) {
          console.warn(`[build-githack] Warn bars ${asset.id}:${h}:`, err.message);
          bars[asset.id][h] = [];
        }
      }),
    );
  }

  let macro;
  try {
    macro = await fetchMacroCalendar();
  } catch {
    macro = fastFallbackCalendar();
  }

  const earnings = {};
  await Promise.all(
    ASSETS.filter((a) => a.earnings_symbol).map(async (asset) => {
      try {
        const row = await fetchEarnings(asset.earnings_symbol);
        if (row) earnings[asset.id] = { ...row, affects: asset.earnings_affects || [asset.id] };
      } catch {
        // optional
      }
    }),
  );

  let flows = [];
  try {
    flows = (await fetchEtfFlows()).slice(-20);
  } catch {
    flows = [];
  }

  const funding = {};
  await Promise.all(
    ["BTC-USDT-SWAP", "HYPE-USDT-SWAP"].map(async (inst) => {
      try {
        const rate = await fundingRate(inst);
        if (rate != null) funding[inst] = rate;
      } catch {
        // optional
      }
    }),
  );

  const news = {};
  await Promise.all(
    ASSETS.map(async (asset) => {
      try {
        const [items] = await collectNews([...(asset.news || []), MACRO_NEWS[0]], 10);
        news[asset.id] = items;
      } catch {
        news[asset.id] = [];
      }
    }),
  );

  return {
    generatedAt: Math.trunc(Date.now() / 1000),
    bars,
    macro,
    earnings,
    flows,
    funding,
    news,
  };
}

function buildHtml() {
  return `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <title>核对台 Pro · 多周期市场分析与模拟交易终端</title>
    <meta name="description" content="将 19 项多周期指标、美联储/CPI/财报时间窗与机构资金流交叉核对，支持全页 K 线、100x 模拟合约钱包与 TradingView 信号演练。" />
    <link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' rx='14' fill='%230d121a'/%3E%3Cpath d='M14 44 L26 30 L36 37 L50 18' stroke='%2333d17a' stroke-width='6' fill='none' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E" />
    <link rel="stylesheet" href="./styles.css" />
  </head>
  <body>
    <div id="root">
      <div class="desk-shell" style="padding: 32px 24px; color: #9aa7bd;">
        正在加载核对台 Pro 实时行情与多周期量化引擎…
      </div>
    </div>
    <script src="./desk.bundle.js" defer></script>
  </body>
</html>
`;
}

async function main() {
  await mkdir(OUT_DIR, { recursive: true });

  const snapshot = await buildSnapshot();
  const snapshotPath = path.join(OUT_DIR, "snapshot.json");
  await writeFile(snapshotPath, JSON.stringify(snapshot));

  console.log("[build-githack] Bundling React client with esbuild...");
  await esbuild.build({
    entryPoints: [path.join(ROOT, "app", "githack-entry.js")],
    bundle: true,
    minify: true,
    format: "iife",
    target: ["es2020"],
    loader: { ".js": "jsx", ".mjs": "js" },
    jsx: "automatic",
    define: {
      "process.env.NODE_ENV": '"production"',
    },
    outfile: path.join(OUT_DIR, "desk.bundle.js"),
  });

  await copyFile(
    path.join(ROOT, "marketdesk", "static", "styles.css"),
    path.join(OUT_DIR, "styles.css"),
  );
  await writeFile(path.join(OUT_DIR, "index.html"), buildHtml());

  console.log("[build-githack] Done -> githack/index.html");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
