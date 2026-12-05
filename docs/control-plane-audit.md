# Owner control surface baseline

Engine PR #34 was pinned at `48033409eed18e167d9804a57d20e8e27c1e29fd`. Dashboard main was pinned at `aa9435f5261013c4d83847d171f3496195127044`. The existing [registration matrix](hermes-owner-parity.md) enumerates individual operations. The [worker outcome matrix](hermes-owner-outcomes.md) identifies command boundaries and existing worker tests.

| Area | Baseline engine and MCP path | Baseline dashboard path |
| --- | --- | --- |
| Quotes, entries, full and partial exits, cancellation | Working end to end with mock signer on supported Solana operations, via owner-intent inbox, signer and settlement journal. Direct owner MCP with an independent owner identity was missing. | Dashboard-only placeholders in the manual trade page and local store. |
| Positions, audit, performance and signals | Working journal projections through REST and MCP. | Engine read projection exists. Several desks show local state. |
| Strategies, typed parameters, provider enable/order, budgets, routing, modes and risk | Working control-phase registration and worker receipts. | Dashboard-only placeholders for toggles, preferences and parameters. |
| Recon and watchlists | Working candidate projection and worker-owned watchlist writes. Operator-triggered scan is missing. | Candidate read model exists. Watchlist mutation is missing. |
| Jev | Hybrid and paper logic are wired through decision providers, budget and journals. Runtime owner status/revision operations were missing. | Missing. |
| Execution profiles | Worker applies provisioned Solana profiles with flat-settled and chain/settlement validation. | Missing. |
| Emergency, recovery, arming and reconciliation | Working MCP worker operations for supported delegated stops. Independent legacy lockouts had separate REST markers. | Dashboard-only placeholders for emergency commands and arming. |
| Delegate administration | Independent CLI toggles one Hermes lease. Per-client administration and an independent MCP owner principal were missing. | Missing. |


Baseline verification used engine build, tests and simulations and the dashboard's retrieved source tree. The dashboard baseline typecheck failed on missing imports for `ClosedTrade` and `AuditEvent`. The companion change restores those existing type imports. With the original repository fixtures restored, dashboard typecheck, 265 tests and the image build pass.
