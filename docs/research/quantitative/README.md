# Quantitative research and paper replay

[Repository capability audit](audit.md) · [Calibration results and fitted parameters](calibration-results.json) · [Paper test inputs](synthetic-paper-input.json) · [Paper results](synthetic-paper-results.json)

## Research decisions

| Hypothesis or input | Evidence and disposition |
| --- | --- |
| Second Brain Engineering | Use original material, a source index and reviewed decisions. This directory records experiment inputs and outputs by digest and preserves negative results. Durable intake, contradicting-claim tracking and approval revisions remain open. [Field guide](https://howtousebots.vercel.app/) |
| Quant Calibrated Pair | Compare ordered calibration methods on matched chronological labels. Treat complete-set economics separately from directional prediction. Attribution and thresholds remain hypotheses pending venue data. [Beta calibration study](https://proceedings.mlr.press/v54/kull17a.html) |
| OrbitTrace | Evaluate entry EV, partial complementary fills, residual exposure and observed settlement. The supplied screen figures carry no evidentiary weight. The initial model exercises order-book constraints in paper. |
| Quant Tail Ladder | Treat normal-CDF estimates as a baseline for future comparison with empirical reversal rates, heavy-tailed paths and jump stress. There are no synchronized short-duration venue and oracle observations in the repository to estimate tail probabilities or extended losing sequences. |
| Four-bot Grok Desk | Keep source collection, statistical scoring, risk authorization and outcome recording as separate responsibilities within the existing boundaries. Original desk configurations and results could not be verified. Provider consensus and duplicated social claims carry no independent financial authority. |
| Developer-wallet monitoring | Capture signed chain events and explicit mint/freeze or liquidity observations. Record inferred wallet links with provenance, uncertainty and invalidation rules. Prioritize measured coverage before making new controls mandatory. |

## Measured calibration

The experiment uses the tracked GeckoTerminal candle archive for two Solana series with 731 hourly closes each. The forecast receives only data available at each origin. The initial 50% of closes seed the expanding forecast, the following 25% supply calibration labels, and later observations form the holdout. Each horizon uses non-overlapping observations within its series and excludes labels spanning the partition boundaries. Cohorts share dates and may remain dependent. The outcome is a positive terminal close-to-close return after a hypothetical 100 bps round-trip cost. The acceptance threshold was fixed at 0.50. Four-hour Brier and log-loss comparisons are paired on the same observations.

| Series | Horizon | Calibration / holdout | Raw Brier | Logistic | Beta | Isotonic |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| SOL | 1h | 182 / 182 | .04717 | .04991 | .04992 | .04970 |
| SOL | 4h | 44 / 45 | .14791 | .14823 | .14839 | .14633 |
| SOL | 24h | 6 / 7 | .38051 | — | — | — |
| Established pool | 1h | 182 / 182 | .11532 | .11542 | .11543 | .11557 |
| Established pool | 4h | 44 / 45 | .16130 | .16189 | .16203 | .16049 |
| Established pool | 24h | 6 / 7 | .22221 | — | — | — |

Logistic uses a logit-transformed input. Beta estimates an intercept and independent slopes on log probability and negative log complement. Both use nonnegative slopes, boundary clipping, shrinkage toward identity and a bounded fit. Isotonic uses grouped pool-adjacent-violators with a step map. Sparse and one-class calibration partitions abstain. The output includes coefficients, reliability bin counts, Wilson intervals, log loss and expected calibration error. Wilson intervals describe bin frequencies under a binomial approximation and do not establish strategy significance. A Bayesian calibrator would require a justified prior and sensitivity analysis across independent cohorts.

![Four-hour calibration reliability](calibration-reliability.svg)

All methods accepted zero opportunities. The isotonic score improvements at four hours had no demonstrated economic benefit. The previous spot replay reproduced byte-for-byte and its 1-, 7-, 30-, and 90-day windows still yielded zero fills. Executable expectancy, risk of ruin, drawdown, realized win rate, profit factor and cost attribution remain unmeasured. There were zero paid provider calls in these experiments.

## Prediction-market boundary and invariants

The isolated [replay](../../../src/learning/prediction-market/paper.ts) models one complementary condition at a time. It accepts a rules record, buy intents, order-book observations, a halt, settlement and redemption. It consumes at most one eligible ask snapshot per intent after modeled latency and within freshness and expiry limits. It walks displayed depth, records partial or missed fills and releases unused commitment. Fees are charged by price and size and rounded upward per filled level. A configured attempt cost is distinct from execution fees. Reserved collateral accounts for rounding, and the model checks total spend and worst-case residual after a full fill. Settlement must match explicitly allowed payouts. Collateral remains tied up until separate redemption evidence. Paper fills remain sensitive to intervening quotes, disappearing liquidity, archive gaps and ordering.

The [binary valuation](../../../src/domain/binary-value.ts) uses fixed-point collateral amounts and a conditional probability interval plus an adverse-event bound. Embedded expenses belong in the acquisition value and only incremental expenses belong in additional costs. A favorable point estimate cannot satisfy the lower-bound hurdle. Probability bounds need independent empirical support before a strategy can use them.

The synthetic test bought 1.5 Up and 1 Down on two partial attempts. Matched quantity was 1 and Up residual was 0.5. Gross payout when Down won was 1.00 fixture collateral, with 1.08000 acquisition, 0.03048 fees, 0.00200 attempt cost and 0.00500 redemption cost. Modeled net was **−0.11748** fixture collateral. This test isolates legging risk. Exit comparison still needs filled-quantity bid depth, complementary ask depth, time-to-redemption and named incremental costs. Venue costs, latency, capital utilization, failure rates and actual residual P&L need observed fills.

Polymarket's public client can fetch market data. Its authenticated client and eligibility check are separate. Its order book includes condition, asset, timestamp, hash and depth. Its rules supply the oracle, expiry and outcome resolution. Certain markets resolve at fractional payouts and short-duration labels depend on the specified oracle. The model uses an explicitly supplied fee rate and simple collateral rounding, so a concrete adapter must verify per-market fee parameters and official rounding, tick and amount restrictions. No trading eligibility was established. [SDK](https://docs.polymarket.com/migrate/clob-sdk-to-unified-sdk) · [Book](https://docs.polymarket.com/api-reference/market-data/get-order-book) · [Real-time data](https://docs.polymarket.com/market-data/realtime-data) · [Fees](https://docs.polymarket.com/trading/fees) · [Resolution](https://docs.polymarket.com/concepts/resolution) · [Eligibility](https://docs.polymarket.com/api-reference/geoblock)

## Prioritized implementation and evidence

| Priority | Configurations | Required work and acceptance evidence |
| --- | --- | --- |
| 1 | A · deterministic, B · improved cost accounting | Archive bid/ask or size-bound executable routes, quote identity/expiry, simulation statuses, failed attempts, actual fees, operating and AI costs, final receipts and funding/reserves. Compare with inactive and hold benchmarks on the same assets and dates. Separate realized capital from unresolved exposure. |
| 2 | C · evidence and developer wallets | Append source-independent claim identity, observation and receipt timestamps, digest, source group, objections and invalidation. Record source outages and duplicates. Separate on-chain observations from clustering inferences. Keep recon evidence bound to candidate identity. |
| 3 | D · dynamic exits and protected capital, E · goal sessions | Verify deterministic caps and state transitions under concurrent spending, stale data, failed protective exits, crashes and unresolved receipts. Enforce expiry, drawdown and revocation before entry, reconcile reduce-only exits, and calculate protected funds only after settlement. Add isolated recovery scheduling after concurrency tests. |
| 4 | F · calibrated models, G · advisory AI | F was compared on closed-price proxies here. Extend existing shadow/replay contracts with comparable executable labels and complete provider and operating costs. Evaluate provider deltas against frozen rules on held-out cohorts. |
| 5 | H · complete sets, I · residuals, J · tails | H/I have synthetic controls only. Collect market condition and asset mapping, rules revisions, oracle reference and terminal values, full book snapshots plus incremental messages and gap detection, plus settlement and redemption times. Include missing and halted markets. Simulate sell versus complement and explicit expiry, then compare diffusion, empirical, heavy-tailed and jump models using session-block resampling and recorded round-trip costs. |
| 6 | K · combined | Compare incremental ablations on the same untouched holdouts. Require enough completed trades for a lower uncertainty bound on net performance, risk and recovery within predeclared limits, and independent operator approval. Retain the rejected candidates with the evidence and recompute only under a new versioned hypothesis. |

Plan research persistence as content-addressed raw objects plus versioned append-only experiment and approval metadata. Use source digest and observation time for idempotent intake. Attach corrections and contradictory evidence to stable IDs. Allow read-only research agents to query the same material. Keep trading ledgers authoritative for positions, funds and receipts. Cap ingest bytes, archive windows and resources outside the worker before adding continuous data collection.

## TradeKeel contract proposal

Use additive, authenticated, read-only projections. Proposed REST resources are `GET /api/v1/research/experiments` and `GET /api/v1/research/experiments/{id}`, with MCP equivalents `list_research_experiments` and `get_research_experiment`. Return scoped IDs, schema version, cursors, timestamps, provenance refs, basis, sample size, calibration/cohort metadata, uncertainty and nullable modeled/realized metrics. Serve financial incident, protected capital, session, decision and exposure projections from authoritative worker journals once those states exist. Separate candidate evidence references from arbitrary external text. No new route or tool is registered by this increment. [Existing REST/MCP contract](../../dashboard-api.md)

## Verification, security and rollback

The research entry points consume local files, use no venue credentials and have no dependency path to the wallet, signer, worker control writes or network execution. Treat source references as opaque data, keep evidence and rules untrusted and validate issuer, condition, instrument, timestamp and archive digests in any future collector. SHA-256 binds the report to the exact input bytes. Provenance authenticity requires the original collection record and independent checks. The paper model permits one condition and one outstanding order and has bounded event and depth counts. Keep research processes isolated from the trade worker and use read-only inputs and capped resources for untrusted datasets.

Build, lint, 215 tests and six integration simulations passed locally, including deterministic and mock-AI coverage and the existing protective-exit and recovery tests. Harness policy and REST/MCP route parity checks passed. Deployment shell checks and the deployment timing test passed. The original archived replay and both new reports reproduce from their recorded inputs. Docker isolation was reviewed from the Compose configuration.

The feature branch can be reviewed without deploying. This increment introduces no runtime configuration or state migration. Reject or revert the research commit to remove the increment. If it is later merged and deployed through the main-branch workflow, use the existing [deployment rollback runbook](../../rollback.md) and preserve the audit journal.

```bash
npm ci
npm run build
npm run lint
npm test
npm run simulate
node scripts/generate-harness-policy.mjs --check
node --import tsx scripts/compare-api-routes.ts
bash tests/deploy-cicd.sh
node --import tsx scripts/benchmark-calibration.ts
node --import tsx src/learning/prediction-market/cli.ts docs/research/quantitative/synthetic-paper-input.json
MPLBACKEND=Agg python3 scripts/plot-calibration.py
```

The plot uses Matplotlib 3.10.8 as an optional reporting dependency. Its inputs and the plotted SVG are committed together.
