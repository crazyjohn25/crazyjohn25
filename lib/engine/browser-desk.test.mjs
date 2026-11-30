import assert from "node:assert/strict";
import test from "node:test";
import { createBrowserDeskAdapter, patchBarsWithLiveQuote, unpackTupleBars } from "./browser-desk.mjs";
import { ASSETS } from "./universe.mjs";

function makeSyntheticTuples(startT, stepSec, count, basePx = 100) {
  const rows = [];
  let px = basePx;
  for (let i = 0; i < count; i += 1) {
    const t = startT + i * stepSec;
    const o = px;
    const c = Number((px * (1 + Math.sin(i / 9) * 0.006 + 0.0012)).toFixed(4));
    const h = Number((Math.max(o, c) * 1.004).toFixed(4));
    const l = Number((Math.min(o, c) * 0.996).toFixed(4));
    rows.push([t, o, h, l, c, 10000 + i * 50]);
    px = c;
  }
  return rows;
}

test("unpackTupleBars and patchBarsWithLiveQuote preserve closed bars and patch live price", () => {
  const tuples = makeSyntheticTuples(1_760_000_000, 3600, 12, 62000);
  const bars = unpackTupleBars(tuples);
  assert.equal(bars.length, 12);
  const nextNow = bars[bars.length - 1].t + 3700;
  const patched = patchBarsWithLiveQuote(bars, "1h", "crypto", { close: 65123.5 }, nextNow);
  assert.equal(patched.length, 13);
  assert.equal(patched[patched.length - 1].c, 65123.5);
});

test("createBrowserDeskAdapter computes full 8-asset board and multi-horizon synthesis offline from snapshot", async () => {
  const nowSec = Math.trunc(Date.now() / 1000);
  const bars = {};
  for (const asset of ASSETS) {
    const base = asset.id === "btc" ? 64000 : asset.id === "spacex" ? 136 : 180;
    bars[asset.id] = {
      "5m": makeSyntheticTuples(nowSec - 280 * 300, 300, 280, base),
      "15m": makeSyntheticTuples(nowSec - 280 * 900, 900, 280, base),
      "1h": makeSyntheticTuples(nowSec - 280 * 3600, 3600, 280, base),
      "4h": makeSyntheticTuples(nowSec - 280 * 14400, 14400, 280, base),
      "1d": makeSyntheticTuples(nowSec - 520 * 86400, 86400, 520, base),
      "1w": makeSyntheticTuples(nowSec - 240 * 604800, 604800, 240, base),
    };
  }

  const adapter = createBrowserDeskAdapter({
    initialSnapshot: {
      generatedAt: nowSec,
      bars,
      macro: [[], []],
      earnings: {},
      flows: [{ t: nowSec - 86400, date: "2026-11-29", total_musd: 185 }],
      funding: { "BTC-USDT-SWAP": 0.0001 },
      news: { btc: [{ title: "BTC Institutional Update", link: "https://example.com", source: "Example", t: nowSec - 600 }] },
    },
    enableNetwork: false,
  });

  const board = await adapter.getBoard({ fastOnly: true });
  assert.equal(board.cards.length, 8);
  for (const card of board.cards) {
    assert.equal(card.error, null, `expected no error on ${card.id}, got ${card.error}`);
    assert.equal(typeof card.action_score, "number");
    assert.equal(typeof card.price, "number");
  }

  const spcxView = await adapter.getAsset("spacex", "4h", { fastOnly: true });
  assert.equal(spcxView.id, "spacex");
  assert.equal(spcxView.score.ok, true);
  assert.equal(spcxView.horizon_plans.length, 3);
  assert.equal(typeof spcxView.synthesis?.headline, "string");
  assert.ok(spcxView.candles.length > 50);
});
