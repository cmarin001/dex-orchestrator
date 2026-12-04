import assert from "node:assert/strict";
import { test } from "node:test";
import { compareCalibration, type ResolvedProbability } from "../../src/learning/probability-calibration.js";

const config = { calibrationStart: 10, holdoutStart: 100, end: 200, acceptanceThreshold: .5, minimumCalibrationRows: 4 };
const row = (at: number, probability: number, positive: boolean, resolvedAt = at + 1): ResolvedProbability => ({
  id: String(at), predictedAt: at, resolvedAt, probability, positive, modeledNetBps: positive ? 30 : -20,
});

test("fits only resolved calibration labels and evaluates identical holdout cohorts at probability boundaries", () => {
  const input = [row(9, 1, false, 11), row(10, 0, false), row(11, .2, false),
    row(12, .8, true), row(13, 1, true), row(99, 0, true, 100), row(100, 0, false), row(101, 1, true), row(199, 0, true, 200)];
  const result = compareCalibration(input, config);
  assert.equal(result.holdout, 2);
  assert.equal(result.calibration, 4);
  assert.equal(result.excluded, 3);
  assert.equal(result.methods.raw!.brier, 0);
  assert.equal(result.methods.isotonic!.brier, 0);
  for (const method of Object.values(result.methods)) {
    assert.ok(method && Number.isFinite(method.logLoss));
    assert.equal(method.accepted, 1);
    assert.equal(method.modeledMeanNetBpsPerOpportunity, 15);
    assert.equal(method.reliability.reduce((sum, bin) => sum + bin.count, 0), 2);
  }
  assert.deepEqual(result, compareCalibration(input.map(r => r.id === "99" ? row(99, 0, false, 100) : r), config));
});

test("reports unsupported fits and empty holdouts, and rejects duplicates and inconsistent outcomes", () => {
  const input = [row(10, .2, false)];
  const result = compareCalibration(input, config);
  assert.equal(result.status, "insufficient_calibration_evidence");
  assert.equal(result.methods.beta, null);
  assert.equal(result.methods.raw!.brier, null);
  assert.equal(result.methods.raw!.modeledMeanNetBpsPerAcceptance, null);
  assert.throws(() => compareCalibration([...input, ...input], config), /Invalid resolved/);
  assert.throws(() => compareCalibration([{ ...input[0]!, positive: true }], config), /Invalid resolved/);
});
