# Recon A discovery handoff

The audit starts from main at `02bf1f84b05eaaaf11646d7c368b3c2c0c2978e3`.

At that revision, Discovery queried GeckoTerminal DEX pages and read each pool's base mint, address, creation time, USD reserve, and trailing-hour USD volume. Its candidate target retained the identity and trigger but discarded the observation. The worker then ran list-mode Recon A, which queried a new-pools list, a trending list, or DEX Screener search according to the trigger. It required the same pool and token in those results. Only a watched target could fall back to its exact GeckoTerminal pool. The DEX Screener mark is a separate exact-market read and supplies an indicative USD price.

The worker now carries the discovery observation through to target-scoped Recon A. It verifies the exact chain, pool and base mint, including case on Solana. Date and numeric validation distinguish incomplete observations from valid zeros. Original retrieval time supplies freshness because the upstream response lacks a documented observation timestamp. Missing, incomplete, mismatched or expired evidence triggers an exact-pool request. A valid observation filtered by age, liquidity, or volume stays filtered. The original discovery trigger remains attached. Discovery continues to govern candidate selection, and the standalone list-mode agent remains available.

Recon B, market marks, Merge, Scanner and Rug Check still use their original evidence contracts. Merge independently evaluates the timestamps and provenance of required market fields and security evidence. The market mark is indicative. Execution-quality quotes follow the existing separate quote path.

## Failure interpretation

| Stage | Example | Meaning |
| --- | --- | --- |
| Discovery or exact pool | Network failure, timeout, or upstream HTTP error | Provider could not supply a response. Operational HTTP logs include the status when available. |
| Discovery or exact pool | Malformed JSON, missing values, future creation time, wrong pool or mint | Invalid or incomplete provider evidence. Discovery records counts of invalid or incomplete rows. |
| Target Recon A | Below the liquidity or volume limit, outside the age range | Intentional market filter. |
| Merge | Missing, future, invalid or expired market or security timestamps | Inspect market and security freshness independently. A recent failed market refresh can produce `recon_a_missing`. |
| Scanner or Rug Check | Duplicate, threshold rejection, or insufficient risk evidence | Candidate reached evaluation and was rejected by the existing gate. |

[Historical forward evidence](evidence/forward.json) contains two runs from November 28. Each recorded 14 Solana evaluations, nine `recon_a_missing` and five `stale_recon`. Each also recorded five watched-pool provider-unavailable reasons, one invalid observation and one liquidity filter. These are separate stage counts. They do not identify an HTTP status or establish the current provider state.

## Scanner age compatibility

Scanner admits age **600 seconds and older**. Worker Recon A also caps age at **86,400 seconds**. The table covers every enabled built-in under clean repository defaults. A deployed journal can override enablement and parameters.

| Default strategy | Explicit pool age | Overlap with current worker path |
| --- | --- | --- |
| new-pool-snipe | age < 180 seconds | None |
| new-pair-momentum | age < 600 seconds | None. The upper endpoint is exclusive. |
| breakout-15m, mean-revert-1h, volume-spike, liquidity-influx, holder-growth, whale-accum, dip-buy, range-breakout, rsi-oversold-5m, momentum-ladder, liq-drain-exit, btc-correlation, vol-mcap-ratio, holder-conc-drop, copy-trade | No explicit pool-age window | 600–86,400 seconds. Other strategy conditions still apply. |

Early Momentum Reversal is opt-in. Its validated defaults are 600–86,400 seconds inclusive and overlap. Its token-age and observation prerequisites still apply. History lookback windows in other strategies are independent of pool-age eligibility. No threshold or strategy settings changed.

## Optional collector

[DEX Recon Feed](https://github.com/cmarin001/dex-recon-feed) owns the Go service, the versioned HTTP contract, the canonical fixtures, and its Go CI. The orchestrator runs its paper shadow client against a separately started service when `RECON_FEED_SHADOW=true`. `RECON_FEED_URL` defaults to `http://127.0.0.1:8876`. The worker retains its in-process evidence path regardless of service availability.

The TypeScript tests use the checked-in v1 contract fixtures under `fixtures/recon-feed/v1/`. Copy fixture updates from the collector when adopting a contract change. Building and testing the worker requires only the orchestrator checkout.
