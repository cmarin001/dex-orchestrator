import { z } from "zod";
import type { Target } from "../../schemas/common.js";
import { elapsed, log, startTimer } from "../logging/operational.js";

const address = z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
const amount = z.string().max(128).regex(/^(0|[1-9][0-9]*)(\.\d+)?([eE][+-]?\d+)?$/);
const timestamp = z.iso.datetime({offset: true});
const providers = z.enum(["coingecko_demo", "coingecko_pro", "dexscreener"]);
const codes = z.enum(["invalid_request", "identity_mismatch", "invalid_payload", "invalid_time", "stale",
  "not_found", "provider_unavailable", "access_denied", "deadline", "busy", "ambiguous_pool",
  "rate_limited", "budget_exhausted", "no_usable_source"]);

const observation = z.strictObject({
  version: z.literal(1), chain: z.literal("solana"), pool_address: address, base_mint: address, quote_mint: address,
  tracked_mint: address, side: z.enum(["base", "quote"]), provider: providers,
  indicative_price_usd: amount, liquidity_usd: amount, volume_1h_usd: amount,
  pool_created_at: timestamp, provider_observed_at: timestamp.nullable(),
  collected_at: timestamp, freshness: z.enum(["retrieval_only", "provider_timestamped"]),
});
const failure = z.strictObject({version: z.literal(1), error: z.strictObject({
  code: codes, causes: z.array(z.strictObject({provider: providers, code: codes})).max(2).optional(),
})});

export function inspectReconFeed(raw: unknown, target: Target, ttlMs: number, now = Date.now()) {
  const result = observation.safeParse(raw);
  if (!result.success) return {reason: "invalid_payload"} as const;
  const row = result.data;
  if (row.chain !== target.chain || row.pool_address !== target.pair || row.tracked_mint !== target.token ||
      row.base_mint !== target.token || row.side !== "base" || row.base_mint === row.quote_mint)
    return {reason: "identity_mismatch"} as const;
  const created = Date.parse(row.pool_created_at);
  const collected = Date.parse(row.collected_at);
  const observed = Date.parse(row.provider_observed_at ?? row.collected_at);
  if (![created, collected, observed].every(Number.isFinite) || created <= 0 ||
      created > observed || observed > collected || collected > now ||
      row.freshness !== (row.provider_observed_at === null ? "retrieval_only" : "provider_timestamped"))
    return {reason: "invalid_time"} as const;
  if (now - observed > ttlMs) return {reason: "stale"} as const;
  const [priceUsd, liquidityUsd, volumeHourUsd] = [row.indicative_price_usd, row.liquidity_usd, row.volume_1h_usd].map(Number);
  if (priceUsd === undefined || priceUsd <= 0 || liquidityUsd === undefined || volumeHourUsd === undefined ||
      ![priceUsd, liquidityUsd, volumeHourUsd].every(Number.isFinite)) return {reason: "invalid_payload"} as const;
  // Keep the wire strings intact for comparison and don't feed marks into the worker.
  return {row} as const;
}

type LocalComparison = {
  requests: number;
  durationMs: number;
  reason: string;
  market?: { priceUsd: number; liquidityUsd: number; volumeHourUsd: number };
};

type Report = {
  local_request_count: number;
  local_duration_ms: number;
  local_usable: boolean;
  local_reason: string;
  feed_request_count: number;
  feed_duration_ms: number;
  feed_usable: boolean;
  feed_reason: string;
  feed_freshness?: string;
  price_equal?: boolean;
  liquidity_equal?: boolean;
  hourly_volume_equal?: boolean;
};

async function smallJson(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw new SyntaxError("Missing body");
  const decoder = new TextDecoder();
  let length = 0;
  let body = "";
  while (true) {
    const {done, value} = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > 8192) {
      void reader.cancel().catch(() => {});
      throw new SyntaxError("Body exceeds limit");
    }
    body += decoder.decode(value, {stream: true});
  }
  return JSON.parse(body + decoder.decode());
}

export function configuredReconFeedShadow(mode: "paper" | "live", env: NodeJS.ProcessEnv,
  report: (result: Report) => void = result => log("info", "recon.feed_shadow", {...result, outcome: result.feed_usable ? "usable" : "skipped"}),
  request: typeof fetch = fetch) {
  if (mode !== "paper" || env.RECON_FEED_SHADOW !== "true") return undefined;
  let base: URL;
  try {
    base = new URL(env.RECON_FEED_URL || "http://127.0.0.1:8876");
    if (base.protocol !== "http:" || !["127.0.0.1", "[::1]"].includes(base.hostname) ||
        base.username || base.password || base.pathname !== "/" || base.search || base.hash) throw new Error();
  } catch {
    log("warn", "recon.feed_shadow_disabled", {reason: "invalid_loopback_url"});
    return undefined;
  }
  let active = 0;
  return async (target: Target, ttlMs: number, local: LocalComparison, signal: AbortSignal) => {
    if (target.chain !== "solana" || signal.aborted) return;
    const baseline = {local_request_count: local.requests, local_duration_ms: local.durationMs,
      local_usable: Boolean(local.market), local_reason: local.reason};
    if (active >= 2) {
      report({...baseline, feed_request_count: 0, feed_duration_ms: 0, feed_usable: false, feed_reason: "shadow_busy"});
      return;
    }
    active++;
    const started = startTimer();
    let result: Pick<Report, "feed_usable" | "feed_reason" | "feed_freshness" | "price_equal" | "liquidity_equal" | "hourly_volume_equal">;
    const timeout = AbortSignal.timeout(1250);
    try {
      const url = new URL("/v1/pools/solana/" + encodeURIComponent(target.pair), base);
      url.search = new URLSearchParams({tracked_mint: target.token, side: "base"}).toString();
      const response = await request(url, {signal: AbortSignal.any([signal, timeout]), redirect: "error"});
      const raw = await smallJson(response);
      if (response.ok) {
        const checked = inspectReconFeed(raw, target, ttlMs);
        if (checked.row) {
          const row = checked.row;
          const fields = local.market && {price_equal: Number(row.indicative_price_usd) === local.market.priceUsd,
            liquidity_equal: Number(row.liquidity_usd) === local.market.liquidityUsd,
            hourly_volume_equal: Number(row.volume_1h_usd) === local.market.volumeHourUsd};
          result = {feed_usable: true, feed_reason: "usable", feed_freshness: row.freshness, ...fields};
        } else {
          result = {feed_usable: false, feed_reason: checked.reason};
        }
      } else {
        const problem = failure.safeParse(raw);
        result = {feed_usable: false, feed_reason: problem.data?.error.code ?? "http_error"};
      }
    } catch (error) {
      result = {feed_usable: false, feed_reason: timeout.aborted ? "deadline" : signal.aborted ? "cancelled" :
        error instanceof SyntaxError ? "invalid_payload" : "unavailable"};
    } finally {
      active--;
    }
    report({...baseline, feed_request_count: 1, feed_duration_ms: elapsed(started), ...result});
  };
}

export type ReconFeedShadow = NonNullable<ReturnType<typeof configuredReconFeedShadow>>;
