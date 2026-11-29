/** Research-only inputs. This port carries no wallet, execution, or risk authority. */
export type Close = Readonly<{ at: number; price: number }>;
export type ForecastInput = Readonly<{
  snapshot: string;
  asOf: number;
  barMs: number;
  horizonBars: number;
  history: readonly Close[];
  roundTripCost: number;
  takeProfit: number;
  stopLoss: number;
}>;
export type Forecast = {
  model: string;
  version: 1;
  snapshot: string;
  asOf: number;
  expiresAt: number;
  horizonMs: number;
} & ({ status: "abstained"; reason: string } | {
  status: "estimated";
  sampleCount: number;
  netSamples: number[];
  quantiles: { p05: number; p50: number; p95: number };
  probabilityPositive: number;
  probabilityTargetBeforeStop: number;
  probabilityNeither: number;
  expectedDownside: number;
  expectedShortfall05: number;
  calibration: "unvalidated";
  assumptions: readonly string[];
});

export interface ForecastProvider {
  forecast(input: ForecastInput, signal?: AbortSignal): Forecast;
}

export class HistoricalPathForecast implements ForecastProvider {
  forecast(input: ForecastInput, signal?: AbortSignal): Forecast {
    const { snapshot, asOf, barMs, horizonBars, history, roundTripCost, takeProfit, stopLoss } = input;
    const horizonMs = horizonBars * barMs;
    const metadata = { model: "historical-nonoverlapping-paths", version: 1 as const, snapshot, asOf,
      expiresAt: asOf + barMs, horizonMs };
    const abstain = (reason: string): Forecast => ({ ...metadata, status: "abstained", reason });
    if (signal?.aborted) return abstain("cancelled");
    if (!snapshot || !Number.isSafeInteger(asOf) || !Number.isSafeInteger(barMs) || barMs <= 0 ||
        !Number.isSafeInteger(horizonBars) || horizonBars < 1 || horizonBars > 24 ||
        !Number.isSafeInteger(horizonMs) || !Number.isSafeInteger(metadata.expiresAt) ||
        ![roundTripCost, takeProfit, stopLoss].every(Number.isFinite) || roundTripCost < 0 ||
        roundTripCost >= 1 || takeProfit <= 0 || stopLoss <= 0 || stopLoss >= 1) return abstain("invalid_configuration");
    const closes = history.slice(-2049);
    if (closes.at(-1)?.at !== asOf || closes.some((bar, index) =>
      !Number.isSafeInteger(bar.at) || !Number.isFinite(bar.price) || bar.price <= 0 ||
      (index > 0 && bar.at <= closes[index-1]!.at))) return abstain("invalid_or_stale_history");
    const samples: number[] = [];
    let target = 0, neither = 0;
    for (let end = closes.length - 1; end >= horizonBars; end -= horizonBars) {
      const start = end - horizonBars;
      const anchor = closes[start]!;
      if (closes[end]!.at - anchor.at !== horizonMs) continue;
      let first: "stop" | "target" | null = null, net = 0, complete = true;
      for (let step = 1; step <= horizonBars; step++) {
        const bar = closes[start + step]!;
        net = bar.price / anchor.price - 1 - roundTripCost;
        if (bar.at - anchor.at !== step * barMs || !Number.isFinite(net)) {
          complete = false;
          break;
        }
        first ??= net <= -stopLoss ? "stop" : net >= takeProfit ? "target" : null;
      }
      if (!complete) continue;
      if (first === "target") target++;
      if (first === null) neither++;
      samples.push(net);
    }
    const sampleCount = samples.length;
    if (sampleCount < 12) return abstain("insufficient_complete_paths");
    samples.sort((a,b)=>a-b);
    const quantile = (p: number) => samples[Math.max(0, Math.ceil(p * sampleCount)-1)]!;
    const mean = (values: readonly number[]) => values.reduce((sum, x) => sum + x / values.length, 0);
    return { ...metadata, status: "estimated", sampleCount, netSamples: samples,
      quantiles: { p05: quantile(.05), p50: quantile(.5), p95: quantile(.95) },
      probabilityPositive: samples.filter(x=>x>0).length / sampleCount,
      probabilityTargetBeforeStop: target / sampleCount, probabilityNeither: neither / sampleCount,
      expectedDownside: mean(samples.map(x=>Math.max(0, -x))),
      expectedShortfall05: mean(samples.slice(0, Math.ceil(.05 * sampleCount))),
      calibration: "unvalidated",
      assumptions: ["closed-price paths", "fixed additive round-trip cost", "no executable-fill or intrabar evidence"],
    };
  }
}
