# Market data and pipeline

## Coverage and timing

Six public GeckoTerminal Solana feeds returned 120 rows and 118 distinct pool identifiers around 14:01 COT, plus 30 DexScreener wSOL pool rows queried separately. GeckoTerminal supplied new pools, trending pools and venue samples for Orca, Raydium, Meteora and Pump.fun. Jupiter Swap v1 returned quotes for SOL/USDC and selected tokens. The worker's built-in discovery scope supports the configured Solana Orca query. Research captured additional venues without expanding production discovery. Deduplication here is by exact pool ID. The worker may deduplicate by mint and count the same pool in multiple successful scans. [Market snapshot](artifacts/market-snapshot.json) · [Discovery implementation](../../../src/tools/discovery.ts)

| Feed | Returned rows | Preliminary age, volume and liquidity screen |
| --- | ---: | --- |
| Recent Solana pools | 20 | Zero passed. Emerging pools included CLOCKMAKER and Stock, sampled before 10 minutes and below the liquidity or volume floors. |
| Trending Solana pools | 20 | Three records passed, including Artcoin, MoonBoy/SPCX and Vicewire/SOL. |
| Orca sample | 20 | Zero passed this new-asset screen. Established SOL/USDC pools were also observed through DexScreener. |
| Raydium sample | 20 | STEADY/SOL passed. |
| Meteora sample | 20 | MoonBoy/SOL passed. This differs from MoonBoy/SPCX by pool. |
| Pump.fun sample | 20 | Zero passed this screen. |

The research filter is 600–86,400 seconds and at least $15,000 in liquidity and $10,000 in one-hour volume. These five rows were **not** worker-approved trades. Market cap and FDV remain separate. A 1970 pool-creation sentinel was stored as unknown age. Volume, reported buys/sells and provider prices are observations, not proof of organic demand, quote liquidity, or a feasible exit. The selected-token checks expose mint/freeze authorities, token program, parsed extensions, reported concentration and RugCheck score where available. A reported score, a null mint authority, or a non-null route does not prove safety at execution. [Selected token risk](artifacts/selected-token-risk.json)

The established Orca SOL/USDC pool used for the benchmark had about $18.0M reported liquidity and a DexScreener mark of $70.40 when captured. That pool is distinct from the Base bridged SOL market in the earlier audit.

```mermaid
flowchart TD
  Feeds["Public Solana pool and price feeds"] --> Scope["Configured chain and venue scope"]
  Scope --> Discovered["Discovery and token deduplication"]
  Watch["Explicit watchlist"] --> Recon["Recon scheduling and market evidence"]
  Discovered --> Recon
  Recon --> Cache["Merge and freshness cache"]
  Cache --> Worker["Candidate loop and scanner"]
```

## Actual pipeline and funnel

| Run | Isolated input and duration | Observed result |
| --- | --- | --- |
| Repository-default policy control | Base-only default, discovery enabled as a startup input, empty watchlist. 238 seconds. This was not the deployed baseline. | 3 cycles. Three successful discovery scans of 20 rows each and one `discovery_unavailable`. No candidate attempt entered the pipeline. |
| Solana forward paper | Applied Solana-only routing to its isolated command inbox. Seven watched pools, strategies mode, 5-second loop. 238 seconds. | 48 cycles, three successful 20-row Orca scans and one discovery failure. 21 failed Recon refreshes across seven unique watched pools. 245 repeated candidate attempts had `recon_a_missing`. No scanner passes, Rug Check, sizing or fills in this worker journal. |
| Base watchlist reproduction | Same bridged SOL/USDC address as the prior audit, discovery disabled, 22 seconds. | Five cycles with an initial stale scan and four `recon_a_missing` skips. The current separate Base new-pool sample contained 12 of 20 records with 32-byte identifiers. |
| Solana targeted diagnostic | Three true current Solana trending targets sent to the existing agent and candidate functions with a trending trigger. Used existing market/risk provider calls, Merge, Scanner and Rug Check in an isolated no-live connection. | Two (Artcoin and MoonBoy) matched and passed Scanner, then both failed Rug Check for missing critical evidence. One matched but was age-filtered. No eligible sizing, intent, fill or exit. |

The 245 attempts represent repeated evaluations of seven pools, not 245 independent opportunities. The worker's REST/MCP funnel correctly counted zero submitted opportunities at its counting boundary. Raw discovery pool counts and missing-Recon attempts need their own metrics. [Forward journal](artifacts/solana-forward.json) · [Targeted traces](artifacts/targeted-recon.json)

```mermaid
flowchart TD
  Worker["Seven watched pools and 245 repeated attempts"] --> Missing["245 attempts blocked at Recon and Merge"]
  Diagnostic["Three current trending targets"] --> Age["One filtered on age"]
  Diagnostic --> Scanned["Two passed Scanner"]
  Scanned --> Risk["Two Rug Check failures"]
  Risk --> Outcome["Zero strategy admissions, sizes or fills"]
```

```mermaid
sequenceDiagram
  participant M as Market agents
  participant C as Merge and cache
  participant P as Candidate pipeline
  participant R as Policy and risk
  participant J as Ledger and audit
  M->>C: Recon A market and Recon B security evidence
  opt Configured social path
    M->>J: Recon C observation
  end
  C->>P: Validated or incomplete snapshot
  P->>R: Scanner then deterministic Rug Check
  alt Gates pass
    P->>R: Strategy eligibility, optional decision review and sizing
    P->>J: Executor, Logger and Equity Curve events
  else Gate fails
    P->>J: Rejection with stage and reason
  end
```

Recon A and B, Merge and Scanner were exercised against real inputs in the targeted diagnostic. Recon C did not run without configured social credentials and model-enabled operation. No candidate hit Sizer, Executor, Logger or Equity Curve as part of a natural real-data fill. Existing fixture tests exercised later gates and a full paper fill. For the targeted candidates, `rug-check` audit status `ok` means callback success. Verdict was `FAIL`. The recorded cause was `ambiguous critical evidence`: mint and freeze checks were available, but confirmation of renounced authority, LP protections and sellability was missing. [Agent code](../../../src/agents/rug-check.ts#L11) · [Worker sequencing](../../../src/orchestrator/pipeline.ts#L92)


```mermaid
flowchart TD
  Row["Fresh Scanner candidate"] --> Inputs["Chain and pool bound critical evidence"]
  Inputs --> Gate{"Deterministic Rug Check"}
  Gate -->|Fail or unknown| Reject["Reject before sizing"]
  Gate -->|Pass| Policy["Strategy, chain and risk limits"]
  Policy --> Approval["Required approval and quote validation"]
  Approval --> Ledger["Paper intent and ledger"]
```

## Early-token feasibility

One of six real quote probes had an entry route and no matching reverse quote for the observed output size. The others returned lower SOL values on the reverse quote. This sample cannot distinguish manipulation from organic growth or estimate false positives. Headline liquidity, volume, holder counts and a buy quote are insufficient. Early Momentum Reversal requires newer, richer evidence, including enough chronological market features and paired sizing-specific executable quote evidence. The capture did not provide that prospective feed, so the strategy was not promoted, force-enabled, or scored as profitable. Archiving abandoned and drained pools, quote attempts including failures, later outcomes and venue-specific locks is needed to measure the strategy. [Existing strategy](../../../docs/early-momentum-reversal.md) · [Quote evidence](artifacts/market-quotes.json)
