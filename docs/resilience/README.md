# Capital preservation and resilience campaign

**Readiness — suitable for further isolated paper testing. Solana live readiness and positive after-cost expectancy remain unverified.** The 28 November 2026 campaign ran against `main` at `7892f8a5ab6f12f73cfae1255e9fe289de158b57` plus the local changes described here. Earlier simulation material in the workspace was preserved. No deployment, live arming, real signing, broadcast, or transfer occurred.

| Evidence | Result |
| --- | --- |
| Unchanged baseline | TypeScript build and lint passed. 176 tests and six paper simulations passed |
| Catalog campaign | Six scoped scenarios passed per configuration, deterministic and local mock AI. The complete oracles remain unverified. In each mode 2,394 IDs remain `NOT_RUN` |
| Negative oracle control | The duplicate-safety assertion detected a deliberately disconnected protective latch in a test-only fixture |
| Watched-pool regression | Five assertions failed against the base implementation. An exact-pool evidence fallback now passes the regression with identity, age, liquidity, volume and source checks |
| Live-entry restart regression | An old applied approval rearmed the restarted worker in the regression. The patched worker requires a new approval bound to its current session and rejects approvals queued for an older session |
| Wallet | A repository-listed candidate held 0.228840531 SOL at finalized slot 475070731. The deployed endpoint returned HTTP 503. The wallet's identity, reserves and available buying power remain unverified |
| Real-market result | No Solana paper fills or closes in the bounded forward checks. Trade expectancy and AI net contribution are undefined |
| External fault evidence | Zero paid-provider or real signer campaign invocations. No field SLO, RTO, RPO, live route availability or production restart result inferred |

## Evidence and operations

- [Phase II checkpoint and evidence](phase-ii/README.md)

- [Architecture and financial invariants](architecture-and-invariants.md)
- [Fault campaign, status matrix and reproducibility](campaign.md)
- [Incident response, exits and financial recovery gates](recovery.md)
- [Wallet, real market, cost model and uncertainty](financial-validation.md)
- [Gap register and remediation priorities](gap-register.md)
- [Original scenario inventory](catalog/scenario-catalog.md)
- [Run evidence](evidence/)

The fault scenarios use test-only adapters and temporary journals. The public market runs are reported separately. The imported 2,400 IDs are retained verbatim and are never marked passed by their presence in the catalog.
