import assert from "node:assert/strict";
import { test } from "node:test";
import { ReconCache } from "../../src/cache/recon-cache.js";
import { WATCHED_TTL_MS } from "../../src/cache/merge.js";
import type { ReconSnapshot } from "../../schemas/recon-snapshot.js";
import { CandidateError } from "../../src/orchestrator/errors.js";

const identity = { run_id: "recon-age", chain: "solana", token: "mint", pair: "pool" } as const;
const observation = (at: number): ReconSnapshot => {
  const fact = (value: number) => ({ value, source: "fixture", fetched_at: at });
  return { target: identity,
    market: { trigger: "new_pair", source_fetched_at: at, price_usd: fact(1),
      liquidity_usd: fact(100000), vol_1h_usd: fact(50000), age_sec: fact(900) },
    security: { source_fetched_at: at, checks_raw: {}, assessment: "unknown", sources_disagree: false, provenance: {} } };
};

test("distinguishes missing, expired and future evidence and reads a subsequent verified refresh", () => {
  const cache = new ReconCache();
  cache.track(identity, true);
  assert.deepEqual(cache.read(identity, 1000).evidence_age.market, { status: "missing", age_ms: null });
  const start = 1000;
  const afterExpiry = start + WATCHED_TTL_MS + 1;
  cache.put(observation(start));
  const expired = cache.read(identity, afterExpiry);
  assert.equal(expired.stale, true);
  assert.equal(expired.gap, "stale_recon");
  assert.deepEqual(expired.evidence_age.market, { status: "expired", age_ms: WATCHED_TTL_MS + 1 });
  assert.equal(cache.read(identity, start - 1).evidence_age.security.status, "future");
  cache.put(observation(afterExpiry));
  const refreshed = cache.read(identity, afterExpiry);
  assert.equal(refreshed.stale, false);
  assert.deepEqual(refreshed.evidence_age.security, { status: "fresh", age_ms: 0 });
  const malformed = observation(afterExpiry);
  malformed.market!.age_sec.fetched_at = -1;
  cache.put(malformed);
  assert.throws(() => cache.read(identity, afterExpiry), CandidateError);
});

test("a repeated provider-tool call shares one observation, including failures", async () => {
  const { reconAction } = await import("../../src/tools/recon-action.js");
  let requests = 0;
  const action = () => reconAction("test", {}, new URL("https://example.invalid/evidence"), async () => {
    requests++;
    return requests === 1 ? new Response(null, { status: 503 }) : Response.json({ liquidity: 100000 });
  });
  const first = action();
  const [a, b] = await Promise.all([first.tool.run(), first.tool.run()]);
  assert.equal(requests, 1);
  assert.deepEqual(a, b);
  assert.equal(first.observation()?.ok, false);
  await action().tool.run();
  assert.equal(requests, 2);
});
