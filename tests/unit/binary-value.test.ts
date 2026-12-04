import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluateBinaryPurchase } from "../../src/domain/binary-value.js";

test("binary value charges costs once and rejects a positive upper bound with weak downside economics", () => {
  const input = { allInAcquisition: 580000n, additionalCosts: 25000n, favorablePayout: 1000000n,
    unfavorablePayout: 0n, adversePayout: 0n, favorableProbabilityLower: 620000n,
    favorableProbabilityUpper: 670000n, adverseProbabilityUpper: 30000n, minimumNet: 1000n };
  assert.deepEqual(evaluateBinaryPurchase(input), {
    costs: 605000n, netLower: -3600n, netUpper: 65000n, adverseNet: -605000n, clearsModeledHurdle: false,
  });
  assert.equal(evaluateBinaryPurchase({ ...input, adverseProbabilityUpper: 0n }).clearsModeledHurdle, true);
  assert.throws(() => evaluateBinaryPurchase({ ...input, favorableProbabilityLower: 680000n }), /Invalid probability/);
});
