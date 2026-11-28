# Execution, financial validation and projections

## Observed quotes

These are observed routes from Jupiter Swap v1 quote GET, with no wallet or taker supplied, and with a 50-bp requested slippage bound on each leg. The reverse request used the first leg's expected output. Quote requests occurred at separate wall times and slots, so an apparent gain can be mark movement, not an executable round trip. No transaction-building API was called. Output and threshold come from the route and already incorporate its pricing, fees and price impact. The extra scenarios below apply network costs or incremental stress only. Aggregate route fee composition, future execution delay and guaranteed expiry were unavailable. [Quote artifacts](artifacts/market-quotes.json) · [Existing quote consumer](../../../src/wallet/signers/solana.ts#L27)

| Pair or token | SOL sent to quote path | Expected SOL on the separate reverse quote | Change before network costs |
| --- | ---: | ---: | ---: |
| SOL/USDC | 0.001 | 0.001000032 | +0.0032% |
| SOL/USDC | 0.010 | 0.009999442 | −0.0056% |
| SOL/USDC | 0.100 | 0.099989139 | −0.0109% |
| CLOCKMAKER | 0.010 | 0.009746665 | −2.5334% |
| $TPS | 0.010 | Unavailable | No reverse route |
| Stock | 0.010 | 0.009640371 | −3.5963% |
| Artcoin | 0.010 | 0.009931641 | −0.6836% |
| MoonBoy | 0.010 | 0.009781063 | −2.1894% |
| TRUMP | 0.010 | 0.009991974 | −0.0803% |

The observed young-token entry-to-return quote separation was roughly three seconds. That is quote observation latency, not submit-to-confirm latency. The illustrative 0.01 SOL SOL/USDC round trip would lose 10,558 lamports after two 5,000-lamport base fees at the frozen expected outputs. The 0.001 SOL snapshot's small positive difference disappears under the same modeled fees. Actual priority and tips were not counted in those figures. [Solana fee documentation](https://solana.com/docs/core/fees)

## Continuous portfolio accounting and observed result

```mermaid
flowchart TD
  Snapshot["Verified snapshot or isolated test capital"] --> Available["Cash and native fee reserve"]
  Available --> Reserve["Reserve quote-bound entry expenditure"]
  Reserve --> Position["Track open assets and mark executable exits"]
  Position --> Exit["Exit proceeds and attributable costs"]
  Exit --> Ledger["Realized P&L and free capital"]
  Position --> Unrealized["Unrealized P&L and unavailable exit values"]
  Ledger --> Available
  Ledger --> System["Net system P&L after operating costs"]
```

Natural price-driven worker runs did not write any paper fill or close. Each began and ended at $1,000 virtual equity, zero committed capital, zero realized P&L, no unrealized exposure and no accrued trade fees. SOL-denominated strategy equity is unavailable because this was a USD paper ledger independent of the configured wallet. The live signer path was never armed. The quoted cost analysis and seeded control suite do not enter the worker ledger. Observed drawdown and turnover were both zero. Profit factor, win rate, holding period, failure rate per order, Sharpe and Sortino are undefined without trades or return variation. [Trade, equity and projection ledger](artifacts/financial-outcomes.json) Attributable production operating spend and net system P&L are unavailable.

For eventual filled experiments, reconcile entry cash and attributable fees to position cost, value open inventory against a fresh sell quote or carry a no-route marker, and book exit proceeds less cost and separately attributable fees. Keep failed-attempt fees, priority, tips, token transfer fees and amounts reserved for recoverable account deposits separate. Subtract server, RPC, data and AI costs over their billing period. Exits can be delayed, partial or unavailable. The model here has no fill evidence for these cases. It neither assumes that missing routes fill at candle prices nor treats unused slippage allowance as a charged fee. Funding settlement externally, capital compounding and changing risk limits were outside scope.


```mermaid
stateDiagram-v2
  [*] --> Evaluated
  Evaluated --> Rejected: Eligibility or risk denies
  Evaluated --> Reserved: All entry gates pass
  Reserved --> Open: Valid paper fill
  Reserved --> Rejected: Quote or affordability fails
  Open --> PendingExit: Exit rule triggers
  PendingExit --> Open: Exit unavailable
  PendingExit --> Closed: Paper proceeds recorded
  Closed --> [*]
  Rejected --> [*]
```

## Cost and sensitivity

Use the Artcoin observed round-trip ratio `q = 0.9931641` solely as a scenario. Define `m` as the price move after entry, `N` as the quoted notional, and `F` as the sum of two modeled base and priority fees. Additional execution stress is modeled as a separate multiplicative haircut per side. Before operating costs, net SOL is `N × ((1 + m) × q − 1) − F`. Break-even price move is `(1 + F/N)/q − 1`. This assumes a price move affects the reverse output proportionally and quote economics do not change with size. It is a sensitivity approximation, not an offer.

| Priority per leg | Modeled break-even at 0.01 SOL | Minimum size at +1% gross move | Minimum portfolio with 1% per-position limit, before reserves |
| --- | ---: | ---: | ---: |
| 0 lamports | 0.789% | 0.00323 SOL | 0.3230 SOL equivalent |
| 10,000 lamports | 0.990% | 0.00969 SOL | 0.9691 SOL equivalent |
| 100,000 lamports | 2.803% | 0.06784 SOL | 6.7835 SOL equivalent |

The assumed base fee is 5,000 lamports per transaction for a single signer. The lab measured the current 165-byte ATA rent exemption at 1,488,440 lamports. Rent is a reserve while held and can be refundable. It is not charged to net realized P&L in the table. Any extra signatures, larger accounts, actual priority/tips, failed transactions, transfer fees, and infrastructure reduce headroom. Several sampled young-token routes consumed more than 1% before network costs. Those have no economic break-even trade size at +1% gross while holding their quoted ratio constant. Native SOL from the manifest address by itself would not reach the most favorable reference minimum portfolio. Total quoted candidate holdings might clear only the lowest fee scenario if consolidated, with very little buffer. The experiment performed no conversion. [Sensitivity grid](artifacts/sensitivity.json) · [Solana account and fee documentation](https://solana.com/developers/docs/payments/how-payments-work)

At 0.01 SOL, a modeled −50% move on the Artcoin reference route loses about 0.00504 SOL with base fees. If an exit becomes impossible and the asset has no recoverable value, loss on that position is approximately its entire notional plus failed-attempt fees. This is a downside scenario with unknown probability. Terminal loss can exceed the configured stop when liquidity disappears. Across multiple positions, drawdown depends on allocation, correlation and the actual available routes. Holding SOL can also lose USD value independently of trading performance.

## Historical replay and strategy comparison

Historical evidence consists of closed GeckoTerminal OHLCV from a fixed four-pool sample covering mature SOL/USDC, an established token, one new pool and one trending pool. Current quotes and RugCheck results were excluded from prior timestamps. The tapes lack point-in-time LP and holder evidence, historical sell quotes, failures and venue execution logs. Data is selected from currently observed pools. It cannot estimate survivorship-adjusted strategy returns. The guard check leaves point-in-time risk false and unavailable liquidity at a rejecting sentinel, rather than filling from stale liquidity or today's risk result. 18 Solana-compatible signal strategies each ran the same replay. Guard/overlay strategies cannot run as standalone entry signals. No-trade and hold-SOL are benchmarks.

| Horizon | Closed observations | Strategy fills | Hold SOL USD price change | No trade before operating costs |
| --- | ---: | ---: | ---: | ---: |
| 24h | 56 | 0 | −2.00% | 0% |
| 7d | 344 | 0 | −0.52% | 0% |
| 30d | 1,448 | 0 | −29.96% | 0% |
| 90d | 182 daily observations | 0 | −32.67% | 0% |

The SOL benchmark compares two observed closes in USD, assumes SOL exposure, and excludes execution costs. It is not an estimate of portfolio returns. The 90-day series uses daily bars and cannot test minute strategies. The other windows use hourly bars, except all four minute-series requests which returned HTTP 429 in this capture. No best/worst strategy, regime, model value or break-even win rate can be estimated. [Replay inputs](artifacts/historical-candles.json) · [Strategy-by-horizon output](artifacts/historical-replay.json)

## Forward-looking projections

| Horizon | Severe, conservative, base and favorable cases | Why withheld |
| --- | --- | --- |
| 1 hour | Unavailable | A 238-second run did not reach a trade. |
| 24 hours and 7 days | Unavailable | No verified active capital, representative fill sample or attributable production operating costs. |
| 30 days and 90 days | Unavailable | Candle history alone does not establish strategy edge, market survivorship or executable trade outcomes. |

The deterministic downside and fee sensitivities above answer conditional exposure questions without asserting frequency. There is no defensible mean, confidence interval, bootstrap, Monte Carlo loss probability or ongoing profitability estimate from this sample. A no-trade ledger implies zero trading P&L during its observed period. It does not predict the next day, week or month.
