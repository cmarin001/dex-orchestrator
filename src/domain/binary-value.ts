const million = 1_000_000n;

type BinaryPurchase = {
  allInAcquisition: bigint;
  additionalCosts: bigint;
  favorablePayout: bigint;
  unfavorablePayout: bigint;
  adversePayout: bigint;
  favorableProbabilityLower: bigint;
  favorableProbabilityUpper: bigint;
  adverseProbabilityUpper: bigint;
  minimumNet: bigint;
};

/** Favorable probability is conditional on normal resolution. Amounts use one currency. */
export function evaluateBinaryPurchase(input: BinaryPurchase) {
  const { favorablePayout, unfavorablePayout, adversePayout, favorableProbabilityLower,
    favorableProbabilityUpper, adverseProbabilityUpper, allInAcquisition, additionalCosts, minimumNet } = input;
  const amounts = [allInAcquisition, additionalCosts, favorablePayout, unfavorablePayout, adversePayout, minimumNet];
  const probabilities = [favorableProbabilityLower, favorableProbabilityUpper, adverseProbabilityUpper];
  if (amounts.some(value => typeof value !== "bigint" || value < 0n)) throw new RangeError("Invalid amount");
  if (probabilities.some(value => typeof value !== "bigint" || value < 0n || value > million) ||
      favorableProbabilityLower > favorableProbabilityUpper || adversePayout > unfavorablePayout ||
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
