# Solana paper startup recheck (2026-12-04 UTC)

The existing Recon A fix and independent Go collector are not duplicated here.
This change is based on the orchestrator integration commit `da997b8` and
affects startup ordering only in paper mode. The paper worker applies queued
controls before starting discovery, rather than launching a Base refresh
before a queued Solana selection is applied. Limits, protective checks,
collector defaults and live startup behavior are unchanged.

## Evidence

- The new executable-worker fixture requests Solana through the actual worker
  inbox. It failed on the integration parent (first discovery was Base) and
  passed with this change (first discovery was Solana). No network in the fixture.
- Build and 216 tests passed on the patched integration branch. The earlier
  Recon A branch also passed four targeted tests and six simulations.
- 04:45:49–04:47:02: the published Recon A fix (`0c81b84`) first discovered 20
  Base pools, then 20 Solana pools around a minute later. Seven watched-pool
  refreshes returned five age filters and two recorded HTTP 429s. No paper fills.
- 04:47:05–04:47:39: a shorter run on the patched integration checkout produced
  no Base discovery batch. Its Solana discovery attempt failed. Its seven
  watched-pool refreshes recorded one age filter and six provider failures;
  logs observed five HTTP 429s. Neither run reached Rug Check or filled.
  These are separate public-provider samples, not a controlled timing comparison.
- A separate public new-pool request for a current one-pool watchlist timed out.
  A successful forward evaluation against a currently eligible pool remains
  unverified. Do not classify these results as strategy losses or gains.

## Run a narrower paper diagnostic

Supply a JSON array with one to seven public pool identities (objects with
`chain`, `token` mint and `pair` address). Use your own current observations
to select a known pool that meets the existing filters. The archived default
watchlist is historical and should not be treated as a current universe.

```sh
PAPER_LAB_WATCHLIST_FILE=./paper-watchlist.json PAPER_LAB_DISCOVERY=false \
  node --import tsx docs/simulations/2026-11-28-solana-paper/run-worker.mjs solana 75
```

This runner does not read the checkout's wallet environment. It uses an isolated
journal and virtual starting capital. Acceptance for a data smoke test is a
fresh observation reaching Scanner, not a forced fill. Report valid filters,
provider errors and risk rejects separately. The built-in New-Pool Snipe and
New-Pair Momentum default age ranges still do not overlap Scanner's 600-second
floor; do not use either as the control strategy for this test.
