# Phase II Solana viability and resilience checkpoint

The base was clean on `main` at `38c88261ad32e33e7ddc60e52007a95f6c4ebcc5`. The Phase I fixes and artifacts were already on GitHub. The checkout was reconstructed from that branch after workspace maintenance. This checkpoint uses isolated paper journals, public RPC reads and quote GETs. No transaction was constructed for submission, signed with a wallet key, broadcast or deployed. Tests from the unchanged suite can exercise ephemeral fixture keys.

## Results by capability

| Capability | Status | Evidence and remaining work |
| --- | --- | --- |
| Active wallet and buying power | BLOCKED | The published candidate held 228,840,531 lamports at finalized slot 475151772. Two legacy and five Token-2022 accounts had positive amounts. Neither program showed canonical USDC. The deployed wallet binding, reserves, liquidation value and active configuration are unavailable. The earlier hosted 503 was not reproduced because this checkout contains no authorized endpoint target or deployment access. The 503 cannot be attributed to auth, RPC, or the wallet adapter from the old report alone. [Wallet snapshot](wallet-snapshot.json) |
| Solana pool and route evidence | PARTIALLY_VERIFIED | The read-only Orca check verified owner, layout, Whirlpool PDA, mint pair and nonzero active liquidity. Jupiter returned a one-leg quote at the requested amount but its pool did not match. The verifier deliberately leaves transaction simulation and sellability unknown. Token-2022 and other venues remain unsupported by this diagnostic. [Probe](solana-evidence.json) |
| Rug Check admission | BLOCKED | The live path still uses the EVM-bound honeypot normalizer, so it cannot affirm a positive Solana result. Solana renounce and pool-specific LP-lock evidence also require explicit verified mappings. A quote alone never sets the admission field. Current deterministic checks blocked all four real-market Rug Check evaluations. [Normalizer](../../../src/tools/recon-evidence.ts) |
| Recon refresh | PARTIALLY_VERIFIED | The old watched scheduler used a 60-second or five-minute interval against a 60-second TTL. The discovered scheduler retried after 10 minutes and then stopped against a five-minute TTL. Refresh now starts nominally at 45 seconds and 225 seconds, independent of the discovery cadence. Current work can still consume headroom when multiple providers are slow. A missing critical flag blocks entry but does not by itself evict and reject that token for the process lifetime. Explicit adverse evidence still rejects. New-pool age limits are unchanged. |
| Controlled trade lifecycle | PARTIALLY_VERIFIED | Existing paper simulations passed. Additional costed paper fixtures exercise entry, repeated evaluation, stored open inventory, profitable and losing full exit and journal reconciliation. Recon C for a live social provider and partially settled wallet exits were not newly validated. |
| Mainnet forward | PARTIALLY_VERIFIED | Baseline produced 60 seconds of journaled activity, only a Base discovery scan and no clean-stop record. The patched run recorded 103.5 seconds, 20 Solana pools scanned, 56 evaluations of seven distinct pools, and zero fills or closes. It also performed an initial Base scan before applying isolated Solana routing. [Forward summary](forward-summary.json) |
| Exits and technical recovery | PARTIALLY_VERIFIED | Existing deterministic stop and isolated scoped tests verify mock pending confirmation, duplicate reconciliation and residual inventory when an exit quote is missing. Missing route retains the position. Independent certainty across hosts, durable fee reservations, partial settlement, actual alternate routes and real exit liquidity remain unverified. |
| Financial recovery | UNVERIFIED | Existing risk latches and session-bound entry are the controls observed. There is no validated quarantine-to-reentry state machine or real drawdown recovery distribution. No increase in exposure or relaxation of policy was introduced. |
| AI independence | PARTIALLY_VERIFIED | Existing suite and paired fixture tests validate deterministic controls with AI off and local mock. Existing tests include budget exhaustion, capability routing and delayed Jev advice. No real-provider advantage, actual inference costs, or production outage behavior was measured. |
| Approval rollback | BLOCKED | New stamped records contain optional `worker_session_id`. The prior strict reader rejects the new shape. Removing the stamp for downgrade could expose historical live approvals to a replaying worker. Safe mixed-version and automated downgrade are not established. Preserve original audit and pending files, disarm before any rollback, and use an isolated migration rehearsal. [Record schema](../../../src/control/commands.ts) · [Phase I invariants](../architecture-and-invariants.md) |
| Auth0 direct MCP | BLOCKED | Source still passes the empty bearer value in Auth0 HTTP mode, which the direct HTTP guard rejects. The unchanged suite verifies legacy HTTP and read-only migration mechanisms. No authorized issuer test credentials, deployed configuration or end-to-end supported Auth0 contract were available. [Composition](../../../src/mcp/server.ts) · [HTTP transport](../../../src/mcp/http.ts) |
| Fully passed resilience catalog | UNVERIFIED | All 2,400 original identifiers are preserved. Six partial evaluations per deterministic and mock AI mode, zero failures in the exercised scope, 2,394 unrun in each mode, zero fully passed. Real-provider mode has 2,400 blocked registry placeholders pending applicability review and authorized testing. Execution coverage is 0.25% of 4,800 paired rows. Assertion coverage is unmeasured. [Coverage](scenario-coverage.json) |

## Funnel, timing and boundaries

A subsequent diagnostic run distinguishes fresh, missing, expired and future-dated Merge inputs without changing the skip codes. [Recon follow-up](recon-follow-up.md)

```mermaid
flowchart TD
  Market["20 Solana pools scanned"] --> Candidates["56 evaluations across seven watched pools"]
  Candidates --> Missing["36 missing Recon A"]
  Candidates --> Stale["16 stale or absent snapshots"]
  Candidates --> Risk["4 Rug Check rejections"]
  Missing --> None["0 paper fills"]
  Stale --> None
  Risk --> None
```

The scanned pool and watched-pool counts have different denominators. The historical `stale_recon` result combines initial cache misses, absent security data and expired snapshots. The pre-fix trace does not distinguish which condition caused each of the five historical rejections. During the patched run, direct lookups reported two provider failures, two liquidity filters, one age filter and one invalid response. One target returned a fresh market and security snapshot but could not satisfy Rug Check. Seven Recon attempts took roughly 70–8,189 ms in this sample. No reliable p95 or p99, full stage timing, or isolated provider comparison follows from seven observations and no fills.

```mermaid
flowchart TD
  Pool["Finalized RPC accounts"] --> Facts["Pool identity and mint findings"]
  Quote["Size-specific direct quote"] --> Route["Exact pool and amount validation"]
  Facts --> Gate["Separate sellability assessment"]
  Route --> Gate
  Sim["Missing verified unsigned execution evidence"] --> Gate
  Gate --> Block["Sellability unknown; Rug Check stays closed"]
```

To promote evidence, a runtime adapter still needs venue-specific vault identity and spendable liquidity, relevant account and token extensions, matched entry and exit intents, quote freshness and minimum output, and unsigned simulation tied to exact pool and observed before/after balances. Pool-specific LP evidence cannot inherit a generic provider score. Transfer fees and hooks cannot be inferred merely from decimals. The diagnostic does not enter the runtime authorization path.

## Economics and readiness

Six public SOL/USDC size-specific round trips were sampled remotely. Their reverse leg uses the minimum return amount of the first quote. With hypothetical **10,000 lamports** of additional unquoted costs and both minimum-output constraints, modeled proceeds would need to improve by **200 bps at 0.001 SOL**, **110 bps at 0.01 SOL**, and **103 bps at 0.05 SOL**. This is sensitivity to slippage limits and assumed costs. It excludes uncertain operating expenses, fee reserves and failure costs, and it says nothing about wallet affordability or expected market movement. [All sizes and cost assumptions](cost-analysis.json)

No completed forward trades occurred. Realized trading P&L had no trade contributions. System-level net P&L, wallet equity, win rate, trade expectancy, confidence intervals and best strategy are unknown. The previous historical replay reproduced byte-for-byte for the published inputs. Its cases lacked historical risk, liquidity and executable-quote proof, so it cannot rank strategies across the 1-, 7-, 30- or 90-day windows. No candidate strategy has newly earned promotion out of paper quarantine. [Strategy metrics](strategy-metrics.json) · [Forecast availability](financial-projections.json)

This checkpoint supports isolated paper engineering. Solana live consideration requires a verified wallet and settlement inventory, complete on-chain evidence, quote/fee/rent and expiry accounting, sell-side simulation with exact route binding, independently tested uncertain and partial settlement, multi-host fencing and crash exercises, and representative after-cost performance against cash and SOL benchmarks.

## Reproduce

```bash
npm ci
npm run build
npm run lint
npm test
npm run simulate
node scripts/checkpoint-resilience-campaign.mjs /tmp/dex-phase-ii-campaign
NODE_USE_ENV_PROXY=1 node --import tsx scripts/check-solana-pool-evidence.mjs
NODE_USE_ENV_PROXY=1 node scripts/check-solana-wallet-candidate.mjs
NODE_USE_ENV_PROXY=1 node scripts/check-solana-roundtrip.mjs
node --import tsx docs/simulations/2026-11-28-solana-paper/run-worker.mjs solana 105
node --import tsx docs/simulations/2026-11-28-solana-paper/replay.mjs
```

The existing worker helper creates private directories and strips credentials before starting the paper worker. The wallet/quote scripts return aggregate public observations and accept no signing input. A repeated scenario command reuses the scoped campaign for the same source fingerprint. It does not supply the missing scenario executors. Use [the restored root prompt](../catalog/codex-resilience-prompt.md), unchanged catalog, [registry](scenario-results.jsonl) and [scope evidence](scoped-campaign.tap) to resume. [Machine-readable remaining work](remaining-gaps.json) · [Run manifest](run-manifest.json)

Reference material for the adapter and its limits is available from [Solana RPC](https://solana.com/developers/docs/rpc/http/getmultipleaccounts), [Solana unsigned simulation](https://solana.com/developers/docs/rpc/http/simulatetransaction), [Orca's account implementation](https://github.com/orca-so/whirlpools/blob/main/programs/whirlpool/src/state/whirlpool.rs) and [Jupiter's quote contract](https://developers.jup.ag/docs/api-reference/swap/v1/quote).
