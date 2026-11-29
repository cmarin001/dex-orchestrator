export interface SettledTrade {
  grossPnlCents: number;
  executionCostCents: number;
}

export function observedExpectancy(input: {
  trades: readonly SettledTrade[];
  failedAttemptCostsCents: number;
  operatingCostsCents: number;
  unresolvedPositions: number;
}) {
  const { trades, failedAttemptCostsCents, operatingCostsCents, unresolvedPositions } = input;
  const nonnegative = (n: number) => Number.isSafeInteger(n) && n >= 0;
  if (![failedAttemptCostsCents, operatingCostsCents, unresolvedPositions].every(nonnegative)) {
    throw new RangeError("Invalid cost or position count");
  }
  let grossPnlCents = 0, executionCostsCents = 0, wins = 0, winningNetCents = 0, losingNetCents = 0;
  for (const trade of trades) {
    if (!Number.isSafeInteger(trade.grossPnlCents) || !nonnegative(trade.executionCostCents)) {
      throw new RangeError("Invalid settled trade amounts");
    }
    const net = trade.grossPnlCents - trade.executionCostCents;
    grossPnlCents += trade.grossPnlCents;
    executionCostsCents += trade.executionCostCents;
    if (net > 0) {
      wins++;
      winningNetCents += net;
    }
    losingNetCents += Math.min(0, net);
  }
  const settledNetCents = grossPnlCents - executionCostsCents;
  const afterFailedAttemptsCents = settledNetCents - failedAttemptCostsCents;
  const systemRealizedCents = afterFailedAttemptsCents - operatingCostsCents;
  if (![grossPnlCents, executionCostsCents, winningNetCents, losingNetCents,
    settledNetCents, afterFailedAttemptsCents, systemRealizedCents].every(Number.isSafeInteger)) {
    throw new RangeError("Financial sum exceeds exact cent precision");
  }
  return {
    sampleSize: trades.length, unresolvedPositions, grossPnlCents, executionCostsCents, failedAttemptCostsCents,
    operatingCostsCents, settledNetCents, afterFailedAttemptsCents, systemRealizedCents,
    observedNetPerCompletedTradeCents: trades.length ? afterFailedAttemptsCents / trades.length : null,
    settledNetWinRate: trades.length ? wins / trades.length : null,
    settledNetProfitFactor: losingNetCents < 0 ? winningNetCents / -losingNetCents : null,
  };
}
