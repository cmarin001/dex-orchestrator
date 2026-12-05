# Collector-only evidence cutover

Engine baseline: `274526eea45697ec156204ad4107807e216f3eba`.
Collector baseline: `63f3e27747761c4f894894fceac0f530c1c462c1`.
The matching collector branch is
[feat/recon-ownership](https://github.com/cmarin001/dex-recon-feed/tree/feat/recon-ownership).

The worker reads discovery and candidate evidence via `GET /v4/candidates`
and indicative marks via `GET /v3/evidence`. Reads require exact chain, pool
and token identity. The worker enforces collector deadlines before using a
record. It runs trade policy (Scanner, Rug Check, strategy, sizing and risk)
and owns quotes, signing, settlement and the journal. No vendor fallback is
available in the worker. Operator entries also require collector evidence.
When the collector cannot answer, the worker reports typed unavailability.

The archived TypeScript provider references and Recon A/B/C prompts are in
dex-recon-feed. Execution and decision prompts belong to the engine, including
Rug Check, which applies trade policy to the normalized security facts.

## Qualification before deployment

- Run the reader and worker fixtures against both APIs.
- In an isolated paper stack, use `deploy/docker/docker-compose.collector.yml`
  with the collector on the private, externally declared `dex-recon-private`
  network. Verify the collector URL from the worker namespace.
- Complete and qualify Go production candidate acquisition for Solana and
  the six EVM chains before replacing a working worker. The collector
  currently serves v4 candidates only in offline replay mode. The ordinary
  collector process deliberately returns 503 for candidate requests.
- Run identical legacy and collector candidate corpora per chain, covering
  security provenance, exact USD marks, both orientations, venue math,
  stale and reorg invalidation, strategy history and watch completeness.
  The chain gate is disabled for entries until its qualification passes.
- After deploying a qualified collector-only engine, roll back only to a
  tested compatible engine and collector pair. A feed failure blocks
  entries while transaction reconciliation continues.
