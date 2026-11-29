import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { replayPredictionPaper } from "../../src/learning/prediction-market/paper.js";

const fixture = () => JSON.parse(readFileSync(new URL("../../docs/research/quantitative/synthetic-paper-input.json", import.meta.url), "utf8"));

test("partial legs retain directional loss and keep collateral tied up until explicit redemption", () => {
  const input = fixture();
  const report = replayPredictionPaper(input);
  assert.deepEqual(report.orderResults.map(order => order.status), ["partial", "partial"]);
  assert.equal(report.exposure.matched, 1_000_000n);
  assert.equal(report.exposure.residual, 500_000n);
  assert.equal(report.exposure.openResidual, 0n);
  assert.equal(report.costs.spent, 1_112_480n);
  assert.equal(report.modeledNet, -117_480n);
  input.events.pop();
  const unresolved = replayPredictionPaper(input);
  assert.equal(unresolved.exposure.capitalTiedUp, 1_080_000n);
  assert.equal(unresolved.modeledNet, null);
});

test("missed and stale books never invent fills, and time, identity and replay checks fail closed", () => {
  const input = fixture();
  input.events = input.events.slice(0, 2);
  input.events[1].observedAt = 19;
  assert.equal(replayPredictionPaper(input).orderResults[0]?.status, "expired");
  input.events[1].observedAt = 35;
  input.events[1].asks = [];
  const missed = replayPredictionPaper(input);
  assert.equal(missed.orderResults[0]?.status, "missed");
  assert.equal(missed.costs.attemptCosts, 1_000n);
  input.events.push({ ...input.events[1], at: 40 });
  assert.throws(() => replayPredictionPaper(input), /duplicate/);
  input.events.pop();
  input.events[1].condition = "foreign";
  assert.throws(() => replayPredictionPaper(input), /snapshot/);
});

test("pending orders reserve budget and a halt cancels exposure before settlement", () => {
  const input = fixture();
  input.events = input.events.slice(0, 1);
  input.asOf = 15;
  assert.ok(replayPredictionPaper(input).pending!.reserved > 820_000n);
  input.asOf = 30;
  input.events.push({ type: "halt", at: 20, source: "synthetic:halt" });
  assert.equal(replayPredictionPaper(input).pending, null);
  assert.equal(replayPredictionPaper(input).orderResults[0]?.status, "halted");
  input.events.pop();
  input.events[0].quantity = "2000001";
  assert.equal(replayPredictionPaper(input).orderResults[0]?.status, "rejected");
  const lowCapital = fixture();
  lowCapital.limits.capital = "900000";
  assert.equal(replayPredictionPaper(lowCapital).orderResults[0]?.status, "rejected");
});
