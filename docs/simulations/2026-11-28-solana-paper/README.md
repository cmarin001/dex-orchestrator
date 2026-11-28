# Solana paper and financial validation

Run on 28 November 2026, Colombia time, against commit `7892f8a5ab6f12f73cfae1255e9fe289de158b57` from a clean `main`. All runtime experiments used isolated paper state. Wallet queries were read-only. No financial transaction was constructed for submission, signed, or broadcast.

**Readiness: Not operationally ready for Solana trading.** Suitable for continued isolated paper validation after the two entry blockers are addressed. The run establishes neither profitable expectancy nor the current deployment's buying power.


```mermaid
flowchart TD
  Research["Offline replay and quote observations"] --> Evidence["Public market evidence"]
  Evidence --> Workers["Isolated paper worker and agent diagnostics"]
  Workers --> Report["Paper journals and decision traces"]
  Report --> Surfaces["Loopback REST and read-only MCP"]
  Report --> Analysis["Funnel, risk and financial assessment"]
  Wallet["Read-only finalized wallet queries"] --> Analysis
```

| Read next | Contents |
| --- | --- |
| [Executive summary](executive-summary.md) | Answers to the capital, funnel, return, risk, and readiness questions |
| [Wallet and deployment baseline](wallet-baseline.md) | Evidence of the address balance and the missing production identity |
| [Market data and pipeline](market-and-pipeline.md) | Public Solana coverage, agent sequence, real candidate funnel, and early-token evidence |
| [Execution, performance and projections](financial-validation.md) | Quotes, historical strategy replay, costs, sensitivity, accounting, and unsupported projections |
| [Controls and stress](controls-and-stress.md) | REST/MCP semantics, operating modes, safety and stress tests |
| [Gaps and remediation](gap-analysis.md) | Root causes, reproduction, proposed boundaries, and required regression evidence |
| [Reproduce this run](reproducibility.md) | Commands, assumptions, input provenance, checksums, and capture limitations |

The [artifacts](artifacts/) contain public market snapshots, closed OHLCV, quote observations, candidate traces, the paper journals, historical strategy replay and sensitivity results. Individual wallet holdings and wallet-specific quotes stay out of the repository. The [earlier Base exercise](https://chatgpt.com/library?file_id=libfile_71290f6cb0908191b4f86177de0beb6b&account_id=personal) informed the reproduction.
