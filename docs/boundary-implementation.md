# Boundary implementation slices

## Release order

Keep the work on review branches and qualify with paper fixtures. These changes implement the compact overview and the mark pilot. The legacy entry-evidence path must be removed in a separate cutover change when the collector can supply complete bundles.

1. Validate the worker-derived overview in staging before switching the website. Older engines lack the overview, and the updated website shows an unavailable worker in that case.
2. Test the mark pilot using `deploy/docker/docker-compose.collector-pilot.yml` as an override and the collector's `compose.pilot.yml`. Create `dex-recon-private` as an internal network. The pilot keeps entries blocked even with a fresh mark. It cannot run in live mode.
3. Release full entry evidence only when every enabled chain passes security, discovery, historical window, outage and mark continuity qualification. Never substitute a mark for entry or execution evidence.

## Phase 1 migration

The worker publishes `<AUDIT_PATH>.worker-view-v1.json` atomically beside the canonical journal. No rewrite of the journal is required. The file is replaceable after restart. Its byte offset identifies a committed journal prefix and is not a durable recovery checkpoint. On startup it is marked unready before journal replay. A stale, missing, malformed or oversized view makes the overview and configured health endpoints unavailable.

The new overview and configured health are separate from the legacy detailed REST/MCP queries. The older command receipts, SSE, audit/history, startup fold and owner queries still require journal work. Complete the indexed, idempotent projection before representing the journal boundary as fixed.

## Test and release gates

`node --max-old-space-size=96 --import tsx --test tests/integration/worker-view.test.ts` exercises 142 MB and 426 MB journal sentinels with concurrent overview, health and MCP traffic. The sentinel proves the exercised endpoints do not parse the journal. It does not reproduce full traffic or deployment memory limits. The remaining gate is a copied valid journal per size, mixed authenticated UI, SSE, MCP, and health traffic under the droplet's cgroup limit, plus crash/replay with consistent ledger and receipts.

`node --import tsx --test tests/integration/collector-client.test.ts` verifies canonical mark decoding, wrong version and identity, and one real paper worker with an open position and stopped collector using a DNS and HTTP egress guard. The legacy path and separate API/MCP processes are outside that egress test.

## Proposed staging windows

Qualify compact state by December 18, 2026. Use December 21–23 UTC for Solana staging comparison only after complete entry evidence is wired. Use January 4–8, 2027 UTC independently for Base, Ethereum, Polygon, Arbitrum, Optimism and BNB. Proposed kill dates are December 23 00:00 UTC for Solana and January 8 00:00 UTC for each EVM chain. An unqualified chain does not move into live trading and must have admissions disabled in the feed-only release. These are proposed windows; this pilot does not implement the dated cutover.

The real droplet digest, process memory and journal/lease metadata were not accessible for this implementation. The repository has Git commit `977f705f2fa9b7b5b179d5e21885b19b045875f1`. A checkout of that commit does not prove which image is running.
