# Hermes owner profile

`hermes-owner` is a separate opt-in MCP profile for an engine owner. The dedicated bearer authenticates the principal recorded as `hermes-owner`. After authentication and worker grant validation the profile can read the engine, change owner-editable controls, arm a configured live worker for its current session, and initiate spot entries and exits. Manual requests do not need a signal, a strategy vote, or a second human approval.

## Capability audit at the starting revision

Engine `main` was pinned to `eeeaa56df94e65dfef216a17b0e963dd5a634b81`. Dashboard source was inspected at `cmarin001/dex-orchestrator-app@aa9435f5261013c4d83847d171f3496195127044`. “Implemented” below means a registered handler has a downstream consumer and concrete effect. A queue receipt only establishes durable intake. Dashboard findings are source traces from `src/desk/pages/control.tsx`, `src/desk/store.ts`, `src/desk/engine.tsx` and the orchestrator view mapping. No production sessions were exercised.

| Capability | Starting status | Request to persisted outcome |
| --- | --- | --- |
| Health, status, risk, candidates, positions, equity, audit, trades, performance, funnel, chain and wallet reads | Implemented | REST `routes.ts` and MCP `tools.ts` use `ControlService` and journal projections. Wallet balances use the public address manifest and optional configured balance RPCs. The dashboard refreshes an engine view and maps backend state when connected. |
| Entry pause/resume, discretionary exit pause/resume, live entry arm/disarm, token rejection | Implemented in engine | REST and legacy writable MCP submit to `Inbox`. `WorkerControls.drain` validates and journals the applied action. Entry and exit gating and Recon rejection consult worker state. Live arming expires on restart. Dashboard buttons do not send commands. |
| Risk revision | Implemented in engine | Control inbox → `appendRisk` and attributed journal receipt → risk reader → entry risk checks and signer revision checks. The dashboard risk button only creates a local receipt. |
| Mode, strategies enable/disable, parameters and reload, provider toggles/order, chain routing, budget | Implemented in engine | REST/MCP → `phase3` → worker validates against registry/revision and configured wallet chain → config revision journals and control journal → settings, provider router, budget and strategy runtime. The dashboard actions do not persist worker configuration. |
| Signal approval/rejection | Implemented in engine | REST/MCP → inbox → `ControlPlane` validates the pending signal and expiry → control journal → signal re-evaluation and possible consumption/expiry journal events. A decision by itself does not initiate a swap. |
| Existing request to exit | Implemented as a watcher request | REST/MCP resolve one open position with an exit policy → worker records priority → watcher obtains market evidence → paper close or serialized live exit and settlement. A command receipt cannot prove it closed. |
| Emergency stop, signer disarm, flatten | Implemented in REST | Authenticated safety endpoints persist attributed files. The worker and signer consume the markers at runtime and the watcher requests eligible exits for flatten. The buttons in the dashboard store do not invoke these routes. |
| Watchlist mutations | Catalog-only | The harness lists routes/tools. The worker used startup `WATCHLIST`, discovered pools and open positions. This PR adds durable watchlist upsert/removal and a read projection. Open positions continue to be monitored. The worker watches one pool per mint and chain. |
| Explicit reconciliation and execution status by request | Catalog-only or missing | The worker periodically reconciled live journal intents. The catalog's explicit reconciliation action had no worker command. This PR adds an explicit worker pass with before/after pending counts and status correlated to the original request and transaction. |
| Manual quote, entry, exit swap and position close | Missing as an owner execution interface | The dashboard's preview returns empty numerical placeholders and manual submit records a refusal locally. This PR adds typed MCP requests with journal-backed results. Existing execution is reused for settlement. |
| Breaker reset, arbitrary wallet transfers or host reconfiguration | Missing from the interactive engine | The dashboard breaker-reset button does not send a request. The worker breaker uses its configured cooldown. Deployment boot settings and safety marker removal are operations tasks. The separate bootstrap Bitcoin native transfer path is not an interactive spot command. |

[Generated route and tool matrix](hermes-owner-parity.md) includes every registered owner MCP tool, including the engine's redacted introspection metadata. The generator verifies RPC registration and counterpart REST routes and accounts for health probes, legacy aliases and the SSE transport. Findings about legacy controls used source traces and the repository's offline suites. The new paper and live intent paths were exercised over Streamable HTTP.

## Execution and status

Supply a unique, stable `request_id` for every owner request. Retry with the original ID and payload. An ID reused with a different payload is rejected. A live entry queued for an earlier worker session cannot start after restart. An already-persisted intent continues through reconciliation under its original attribution.

| Tool | Required input alongside `request_id` | Worker outcome |
| --- | --- | --- |
| `set_watch_target`, `remove_watch_target` | `target` with `chain`, `token` and `pair` | Applies to the watched set when drained and is restored from the journal. `get_watchlist` includes token rejections. |
| `request_quote` | `side: entry`, `target` and integer `size_cents`; or `side: exit` and `run_id` | `quoted` with a paper indicative mark, a modeled paper liquidation quote for a managed position, or a provider quote from the configured Solana or EVM adapter. Direct live swaps are covered on Solana, Ethereum and Polygon. |
| `submit_entry_swap` | Exact `target` and integer USD `size_cents` | Paper fill or configured live Solana, Ethereum or Polygon entry. The exact requested size must fit current policy, including portfolio capacity, allocation, liquidity, risk and position limits. Invalid or unavailable evidence can reject it. |
| `submit_exit_swap`, `close_position` | Open position `run_id` | Prioritizes a full close using the watcher and the applicable paper or live execution path. `awaiting_exit` may persist if fresh exit evidence or signing eligibility is unavailable. |
| `reconcile_transactions` | No other fields | Checks outstanding live intents through the existing signer without broadcast and records `pending_before` and `pending_after`. |
| `get_execution_status` | Original `request_id` | Returns `queued`, `rejected`, `quoted`, `pending_reconciliation`, `paper_fill`, `paper_close`, `live_fill`, `live_close`, or another journal-backed outcome with gaps and signature when available. |

Watch targets need market and security evidence before entry. A new target can take a refresh cycle to warm up. Manual entries keep deterministic Scanner, Rug Check, configured chain scope/allocation, risk, sizing, exit policy and execution checks. Strategy-selected weighting and signal approval apply to strategy orders. For live entries, the signer reserves spend, validates and simulates the transaction, then records the signed identifier before network submission. The public quote preview is independent of the execution quote and confers no permission to sign. The live adapter re-quotes, simulates and checks token deltas against the executable intent. A signed or pending state is distinct from a fill. If a close converges on an order that settled independently, status can report `closed_elsewhere`. A settled failure is final for its request ID.

The worker applies the same on-line risk, chain, budget and strategy edits available to REST operators. The independent owner provisions wallet, settlement and provider credentials. The active profile and limits can be applied through MCP from the provisioned Solana profiles while the worker is flat, disarmed and settled. The worker records `profile_loaded` after reloading under the existing journal lease. A new live entry arm applies to the new worker session. Live entries can be disabled via `set_live_execution` with `enabled: false`, with protective exits still eligible. `disarm_signer` also blocks exits and requires the explicit tool input `confirmation: "DISARM"`. This acknowledgement is part of the authenticated command and requires no separate approval.

## Owner access switch

The switch defaults to OFF. Run these commands as the independent owner with `HERMES_OWNER_GRANT_FILE`, `HERMES_OWNER_ENVIRONMENT` and the provisioned `HERMES_OWNER_MCP_TOKEN_FILE` set.

```sh
npm run hermes:access -- status
npm run hermes:access -- on
npm run hermes:access -- off
```

ON exposes the registered owner surface as a unit. Both [matrices](hermes-owner-outcomes.md) document capabilities and evidence. An ON command does not arm trading, start a worker, or queue an order. Hermes can send a separate arm command using the same access without human approval. The runtime switch stays outside MCP.

OFF denies MCP requests, invalidates the access epoch and its trading arm, and stops associated unbroadcast swaps. The worker continues reconciling swaps already handed to the network. The next ON creates a fresh epoch for the same credential. Queued commands and retry IDs from the revoked epoch cannot be reactivated. An applied pause or stop remains in effect until explicitly recovered. A new epoch can issue new recovery requests for the same Hermes principal, subject to independent owner locks and settlement checks.

Use an owner-writable directory outside the inbox for the switch record. On Linux, an owner-controlled setgid directory with the daemons' read-only group allows atomic replacement of the group-readable record. The CLI creates an adjacent lock during updates. If an interrupted CLI invocation leaves the lock, verify that no switch command is active before removing it. Existing grant files without an explicit ON record read as OFF until the independent owner runs the new switch. Keep the active record out of backup restore procedures and use the switch to reenable it.

## Deployment runbook

1. Stage the worker and dedicated MCP listener against the same `AUDIT_PATH`, `RISK_CONFIG_PATH`, and `CONTROL_INBOX_PATH`. Keep paper and live journals/inboxes separate. Confirm the service identities can read/write the required paths and keep the worker as the sole signer. Use a separate listener port if retaining a legacy MCP listener.
2. Set the same `HERMES_OWNER_GRANT_FILE` and `HERMES_OWNER_ENVIRONMENT` on the worker and MCP listener. Set them on the dashboard API too if it reports the worker's effective arm. Provision a dedicated high-entropy bearer through the secret store as `HERMES_OWNER_MCP_TOKEN_FILE`. Keep the bearer out of URLs, logs and tracked files. The listener binds to loopback. For a remote Hermes client use a private forwarded connection or a TLS-terminating proxy restricted to the intended client. Set `MCP_ALLOWED_HOSTS` to match the host seen by the listener.
3. Run the dedicated MCP process. Example environment, with paper paths for a staging smoke test.

   ```sh
   MCP_PROFILE=hermes-owner \
   MCP_HOST=127.0.0.1 MCP_PORT=8789 \
   HERMES_OWNER_GRANT_FILE=/etc/dex/owner-grant.json HERMES_OWNER_ENVIRONMENT=paper-staging \
   HERMES_OWNER_MCP_TOKEN_FILE=/run/secrets/hermes-owner-mcp-token \
   AUDIT_PATH=/var/lib/dex/paper/audit.jsonl \
   RISK_CONFIG_PATH=/var/lib/dex/paper/risk.jsonl \
   CONTROL_INBOX_PATH=/var/lib/dex/paper/controls \
   npm run mcp -- --http
   ```

4. Configure the Hermes client. Put the actual bearer into its local secret-backed configuration. The example uses a local listener or forwarded port. [Hermes MCP configuration](https://hermes-agent.nousresearch.com/docs/guides/use-mcp-with-hermes)

   ```yaml
   mcp_servers:
     dex_owner:
       url: "http://127.0.0.1:8789/mcp"
       headers:
         Authorization: "Bearer <REDACTED_OWNER_TOKEN>"
   ```

5. Verify the owner bearer receives HTTP 403 with the switch OFF. Turn the switch ON, verify invalid credentials are denied, then use the authenticated client to call `get_status` and `get_owner_parity`. In staging paper, set risk or mode, watch a pool, wait for usable market and security evidence, request a quote, submit the entry and close it. Check `get_execution_status` and the audit journal with the original IDs. An accepted request or empty list of errors is insufficient to verify a fill.
6. A separate live commissioning would require an existing configured Solana spot worker and its normal live runbook. Verify the chain, journal, settlement token, risk revision and limits before arming. Use `set_live_execution` only when the owner intends to enable live entries for that session. After a timeout, check execution status and reconcile with the original ID before considering another order.
7. Run `npm run hermes:access -- off` to revoke access. The signer rechecks the switch before signing and before handing bytes to the network. Durable requests already sent remain in reconciliation. Preserve the audit directory. An unclean worker exit can leave a lock file. Confirm the previous worker stopped before following the live worker lock recovery procedure. [Live runbook](live-runbook.md)

The isolated staging test exercises OFF → ON → OFF → ON through the actual HTTP MCP transport, CLI, journal, worker controls, and a mock Solana signer. Run it with `node --import tsx --test --test-name-pattern="isolated staging" tests/integration/hermes-owner.test.ts`. No external signer, production worker, deployed Hermes instance or real funds are required.


## Provisioned live execution profiles

Set `HERMES_EXECUTION_PROFILES_FILE` on the worker to an owner-managed JSON object keyed by profile ID. Each profile supplies redacted labels, immutable ceilings, and secret-file paths. The MCP client can request a profile ID and stricter limits. Effective limits are bounded by the owner-provisioned ceilings. Example for a secondary RPC on the same Solana wallet and settlement ledger.

```json
{
  "backup-solana": {
    "signer_profile": "spot-wallet",
    "rpc_provider": "secondary-rpc",
    "quote_provider": "jupiter",
    "limits": {"daily_limit_cents": 500, "per_trade_limit_cents": 100, "max_fee_native": "100000"},
    "env": {
      "LIVE_RPC_URL_FILE": "/run/secrets/secondary-rpc-url",
      "SOLANA_KEY_FILE": "/run/secrets/spot-solana-key",
      "JUPITER_API_KEY_FILE": "/run/secrets/jupiter-api-key",
      "LIVE_SETTLEMENT_TOKEN": "OWNER_PROVISIONED_SETTLEMENT_MINT",
      "LIVE_TOKEN_DECIMALS": "{}"
    }
  }
}
```

[Outcome parity and remaining operations](hermes-owner-outcomes.md)
