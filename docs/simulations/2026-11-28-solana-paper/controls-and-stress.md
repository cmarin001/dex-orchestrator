# Controls, operating modes and stress

## REST and MCP observations

Two complementary checks were performed on the current commit.

| Scope | Measured outcome |
| --- | --- |
| Actual Solana paper journal through loopback REST | Health reported paper and a readable journal. Authenticated positions returned zero items. Chain routing returned Solana and the isolated chain mutation receipt was applied. Audit and funnel queries returned. Unauthorized position reads returned 401. The local wallet reader returned `fundable: false` with balance unavailable. |
| Actual Solana paper journal through MCP stdio | Official MCP client connected to the application harness. Status, positions, chain and funnel calls returned. The live-entry control was not advertised. |
| Seeded endpoint sweep on isolated files | Reran all 345 REST handlers, 314 legacy operator MCP HTTP tools, and 289 MCP stdio harness tools with the prior lab dataset. 320 REST calls returned 200, 25 returned 202. All advertised tools responded. The sweep's positions and filled trades were synthetic and used the earlier Base market mark. |
| Side effects and controls with test state | 41 queued commands applied and three were rejected. Both live arms on a paper worker and an unknown signal approval were rejected. Repeating a pause with its original request ID was idempotent. Reusing that ID for another action conflicted. Safety states progressed through reduce-only to disarmed. |
| MCP transport negative tests | No bearer returned 401. GET returned 405. A browser origin returned 403. An unbound path returned 404. The read-only harness denied the control. Direct Auth0-only HTTP returned 401 from the empty-token handler. |
| Production | Public hosted probes returned 503 from this execution network. No production operations, certificates, wallets or signed tokens were exercised. |

An HTTP success or queue receipt does not imply trade execution. The sweep's actor and state were isolated. The endpoint matrix includes representative valid requests, safety and authorization negatives. It does not establish all input combinations, deployed identity binding or fill economics. [Per-endpoint artifacts](artifacts/surface-coverage.json) · [Wallet route](../../../src/dashboard-api/routes.ts#L201) · [MCP transport](../../../src/mcp/http.ts#L8)

## Operating modes

Four independent Solana paper workers used the same one-pool watchlist and default financial risk controls, empty credential environment, a five-second loop and roughly 20 seconds of observed journal time. Each completed four cycles and no fills. Recon results had not completed in these short mode runs. There were no AI calls, modeled human approvals, or creative policy exceptions. Hybrid had no Jev or optional advisory configured. These observations confirm boot and paper isolation across modes, not economic parity.

Existing integration suites exercised deterministic strategy fill with zero inference calls, model budget exhaustion, human approval durability, typed Jev failure/timeout/identity handling, and Hermes tooling boundaries with fixture inputs. The live assessment did not invoke paid decision providers or assume that a no-trade mode outperformed another. [Mode journals](artifacts/mode-journals.json) · [Mode runtime](../../../src/mode/runtime.ts)

## Stress results and their limits

| Stress | Experiment and result |
| --- | --- |
| Stale or missing snapshots, depleted equity, changed risk, duplicate attempts | Node baseline ran guards for stale equity, missing mint and excessive slippage, expiry while Executor runs, concurrent paper fills, and risk changes in flight. Each rejected or serialized as specified by the test. |
| Missing exit and liquidity | Real quote-only request for one sampled token had no reverse route. Existing early-momentum unit tests cover liquidity loss, stale or unavailable withdrawal evidence and sell-route denial. The lab did not force a quote or simulate recoverable value when no route existed. |
| Price collapse, slippage, and fees | Conditional sensitivity uses an observed young-token quote ratio. It contains large price-drop, fee and per-side stress inputs. Fixed assumed fees are subtracted once. Impact already present in observed route outputs is not charged again. |
| AI outage or budgets | Existing integration tests exercised required decision rejection and AI budget degradation. Credentialed real inference latency, expense and uplift remain unmeasured. |
| Failed transactions, duplicates and incomplete reconciliation | Offline fixture adapters tested an already-pending entry replaying without a second broadcast, disarm before signing, and protective exits in reduce-only. These tests do not transmit to a real financial network. |
| RPC and provider outages | One discovery failure occurred in each concurrent forward worker. Other scans completed. Some public wallet RPC queries denied access while a second provider could return balances. Real RPC interruption during Solana order settlement and live-account netting was not tested. |
| Repeated losses, delayed execution, tail risk and insufficient balance | Risk limits and queued safety actions were validated by fixtures. A representative sequence of losses, real confirmation delays, liquidity-at-size and enforced post-fee buying power were not measured in the forward samples. Treat maximum downside as potentially total allocated exposure plus fees when exits fail. |

The full suite recorded 176 passing tests and the dedicated simulation command recorded six passing fixtures. Success protects specific tested properties. It does not establish that the system prevents uncontrolled loss after liquidity vanishes. [Sensitivity grid](artifacts/sensitivity.json) · [Safety tests](../../../tests/integration/safety-controls.test.ts) · [Reconciliation tests](../../../tests/integration/live-intent-e2e.test.ts)
