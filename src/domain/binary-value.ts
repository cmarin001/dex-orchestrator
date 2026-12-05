import { z } from "zod";

const million = 1_000_000n;
const probability = z.bigint().min(0n).max(million);
const amount = z.bigint().nonnegative();
const purchase = z.strictObject({
  // Total collateral micros for the requested quantity, including embedded costs.
  allInAcquisition: amount,
  additionalCosts: amount,
  favorablePayout: amount,
  unfavorablePayout: amount,
  adversePayout: amount,
  favorableProbabilityLower: probability,
  favorableProbabilityUpper: probability,
  adverseProbabilityUpper: probability,
  minimumNet: amount,
});

/** Favorable probability is conditional on normal resolution. Amounts use one currency. */
export function evaluateBinaryPurchase(input: z.input<typeof purchase>) {
  const terms = purchase.parse(input);
  const { favorablePayout, unfavorablePayout, adversePayout, favorableProbabilityLower,
    favorableProbabilityUpper, adverseProbabilityUpper, allInAcquisition, additionalCosts, minimumNet } = terms;
  if (favorableProbabilityLower > favorableProbabilityUpper || adversePayout > unfavorablePayout ||
      unfavorablePayout > favorablePayout) throw new RangeError("Invalid probability bounds or payout ordering");
  const costs = allInAcquisition + additionalCosts;
  const normalLower = favorableProbabilityLower * favorablePayout + (million - favorableProbabilityLower) * unfavorablePayout;
  const payoutLower = (normalLower * (million - adverseProbabilityUpper) +
    adverseProbabilityUpper * adversePayout * million) / (million * million);
  const payoutUpper = (favorableProbabilityUpper * favorablePayout +
    (million - favorableProbabilityUpper) * unfavorablePayout) / million;
  return {
    costs, netLower: payoutLower - costs, netUpper: payoutUpper - costs,
    adverseNet: adversePayout - costs,
    clearsModeledHurdle: payoutLower - costs > minimumNet,
  };
}
