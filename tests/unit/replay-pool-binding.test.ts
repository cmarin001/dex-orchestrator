import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { replayStrategy, type ReplayPoint } from "../../src/learning/replay.js";
import { signal } from "../../src/strategies/strategy.js";

test("a different pool cannot supply entry or exit evidence for the same token", () => {
  const strategy = signal("fixture", z.object({}), ctx => ctx.current.at === 1000, "buy", [500, 300, 3600]);
  const point = (at: number, pair: string, price: number): ReplayPoint => ({
    pair, token: "fixture", chain: "base", rugPassed: true,
    current: { at, price, liquidity: 20_000, source: "fixture", age: 900, volume: 30_000 },
  });
  const settings = { startingCents: 10_000, notionalCents: 1000, maxCommittedCents: 2000, minLiquidityUsd: 15_000,
    costs: { version: 1, feeBps: 0, slippageBps: 0, fixedCents: 0 } } as const;
  const feed = [point(1000, "pool-a", 1), point(2000, "pool-b", 2)];
  assert.equal(replayStrategy(strategy, {}, feed, settings).fillCount, 0);
  const open = [...feed, point(3000, "pool-a", 1), point(4000, "pool-b", 4)];
  assert.equal(replayStrategy(strategy, {}, open, settings).openPositions, 1);
  const result = replayStrategy(strategy, {}, [...open, point(5000, "pool-a", 1.2)], settings);
  assert.equal(result.performance.netCents, 200);
  assert.equal(result.performance.averageHoldMs, 2000);
});
