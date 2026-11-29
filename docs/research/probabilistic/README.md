# Probabilistic research checkpoint

This feature branch starts from published `main` at `38c8826`. The two earlier local Phase II commits are preserved separately. The change adds a versioned offline TypeScript forecast port, an empirical historical-path implementation, and a reproducible holdout benchmark. It does not wire forecasts or council votes into any trading operation.

```mermaid
flowchart TD
  Market["Market data"] --> Worker["Existing nine-agent worker"]
  Worker --> Risk["Deterministic risk and authorization"]
  Risk --> Execution["Execution and reconciliation"]
  Archive["Archived closed candles"] --> Provider["Offline ForecastProvider"]
  Provider --> Comparison["Holdout benchmark and abstentions"]
  Comparison --> Review["Research evidence for operator review"]
```

## Data and measurement

The existing GeckoTerminal Solana archive contains 731 hourly closes for each of the SOL and established-pool series. There is no usable minute series and the new and trending series contain one and five hourly bars. Use the first 70% as initial history and each subsequent available close as an expanding input boundary. Holdout outcomes within each model/series/horizon are non-overlapping. Scores across horizons and series need not be independent. The two asset series and archived selection create sample limitations.

The empirical forecast samples prior non-overlapping, contiguous paths ending at or before the decision close. It abstains when fewer than 12 complete paths exist. It reports terminal quantiles, downside and lower-tail expected shortfall along with first observed close crossing a target or stop. That latter score has no intrabar ordering or fill evidence. The seeded random walk draws prior adjacent absolute log moves with random signs. Persistence assumes zero price change, so it assigns zero probability of overcoming the fixed cost. Each model is scored against the same **1% hypothetical round-trip cost**, with **2% net** stop and target distances. The benchmark includes reliability bins and close-trend slices using lagged 24-hour price change, with fixed ±2% thresholds.

| Series | Hours | Outcomes | Historical-path Brier | Random-walk Brier | Persistence Brier |
| --- | ---: | ---: | ---: | ---: | ---: |
| SOL | 1 | 219 | .05189 | .05178 | .05479 |
| SOL | 4 | 54 | .14027 | .14681 | .16667 |
| SOL | 24 | 9 | .28783 | .24689 | .44444 |
| Established | 1 | 219 | .11582 | .11447 | .13242 |
| Established | 4 | 54 | .18537 | .19004 | .24074 |
| Established | 24 | 9 | .27547 | .24084 | .44444 |

The empirical model scored better than persistence on all six scored comparisons and better than the random walk on two of six. The four-hour improvement was descriptive. Nominal 90% interval coverage at four hours was 83.3% on both series. There are only nine observations per series at 24 hours and no valid uncertainty interval for a stable economic advantage. Repeating the benchmark reproduces scores exactly once wall-clock timings are removed. Mean local forecast runtimes in the captured run were below 1 ms per reported cohort. That excludes data acquisition, external verification and any provider calls.

## Financial and operational evidence

The separate 72.1-second mainnet paper baseline scanned 20 Solana pools and evaluated seven distinct pools across 14 events. Nine stopped on missing Recon A and five on stale Recon. There were zero fills and closes. The existing historical simulation reproduced byte-for-byte. Its 18 strategy replays per window produced zero fills over each 1, 7, 30 and 90-day archive window. The benchmarks therefore cannot rank strategies on net financial performance. [Paper baseline](paper-baseline.json) · [Historical replay summary](replay-summary.json)

This experiment completed zero executable trades. The active wallet and spendable capital were unavailable. Strategy net returns, drawdown, capital utilization, probability of capital exhaustion, and Jev/Hermes or council cost-benefit remain unmeasured. There were zero paid provider calls in the benchmark. Forecast and runtime costs are separate, and deployment infrastructure costs were unavailable. No strategy, threshold, model or benchmark was promoted.

The next decision requires an independently collected point-in-time archive with executable and correctly bound entry and exit evidence, complete transaction costs, and compatible wallet and reserve proof. Compare the no-trade, SOL-hold, deterministic, Bayesian, Jev and multi-model configurations under matched assumptions before considering deployment. Existing [decision calibration](../../../src/learning/calibration.ts) treats labeled provider predictions separately from forecasts. A numeric Jev score is not used as a return probability.

## Validation

Build, lint, 197 tests and six simulations passed. Six catalog cases ran partially in each of the deterministic and mock-AI modes, with no scoped failures and 2,394 cases unrun per mode. Zero cases met every catalog assertion. Forecast regressions exercise path ordering, no future data, incomplete paths, gaps and cancellation. The existing execution and protective exits have no new provider dependency.

## Reproduce

```bash
npm ci
npm run build
npm run lint
npm test
npm run simulate
node --import tsx scripts/benchmark-forecast.ts
node scripts/run-resilience-campaign.mjs /tmp/dex-forecast-resilience
node --import tsx docs/simulations/2026-11-28-solana-paper/run-worker.mjs solana 75
```

[Machine-readable metrics](benchmark.json) · [Dependency evaluation](dependencies.md) · [ADR](../../adr/0008-offline-probabilistic-forecast.md)
