# Fault campaign and reproducibility

## Scope and results

The supplied inventory has 120 mechanisms × five lifecycle fixtures × four variations, for 2,400 original IDs. Those inputs are preserved byte for byte. The run creates a separate JSONL coverage record for each ID, including the original preconditions and required invariants, provisional domain ownership, implemented injection where applicable and observed result by mode. The original inventory keeps its baseline status. The full catalog oracles include hardware, provider and operational properties that the current fixtures cannot prove.

| Test variant | Scoped passes | Failures | Unrun IDs | Complete catalog cases verified |
| --- | ---: | ---: | ---: | ---: |
| Deterministic / AI off | 6 | 0 | 2,394 | 0 |
| AI with local mock | 6 | 0 | 2,394 | 0 |
| Actual AI provider | 0 | 0 | 2,400 blocked | 0 |

| Original case ID | Exercised behavior | Partial coverage |
| --- | --- | --- |
| `CHAIN-02-PEND-ONE` | A dropped acknowledgment left the same intent pending. A second entry caused no mock send, then the first settled on confirmation | Genuine chain finality, fee reserve durability and independent concurrent work |
| `LEDGER-02-PEND-ONE` | Concurrent reconciliation and restart replay produced one position and one posting | Cross-process contention and complete native-unit accounting |
| `RISK-08-BOOT-ONE` | With exposure and a pending intent, restart plus queued resume preserved reduce-only. The pending intent reconciled while a new entry stayed blocked | Loss budget and high-water recovery, and genuine chain disposition |
| `ROUTE-04-EXIT-ONE` | Failed quote preparation caused no mock send or ledger close. The simulated open position remained through replay | Venue-wide route outage, alert delivery and attributable chain failure costs |
| `INFRA-03-PRE-ONE` | Journal write failure before preparation stopped the mock trade. Restoring writes did not submit it | Real capacity exhaustion, independently confirmed alerts and recovery under load |
| `DATA-06-PRE-ONE` | A watched pool missing from the feed was resolved by direct fixture lookup and evaluated against the existing market policy | Qualified exact-pool observations from a real provider and independent background work under the same fault |

The supplemental regression `DEX-RES-ARM-RESTART-01` demonstrates that an applied approval for a former worker session remains historical and cannot rearm a restarted worker. A pending arm for the former session receives `live_arming_session_mismatch`. A fresh approval is accepted in the isolated fixture. The separate mutation control disconnects only the fake signer's latch and verifies the assertion detects the unauthorized mock send. No real signers or production services are used. Scoped availability findings are limited to mock reconciliation once the receipt becomes known, restart inventory visibility and clean shutdown in forward paper runs.

The AI-off fixture made zero scanner model calls. Its matched local AI fixture specifically exercised the application mode switch and made one mock scanner call per setup. This verifies independence for the paired operations. Paid credentials, Jev, Hermes, contradictory external outputs, real budgets and trading utility have no new campaign evidence here. Fault coverage still needs purpose-built REP/WAVE/compound variations, multi-host fencing, randomized sequences, soak testing and an adversarial AI campaign.

## Control surfaces

The loopback endpoint probe issued 345 REST requests against the registered endpoints, called 314 operator MCP tools over HTTP and called 289 read-only MCP tools over stdio. It was seeded with a prior Base market sample, so it provides control-plane evidence and is separate from the Solana worker. It observed a 202 queued command, an idempotent 200 retry, a 409 conflicting retry, an applied receipt, a missing-signal rejection and denial of arming in the harness. Three worker command failures were captured. A direct test under Auth0 composition returned HTTP 401. That check used fixture credentials and does not establish end-to-end Auth0 token issuance or JWT claims interoperability. A successful schema or tool response is availability evidence for that request only. Full operator-versus-read-only semantics for all 345 routes, deployed API, live-arming transport and real wallet reads remain unverified. [Negative checks and status counts](evidence/surface-summary.json) · [Per-route and tool index](evidence/surface-index.json) · [Protected authenticated integration tests](../../tests/integration/control-api.test.ts) · [Supplemental restart regression](../../tests/integration/resilience-arm-restart.test.ts)

## Reproduction

Run from the repository root with the lockfile dependencies installed. The baseline and final suite both used Node v24.22.3. The executable campaign creates fresh private test directories, passes a limited environment, bounds the child process and requires a TAP success plus an oracle diagnostic before crediting a mapped case. Fixed fixtures control receipt and route state. There is no randomized case ordering and no statistical seed.

```bash
npm run build
npm run lint
npm test
npm run simulate
node scripts/run-resilience-campaign.mjs /tmp/dex-resilience-evidence
git diff --check
git diff --name-status HEAD -- tests schemas prompts docs/prompts
sha256sum docs/resilience/catalog/scenario-catalog.md docs/resilience/catalog/scenarios.jsonl
node --import tsx docs/simulations/2026-11-28-solana-paper/run-worker.mjs solana 75
```

The final full suite ran 195 tests and six simulations, all passing. No previously tracked tests, fixtures, schemas or prompts changed. The two pre-fix regressions are recorded separately. Output timings reflect a shared local host and do not support throughput, service recovery or production SLO claims. The original broad loopback probe was run from the prior simulation scratch workspace. Versioned focused tests cover the key invariants and consent checks. Recreating every recorded broad probe call from the report alone is a remaining reproducibility limitation. [Command results](evidence/verification.json) · [Configuration fingerprint and mode counts](evidence/summary.json) · [Coverage matrix](evidence/coverage.jsonl) · [TAP output](evidence/tap.log)
