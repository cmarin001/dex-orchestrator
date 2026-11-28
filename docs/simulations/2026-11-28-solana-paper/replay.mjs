import { readFile } from "node:fs/promises";
import { builtins } from "../../../src/strategies/builtins.ts";
import { replayStrategy } from "../../../src/learning/replay.ts";

const inputFile = new URL("./artifacts/historical-candles.json", import.meta.url);
const { data } = JSON.parse(await readFile(inputFile, "utf8"));
const windows = [
  { days: 1, unit: "hour" },
  { days: 7, unit: "hour" },
  { days: 30, unit: "hour" },
  { days: 90, unit: "day" },
];
const settings = {
  startingCents: 100_000, notionalCents: 1_000, maxCommittedCents: 5_000, minLiquidityUsd: 15_000,
  costs: { version: 1, feeBps: 0, slippageBps: 0, fixedCents: 0 },
};
const strategies = builtins.filter(s => s.kind === "signal" && s.chains.includes("solana"));
const periods = windows.map(({ days, unit }) => {
  const series = data.filter(row => row.unit === unit && row.baseMintMatches && row.closedBars.length);
  const benchmark = series.find(row => row.label === "sol");
  const closesAt = row => (row.closedBars.at(-1)[0] + row.barSeconds) * 1000;
  const stop = closesAt(benchmark);
  const start = stop - days * 86_400_000;
  const points = series.flatMap(row => row.closedBars.map(([openedAt, , , , close, volume]) => ({
    chain: "solana", token: row.mint, pair: row.pair, rugPassed: false,
    current: { at: (openedAt + row.barSeconds) * 1000, source: "geckoterminal", price: close,
      volume: row.unit === "hour" ? Math.max(0, volume) : 0, liquidity: 0, age: 0 },
  }))).filter(row => row.current.at >= start && row.current.at <= stop)
    .sort((a, b) => a.current.at - b.current.at);
  const sol = points.filter(p => p.pair === benchmark.pair);
  const solAnchor = sol[0]?.current.at === start;
  const solLast = sol.at(-1)?.current.at === stop;
  const benchmarkChange = solAnchor && solLast ? sol.at(-1).current.price / sol[0].current.price - 1 : null;
  return {
    days, start: new Date(start), end: new Date(stop), points: points.length,
    poolPoints: Object.fromEntries(series.map(row => [row.label, points.filter(p => p.pair === row.pair).length])),
    historicalRiskVerified: 0, historicalLiquidityVerified: 0, historicalExecutableQuotes: 0,
    noTradeTradingReturn: 0, holdSolUsdPriceReturn: benchmarkChange,
    independentReplays: strategies.map(strategy => ({
      id: strategy.id, ...replayStrategy(strategy, {}, points, settings),
    })),
  };
});
process.stdout.write(JSON.stringify({
  schemaVersion: 1, settings,
  method: "Missing historical risk, pool age and liquidity are fail-closed through the existing replay gate. Zero trades do not rank strategies.",
  periods,
  nonStandalone: builtins.filter(s => s.kind !== "signal" && s.chains.includes("solana"))
    .map(({ id, kind }) => ({ id, kind })),
}, null, 2) + "\n");
