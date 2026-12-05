# Shared owner control

The [dashboard companion PR](https://github.com/cmarin001/dex-orchestrator-app/pull/6) and [engine PR #34](https://github.com/cmarin001/dex-orchestrator/pull/34) ship independently. Neither deploys or changes a production worker. See the [baseline audit](control-plane-audit.md), [registration and dashboard route matrix](hermes-owner-parity.md), and [worker outcomes](hermes-owner-outcomes.md).

## Command contract

`src/control/operations.ts` defines names, input schemas, descriptions, read/write capability and invocation for both transports. An authenticated dashboard loads `GET /api/v1/control/operations` to render the contract. It makes a server-side `POST /api/v1/control/operations/<name>` with the operation's input object. MCP registers the same named operations and schemas. The API, MCP, and dashboard do not execute trades or infer fills.

Workers consume the durable inbox and apply the existing pipeline, chain, wallet, risk and execution checks. A mutation received by the worker is distinct from settlement. `get_receipts_request_id` reads configuration/control receipts, while `get_execution_status` reads quotes, positions, transaction outcomes or reload acknowledgement. Reuse the original request ID after an interrupted response. The worker journal records actor, request, chain outcome, and a positive or ambiguous broadcast acknowledgement. `outcome` distinguishes submitted, reconciliation required, settled, rejected, and canceled without changing existing state values.

Owner-only identity administration uses the shared registry and is absent from delegate catalogs. Creating a delegate records a caller-provisioned bearer digest with access initially OFF. Access ON starts a new epoch and does not arm the engine. The HTTP layer rechecks that epoch after an in-flight call and the worker rechecks it before accepting queued work and at signer boundaries. OFF invalidates only that delegate's authority. Reconciliation of sent intents uses the wallet journal. If the revoked delegate held the current live arm, another authorized actor can arm the worker again explicitly.

The Jev adapter remains a decision provider. `configure_jev` updates or disables the typed trading and paper-review policies, or toggles a provisioned shadow profile and the worker confirms it after reload. `get_jev_status` returns redacted effective settings and recent Jev decision events. Missing trading-provider credentials still hold Jev-gated discretionary entries. Direct submissions, owner controls, and protective exits do not wait for a new Jev review.

## Staging setup and verification

Provision a separate long random `ENGINE_OWNER_TOKEN_FILE` for the dashboard API and the dedicated owner MCP listener. Share the grant registry location and environment label (`ENGINE_DELEGATES_FILE`, `ENGINE_CONTROL_ENVIRONMENT`) across REST, MCP and worker. REST and MCP need to atomically update the grant registry, and the worker needs read access. Keep grant records, the owner token, signer material and provider keys outside the browser. Set `DEX_ENGINE_OWNER_TOKEN_FILE` on the dashboard server to the engine-owner credential and retain the existing operator sign-in credentials. A delegate brings an independently provisioned bearer and supplies only its SHA-256 digest to `create_delegate`.

Redacted, loopback MCP client example after starting the listener with `MCP_PROFILE=engine-owner` and `npm run mcp -- --http`.

```json
{
  "mcpServers": {
    "dex-engine": {
      "url": "http://127.0.0.1:8788/mcp",
      "headers": {"Authorization": "Bearer <OWNER_OR_ENABLED_DELEGATE_TOKEN>"}
    }
  }
}
```

Run TypeScript, unit/integration, simulation and contract parity checks from the engine:

```sh
npm run build
npm test
npm run simulate
node --import tsx scripts/generate-hermes-owner-parity.ts --check
```

Run `npm run typecheck`, `npm test` and `npm run build:image` in the dashboard. For the joint browser/engine fixture, install the dashboard's dependencies and Playwright Chromium, then run from the engine:

```sh
OWNER_APP_CHECKOUT=/path/to/dex-orchestrator-app \
  node --import tsx --test --test-name-pattern='owner REST and independent MCP' \
  tests/integration/hermes-owner.test.ts
```

Set `CHROMIUM_EXECUTABLE` only when using an existing Chromium executable. The browser fixture signs in through the actual dashboard, changes risk, arms a mock-backed Solana worker, quotes, submits, closes and reads the persisted audit. An independent MCP client executes the same worker operations. Tests cover an unavailable Jev provider, two independent delegates, and revocation while preparing to sign and between queue intake and drain.

## Remaining gaps and owners

| Operation | Reason | Owner |
| --- | --- | --- |
| Live direct quote, entry and partial close on other chains | The direct worker execution path currently requires configured Solana spot. Unsupported execution returns `owner_solana_spot_not_configured`. | Engine execution adapters |
| Paper partial closes and cross-chain, different-signer or different-settlement moves | Those position/ledger transitions are unavailable. Execution profile changes require a compatible flat, disarmed and reconciled worker. | Engine execution adapters and deployment |
| Force Recon ingestion on demand | Recon publishes scheduled candidates and supports watchlist, token rejection and funnel reads. There is no worker command to force a scan. | Engine Recon |
| Edit Jev shadow profile internals or inspect the independent shadow dataset | Both interfaces can toggle an owner-provisioned shadow profile. The shadow journal location and its policy remain provisioned settings, and shadow training records stay in their separate journal. Standalone review is not exposed. | Decision-provider configuration |
| Release legacy independent safety markers or stale host locks | Existing legacy markers and lockfiles are outside the delegate action surface. Routine owner and delegate stops sent through the new control path have worker recovery operations. | Operations owner |
| Signer secrets, credentials and infrastructure | The owner provisions separate credentials and filesystem/service access. The contract exposes redacted metadata, not raw keys, a filesystem, a shell, or repository writes. | Operations owner |
