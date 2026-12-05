# Network capability audit and first execution slices

| Repository | Starting remote main |
| --- | --- |
| [dex-orchestrator](https://github.com/cmarin001/dex-orchestrator/tree/a4d0ca06ec04269ed3cfde0068258cc944b0ac8b) | `a4d0ca06ec04269ed3cfde0068258cc944b0ac8b` |
| [dex-orchestrator-app](https://github.com/cmarin001/dex-orchestrator-app/tree/7bbb58bcaeae040aebfa19c10afd73b8077aa808) | `7bbb58bcaeae040aebfa19c10afd73b8077aa808` |
| [dex-recon-feed](https://github.com/cmarin001/dex-recon-feed/tree/a20cc8d75838acee332711f380cfbde508d352d2) | `a20cc8d75838acee332711f380cfbde508d352d2` |

[PR #34](https://github.com/cmarin001/dex-orchestrator/pull/34) is part of the engine baseline. Baseline build, 238 tests and six simulations passed. All results below are offline. A recorded upstream response, mock RPC, simulated chain, browser fixture and mainnet connection are different sources of evidence.

## Network × operation

**Tested** means end-to-end within the named offline boundary. **Implemented** means the path exists without the corresponding per-network outcome test. **Placeholder** means a tracked identity or presentation path without an enrolled implementation. **Unsupported** means no applicable engine operation. Evidence keys following the table identify the exact boundary.

| Network | Market data | Balance | Quote | Paper execution | Native transfer | Spot swap | Exit | Reconciliation |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Solana | Tested A | Implemented B | Tested D | Tested C | Unsupported | Tested D | Tested C/D | Tested D |
| Ethereum · 1 | Tested A | Implemented B | Tested E | Tested C | Unsupported | Tested E/I | Tested C/E/I | Tested E |
| Polygon PoS · 137 | Implemented A | Implemented B | Tested E | Tested C | Unsupported | Tested E/I | Tested C/E/I | Tested E |
| Base · 8453 | Tested A | Implemented B | Tested F | Tested C | Unsupported | Implemented E | Implemented E | Tested G |
| BNB Smart Chain · 56 | Implemented A | Implemented B | Implemented E | Implemented C | Unsupported | Implemented E | Implemented C/E | Implemented E |
| Arbitrum One · 42161 | Implemented A | Unsupported B | Implemented E | Implemented C | Unsupported | Implemented E | Implemented C/E | Implemented E |
| OP Mainnet · 10 | Implemented A | Unsupported B | Implemented E | Implemented C | Unsupported | Implemented E | Implemented C/E | Implemented E |
| Bitcoin mainnet/testnet | Unsupported | Implemented B | Unsupported | Unsupported | Tested H | Unsupported | Unsupported | Tested H |
| HyperEVM · 999 | Unsupported | Placeholder B | Unsupported | Unsupported | Unsupported | Unsupported | Unsupported | Unsupported |
| Circle Arc · 5042 | Unsupported | Placeholder B | Unsupported | Unsupported | Unsupported | Unsupported | Unsupported | Unsupported |
| Robinhood Chain · 4663 | Unsupported | Placeholder B | Unsupported | Unsupported | Unsupported | Unsupported | Unsupported | Unsupported |

- **A** — [Discovery](../src/tools/discovery.ts), [Recon handoff](../src/orchestrator/recon-refresh.ts), [merge](../src/cache/merge.ts) and [Scanner handoff test](../tests/integration/recon-a-handoff.test.ts). The in-process market path is exercised with provider fixtures. Ethereum recorded-provider evidence is in [Recon fixtures](../tests/integration/recon-b-with-fixtures.test.ts). The separate collector has [EVM v2](https://github.com/cmarin001/dex-recon-feed/blob/a20cc8d75838acee332711f380cfbde508d352d2/contract/v2/README.md) raw pool observations. The [engine client](../src/market-data/recon-feed-shadow.ts) consumes Solana v1 in paper shadow. EVM v2 lacks USD and decimal normalization fields needed to replace the engine's market evidence.
- **B** — [Wallet overview](../src/dashboard-api/wallets.ts), [manifest](../deploy/cicd/addresses.json), and [authenticated manifest and unavailable-balance fixture](../tests/integration/wallet-overview.test.ts). The manifest includes Solana, Ethereum, Base, BNB Smart Chain, Polygon and two Bitcoin script forms. Arbitrum and Optimism have no manifest balance entries. Bitcoin Taproot is a validation-only receive address. Signed native transfer tests use a Native SegWit spending script. Tracked EVM entries can optionally read a public balance with configured RPC and chain-ID validation. A tracked address carries no execution capability.
- **C** — [Paper pipeline](../src/orchestrator/pipeline.ts), [costed ledger fixtures](../tests/integration/phase-ii-paper-ledger.test.ts), [Base simulation](../tests/integration/simulation.test.ts) and [exit watcher](../src/exits/watcher.ts). Profit and loss fixtures on Solana, Ethereum and Polygon include 20 bps fees, 25 bps slippage, a fixed cent cost and journal replay. They model costs without claiming current venue fees, congestion, liquidity impact or realized P&L.
- **D** — [Solana adapter](../src/wallet/signers/solana.ts), [signer tests](../tests/unit/signer-solana.test.ts), and [actual MCP/REST and browser fixture](../tests/integration/hermes-owner.test.ts). Tests cover a sized quote, configured signer policy, mint binding, a timeout and restart, partial and full exits, durable settlement and grant revocation. The browser signs in and exercises the worker with a mock signer. Provider and signing fixtures remain distinct from validator or mainnet evidence.
- **E** — [EVM adapter](../src/wallet/signers/evm.ts), [wallet composition](../src/wallet/config.ts), [live execution](../src/wallet/live.ts) and [two-network fixture](../tests/integration/composable-execution.test.ts). Ethereum and Polygon use the real quote validation, transaction preparation and receipt handling against mocked 0x, RPC and signing. Identical token and account addresses are isolated by chain and separate signer journals. The fixture covers wrong RPC chain, an outage on one route, a lost acknowledgement, a noncanonical block, confirmation depth, restart, entry and close. It exercises the application execution port. Owner operations on Ethereum and Polygon are covered separately by I.
- **F** — [EVM quote transport fixture](../tests/integration/hermes-owner.test.ts). A configured Base execution port returns real worker receipts over owner REST and an independent MCP client. The adapter is mocked and the signer remains disarmed.
- **G** — [Base execution/recovery fixture](../tests/integration/live-intent-e2e.test.ts) proves settlement and replay with a mock chain adapter. It does not exercise a real Base L1 fee quote or a Base RPC.
- **H** — [Bitcoin adapter](../src/wallet/signers/bitcoin.ts), [native worker branch](../src/index.ts) and [Bitcoin Core simulator](../tests/unit/signer-bitcoin.test.ts). The adapter constructs and signs a PSBT, validates the advertised spendable UTXO, fee cap and recipient/change scripts, submits signed bytes to the simulator and reconciles the exact txid after a restart without a duplicate send. Signer serialization and unresolved-intent checks prevent a second intent from acquiring UTXOs while the same account has work outstanding. There is no shared reservation mechanism across processes or accounts. The simulator is not a running Bitcoin Core regtest node or public testnet.

- **I** — [Owner worker and transport tests](../tests/integration/hermes-owner.test.ts) exercise the shared policy from owner REST and delegated MCP to mock signing, entry, a 40% reduce-only sale, full close and the settlement journal for both Ethereum and Polygon. Other EVM networks can return a configured quote, while direct live swap operations return `owner_live_spot_unsupported_for_chain`. The existing strategy execution paths retain their prior network eligibility.

The tracked identities were checked against [HyperEVM](https://hyperliquid.gitbook.io/hyperliquid-docs/onboarding/how-to-use-the-hyperevm), [Circle Arc](https://www.circle.com/pressroom/circle-launches-arc-mainnet-an-economic-operating-system-for-the-internet), [Robinhood Chain](https://docs.robinhood.com/chain/connecting/), and the [0x network list](https://docs.0x.org/docs/introduction/supported-chains). The Arc and Robinhood testnet IDs are 5042002 and 46630. A venue listing doesn't enroll a network in the worker.

## Composition and invariants

Discovery chooses targets. Recon A and Recon B contribute market and security observations. Merge checks provenance, identity and age before Scanner and Rug Check. The decision comes from the existing strategy or operator path. Sizer and worker risk checks still gate execution. Paper uses the virtual position ledger. The live application uses the existing signer, which records reservation and signed identity before submission, reconciles by local identity after ambiguity, and persists settlement before updating positions. The journal remains the source for Logger, Equity Curve, dashboard and MCP projections.

[Domain network data](../src/domain/networks.ts) has no SDK dependencies. The [boundary test](../tests/unit/domain-boundaries.test.ts) keeps domain imports local. Wire validation lives under [schemas](../schemas/). [Execution ports](../src/execution/chain-adapter.ts) separate quote, preparation and delivery. The [worker composition](../src/wallet/config.ts) selects the appropriate factory. An adapter can omit quotes. The EVM adapter checks RPC chain identity, amounts, taker, calldata and code-configured router. The wrapped call must target the current taker contract in the [0x Settler registry](https://github.com/0xProject/0x-settler/blob/master/README.md). Registry reverts or a stale Settler target reject the request. Receipt handling verifies the expected confirmation depth and current block hash. The Bitcoin adapter validates a script and exact satoshis independently of EVM execution. Existing journal keys and event schemas are unchanged.

- **Add a chain.** Verify network ID, fee asset, token decimal behavior, router configuration and finality. Enroll the label and identity in the network registry, bind the SDK chain in the EVM adapter and qualify cost, rejected quote, wrong RPC, confirmations, entry, exit and replay with fixtures. Then qualify the market/security sources, chain-specific paper settings and control reads before enabling it. Set the network's `ownerSpot` capability only after the shared owner flow passes. Changes to provider terms and router contracts need review independently of network registration.
- **Add a model.** Set a new entry in `MODEL_PROVIDER_DEFINITIONS` and an appropriate configured credential reference, mode and budget. Set `MODEL_PROVIDERS` or an owner provider command to enable it, then set the preferred order. The [reasoning registry](../src/providers/composition.ts) only supports the OpenAI-compatible wire protocol in this slice. It reuses endpoint checks, timeouts, schema validation and provider budgets. A native Anthropic Messages adapter would be a separate implementation. A [registry test](../tests/unit/provider-adapter.test.ts) selects two endpoints by config. The deterministic paper fixtures use no model and Jev remains advisory for direct owner submissions.
- **Disable a plugin.** Disable a reasoning provider via the existing owner command and leave remaining routes and budgets in place. Remove a network from new paper admissions using chain routing and preserve marks for existing exits. In live, stop admissions, retain the loaded signer and chain RPC until positions are flat and outstanding transactions reconciled, then replace or retire the worker. A live execution adapter cannot currently be hot-removed.

## Remaining work

| Owner | Required follow-up |
| --- | --- |
| Engine execution | Compose multiple live account/network lanes in one worker with per-lane control, risk, journal, nonce and UTXO ownership. Until then, each live worker retains a single journal-bound chain and account. Separate worker instances require distinct paths, leases and API identities. |
| Engine control | Extend EVM owner entry and exit qualification beyond Ethereum and Polygon, and add managed EVM profile switching. Preserve per-account limits, independent disarm and delegate epoch checks. |
| Engine and Recon Feed | Define and test an EVM v2-to-engine evidence adapter with normalized, timestamped USD and liquidity fields. Keep the current Solana and EVM collector repositories independently deployable. |
| Wallet and operations | Qualify Bitcoin transfer against actual Core regtest, add a typed operator transfer operation and persistent per-outpoint reservations before live wallet sharing. Native BTC trading needs a distinct venue adapter and is unsupported. |
| Providers | Qualify vendor accounts and router deployments, ERC-20 allowances, the security sources and chain-specific fee/finality behavior for production. There is no bridging or automatic cross-chain settlement. |

## Verification record

| Command | Result |
| --- | --- |
| `npm run build` | Passed TypeScript check |
| `npm test` | 250 passed, 0 failed |
| `npm run simulate` | 6 passed, 0 failed |
| `node scripts/generate-harness-policy.mjs --check` | Passed |
| `node --import tsx scripts/compare-api-routes.ts` | Ran successfully and printed the existing plan/runtime gaps |
| `node --import tsx --test --test-name-pattern 'owner REST and independent MCP' tests/integration/hermes-owner.test.ts` | Passed with the actual dashboard checkout and Chromium |
| `node --import tsx --test --test-name-pattern 'polygon owner REST and delegated MCP' tests/integration/hermes-owner.test.ts` | Passed with the actual dashboard checkout and Chromium |

For the browser runs set `VITE_AUTH_ENABLED=false`, `OWNER_APP_CHECKOUT` to the pinned dashboard checkout, and `CHROMIUM_EXECUTABLE` to a local Chromium binary. For the Polygon browser run also set `OWNER_APP_EVM_BROWSER_CHAIN=polygon`. Run the browser commands sequentially because the fixture uses the local dashboard port. Each run uses temporary operator credentials and a mock signer. The browser exercises operator sign-in, risk revision, arm, quote, entry, full close and audit readback. The independent MCP and REST tests also exercise partial reduce-only exits for Ethereum and Polygon. The existing grant-revocation test covers the signing boundary and restart.

The evidence does not include production or testnet transactions. No companion PR is needed for these slices. The dashboard uses the existing operation names and schemas, and the collector contract has no change.
