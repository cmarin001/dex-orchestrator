import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { configuredReconFeedShadow, inspectReconFeed } from "../../src/market-data/recon-feed-shadow.js";

const fixture = async (name: string) => JSON.parse(await readFile(
  new URL("../../tools/dex-recon-feed/contract/v1/fixtures/" + name + ".json", import.meta.url), "utf8")) as Record<string, unknown>;
const target = {chain: "solana", token: "So11111111111111111111111111111111111111112",
  pair: "E6RbuozUjZshXH3sRKgCaoXPzfc7EMFiyu4HRxf6ERrH"} as const;

test("shared Go/TypeScript contract preserves decimal strings and rejects mismatched or old snapshots", async () => {
  const o = await fixture("observation");
  const at = Date.parse(String(o.collected_at));
  assert.equal(inspectReconFeed(o, target, 60_000, at).row?.indicative_price_usd, "2.00000000000000000001");
  assert.equal(inspectReconFeed({...o, volume_1h_usd: "0"}, target, 60_000, at).row?.volume_1h_usd, "0");
  assert.equal(inspectReconFeed({...o, volume_1h_usd: null}, target, 60_000, at).reason, "invalid_payload");
  assert.equal(inspectReconFeed({...o, pool_address: target.pair.toLowerCase()}, target, 60_000, at).reason, "identity_mismatch");
  assert.equal(inspectReconFeed({...o, side: "quote"}, target, 60_000, at).reason, "identity_mismatch");
  assert.equal(inspectReconFeed(o, target, 60_000, at - 1).reason, "invalid_time");
  assert.equal(inspectReconFeed(o, target, 60_000, at + 60_001).reason, "stale");
  assert.equal(inspectReconFeed({...o, provider_observed_at: o.pool_created_at, freshness: "provider_timestamped"},
    target, 60_000, at).reason, "stale");
});

test("shadow is paper only and explicitly enabled", () => {
  assert.equal(configuredReconFeedShadow("paper", {}), undefined);
  assert.equal(configuredReconFeedShadow("live", {RECON_FEED_SHADOW: "true"}), undefined);
  assert.equal(configuredReconFeedShadow("paper", {RECON_FEED_SHADOW: "true", RECON_FEED_URL: "http://example.com"}), undefined);
});

test("shadow reports fixture parity, typed exhaustion and transport failures", async t => {
  const o = await fixture("observation");
  o.collected_at = new Date().toISOString();
  const exhausted = await fixture("failure");
  const replies = [() => Response.json(o), () => Response.json(exhausted, {status: 503}), () => {throw new TypeError();}];
  let count = 0;
  const reports: unknown[] = [];
  const shadow = configuredReconFeedShadow("paper", {RECON_FEED_SHADOW: "true"}, report => reports.push(report), async input => {
    const url = new URL(String(input));
    assert.equal(url.pathname, "/v1/pools/solana/" + target.pair);
    assert.equal(url.searchParams.get("tracked_mint"), target.token);
    assert.equal(url.searchParams.get("side"), "base");
    return replies[count++]!();
  });
  assert.ok(shadow);
  const market = {priceUsd: 2, liquidityUsd: 100_000, volumeHourUsd: 20_000};
  for (const requests of [0, 1, 1]) {
    await shadow(target, 60_000, {requests, market, durationMs: 0, reason: "fixture"}, new AbortController().signal);
  }
  assert.equal(count, 3);
  assert.equal(reports.length, 3);
  const metrics = reports as Array<{local_request_count: number; feed_request_count: number; feed_usable: boolean;
    feed_reason: string; feed_duration_ms: number; local_usable: boolean; liquidity_equal?: boolean}>;
  assert.deepEqual(metrics.map(row => row.feed_reason), ["usable", "no_usable_source", "unavailable"]);
  assert.ok(metrics.every(row => row.local_usable && row.feed_request_count === 1));
  assert.equal(metrics[0]?.liquidity_equal, true);
  t.diagnostic(JSON.stringify(metrics));
});
