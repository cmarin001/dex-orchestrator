# Recon evidence age follow-up

The worker's `stale_recon` reason previously covered both an empty Merge/Cache and a populated snapshot past its TTL. A provider outage or a candidate reaching the worker before its first refresh could therefore look like an expired snapshot. The `merge` audit event now includes independent `evidence_age.market` and `evidence_age.security` observations. Each reports the status and age of its oldest required timestamp, in milliseconds.

| State | Interpretation |
| --- | --- |
| `missing` | There is no snapshot for that side of the matching token and pool |
| `expired` | At least one required timestamp is older than the configured TTL |
| `future` | At least one required timestamp is ahead of the comparison clock |
| `invalid` | A snapshot timestamp passed to the age classifier is malformed |
| `fresh` | Timestamp checks passed. The payload can still lack a required security finding |

Malformed required market fields and invalid provenance still raise the existing error ahead of age calculation. The legacy skip codes, the 60-second watched TTL, the five-minute discovery TTL, and the Rug Check decision are preserved. Regression tests exercise first-read cache absence, expiry one millisecond past TTL, future timestamps, a fresh observation replacing expired evidence, malformed provenance, and repeated provider calls sharing one observation.

```bash
node --import tsx --test tests/unit/recon-evidence-age.test.ts
node --import tsx docs/simulations/2026-11-28-solana-paper/run-worker.mjs solana 76
```

The worker command prints its isolated output directory. Its `audit.jsonl` contains individual Merge decisions and the two evidence-age fields. [Source and tests](../../../src/cache/merge.ts) · [Follow-up evidence](recon-follow-up.json)

## Observed paper result

The paper worker ran for 72.249 seconds and scanned 20 Solana pools. Fourteen evaluation events yielded nine `recon_a_missing` and five `stale_recon` responses. All five `stale_recon` events showed missing market and security snapshots. This follow-up distinguishes the sampled cache absence from expiry, while the older journal cannot retrospectively make that distinction for its own events. Seven market refresh attempts reported five provider unavailable outcomes, one liquidity filter, and one invalid observation. The median observed Recon attempt was 59.3 ms, including short failed attempts. The sample is too small for tail latency or successful-path latency estimates.

No paper fills or closes occurred. Build, lint, 206 tests and six simulations passed. The unchanged scoped resilience matrix was rerun with six partial cases per paired mode and zero complete catalog passes.
