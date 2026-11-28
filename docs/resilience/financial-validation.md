# Financial validation and uncertainty

## Wallet and public markets

A read-only finalized Solana RPC query on 28 November 2026 at 14:26:43 Colombia time recorded 228,840,531 lamports at slot 475070731 for a candidate in the repository address manifest. At slot 475070732, legacy token-account enumeration returned two nonzero accounts and Token-2022 returned five. The hosted wallet surface returned HTTP 503. That response and the absence of another verified deployment identity prevent attributing the candidate to the currently running wallet. These are account counts, without a claim about distinct holdings or immediate liquidity. No wallet address or wallet-specific quote is included here. [Redacted probe](evidence/wallet-probe.json)

The forward worker used the previous isolated simulation configuration. Its starting capital is a fixture. It never provisions a wallet adapter and does not import the candidate wallet's balances into the financial ledger. The configuration emitted a Base discovery cycle before the Solana routing update. Only Solana counts appear in the Solana funnel. The forward worker exercised scheduling, discovery, market refresh, Merge and Scanner preconditions. It produced zero paper fills and zero closes, so the downstream trade stages were exercised only through the original simulations and the targeted fault campaign. [Forward checks](evidence/forward.json) · [Prior replay and market data](../simulations/2026-11-28-solana-paper/financial-validation.md)

## Forward candidate funnel

The final worker ran approximately 72 seconds after startup. Its journal recorded 15 cycles and one Solana discovery refresh that scanned 20 pools. Fourteen Solana candidate evaluations reached the Merge and Scanner preconditions. These are evaluation events, and a candidate can recur.

```mermaid
flowchart TD
  Feed["20 Solana pools scanned"] --> Eval["14 candidate evaluations"]
  Eval --> Missing["9 missing Recon A"]
  Eval --> Stale["5 stale Recon"]
  Missing --> NoFill["0 paper fills"]
  Stale --> NoFill
```

The 20 scanned markets and 14 evaluations have different denominators. The latter includes watched markets and repeat evaluations. The Recon refresh diagnostics recorded five provider-unavailable results, one insufficient-liquidity result and one invalid-evidence result. The same pipeline rejection counts occurred in the earlier forward run in this campaign. [Sanitized worker summaries](evidence/forward.json)

## Cost attribution

For a matched entry and exit, net trading P&L equals executable exit proceeds minus entry expenditure minus fees and failed-attempt costs that are absent from both quotes. Treat a potentially recoverable account deposit as reserved capital until reclaim is verified. Recurring RPC, data, compute, monitoring and inference expenses are attributed separately. Missing or trapped holdings need independently executable valuation or an explicit uncertainty status. Compute SOL-denominated and USD-denominated performance separately against the same timestamp and benchmark. The prior observation of a quote is evidence of a route at that size and observation time. Historical close and chart movement supply a mark for modeled execution only. [Prior market quotes](../simulations/2026-11-28-solana-paper/artifacts/market-quotes.json) · [Modeled paper costs](../../src/domain/paper-costs.ts)

| Question | Evidence |
| --- | --- |
| Capital available to trade now | Unverified. The candidate native balance is not spendable or liquid capital |
| Minimum economical trade size | Unavailable. A necessary test is positive after-cost expected gain at usable size after applicable per-trade and allocated recurring costs |
| Observed gross and net trade P&L | No forward trades contributed realized P&L. Total system P&L is unmeasured because recurring costs and deployed inventory are unverified |
| Expected profit or loss per opportunity or completed trade | Completed-trade expectancy is undefined. No valid paired counterfactual for opportunity-level expectancy |
| AI value | Mock parity supports the exercised safety invariants. Incremental net return, true inference cost and realized latency are unavailable |
| Benchmarks and projections | No wallet-grounded comparable net sample versus holding SOL, cash or deterministic baseline. Withheld for 1h, 24h, 7d, 30d and 90d |
| Maximum loss or recovery probability | Unsupported. Route disappearance, concentrated positions, SOL currency moves, recurring costs and irreversible impairment remain possible |

Before any future strategy promotion, predeclare benchmark, sampling universe, safety and economic tolerances with operator approval. Use chronological training and validation and a frozen holdout. Include failed, delisted and trapped positions, paired configurations and common execution inputs. Require a conservative after-cost uncertainty bound and independent forward evaluation under stressed fees, delay and liquidity. Block bootstrap only after dependence structure, sample and regime coverage are sufficient. This campaign assigned no numerical promotion thresholds.
