import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { HistoricalPathForecast } from "../src/learning/forecast.ts";
import { compareCalibration, type ResolvedProbability } from "../src/learning/probability-calibration.ts";

const path = "../docs/simulations/2026-11-28-solana-paper/artifacts/historical-candles.json";
const archive = await readFile(new URL(path, import.meta.url));
const { data } = JSON.parse(archive.toString("utf8")) as { data: Array<{
  label: string; unit: string; baseMintMatches: boolean; barSeconds: number; pair: string;
  closedBars: Array<[number, number, number, number, number, number]>;
}> };
const provider = new HistoricalPathForecast();
const roundTripCost = .01;
const acceptanceThreshold = .5;
const horizons = [1, 4, 24];
const results = data.filter(row => row.unit === "hour" && row.baseMintMatches && row.closedBars.length >= 100)
  .flatMap(series => horizons.map(horizonBars => {
    const barMs = series.barSeconds * 1000;
    const closes = series.closedBars.map(([opened,,,,price]) => ({ at: opened * 1000 + barMs, price })).sort((a, b) => a.at - b.at);
    const calibrationStart = closes[Math.floor(closes.length * .5)]!.at;
    const holdoutStart = closes[Math.floor(closes.length * .75)]!.at;
    const end = closes.at(-1)!.at + 1;
    const observations: ResolvedProbability[] = [];
    let gaps = 0;
    let abstentions = 0;
    for (let i = 0; i + horizonBars < closes.length; i += horizonBars) {
      const anchor = closes[i]!;
      const target = closes[i + horizonBars]!;
      if (target.at - anchor.at !== horizonBars * barMs) {
        gaps++;
        continue;
      }
      const id = series.pair + ":" + anchor.at;
      const forecast = provider.forecast({
        snapshot: id, asOf: anchor.at, barMs, horizonBars, history: closes.slice(0, i + 1),
        roundTripCost, takeProfit: .02, stopLoss: .02,
      });
      if (forecast.status === "abstained") {
        abstentions++;
        continue;
      }
      const net = target.price / anchor.price - 1 - roundTripCost;
      observations.push({ id, predictedAt: anchor.at, resolvedAt: target.at, probability: forecast.probabilityPositive,
        positive: net > 0, modeledNetBps: net * 10_000 });
    }
    const config = { calibrationStart, holdoutStart, end, acceptanceThreshold, minimumCalibrationRows: 24 };
    return { series: series.label, pair: series.pair, horizonBars, gaps, abstentions, config,
      ...compareCalibration(observations, config) };
  }));

console.log(JSON.stringify({
  version: 1, basis: "archived_closed_prices_with_hypothetical_cost", path: path.slice(3),
  inputSha256: createHash("sha256").update(archive).digest("hex"),
  provider: "historical-nonoverlapping-paths", providerVersion: 1,
  roundTripCost, completedExecutableTrades: 0, observedNetExpectancy: null, paidProviderCalls: 0,
  results,
}, null, 2));
