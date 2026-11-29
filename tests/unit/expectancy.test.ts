import assert from "node:assert/strict";
import { test } from "node:test";
import { observedExpectancy } from "../../src/learning/expectancy.js";

test("separates completed-trade outcomes, failed execution and operating costs", () => {
  const summary = observedExpectancy({ trades: [
    { grossPnlCents: 100, executionCostCents: 20 },
    { grossPnlCents: -25, executionCostCents: 5 },
    { grossPnlCents: 5, executionCostCents: 5 },
  ], failedAttemptCostsCents: 10, operatingCostsCents: 50, unresolvedPositions: 1 });
  assert.equal(summary.settledNetCents, 50);
  assert.equal(summary.systemRealizedCents, -10);
  assert.equal(summary.observedNetPerCompletedTradeCents, 40 / 3);
  assert.equal(summary.settledNetWinRate, 1 / 3);
  assert.equal(summary.settledNetProfitFactor, 80 / 30);
  assert.equal(summary.unresolvedPositions, 1);
});

test("returns unknown trade statistics with no completed trades while recording known costs", () => {
  const summary = observedExpectancy({ trades: [], failedAttemptCostsCents: 3,
    operatingCostsCents: 12, unresolvedPositions: 0 });
  assert.equal(summary.observedNetPerCompletedTradeCents, null);
  assert.equal(summary.settledNetWinRate, null);
  assert.equal(summary.settledNetProfitFactor, null);
  assert.equal(summary.systemRealizedCents, -15);
  assert.throws(() => observedExpectancy({ trades: [], failedAttemptCostsCents: -1,
    operatingCostsCents: 0, unresolvedPositions: 0 }), RangeError);
});
