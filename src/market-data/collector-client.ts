import { z } from "zod";
import { chainSchema, type Target } from "../../schemas/common.js";
import { CandidateError } from "../orchestrator/errors.js";
import type { MarketMarkProvider } from "./contract.js";

const envelope = z.strictObject({
  version: z.literal(3),
  identity: z.strictObject({chain:chainSchema,pool:z.string(),asset:z.string()}),
  entry: z.literal("ineligible"),
  reason: z.string().min(1).max(128),
  mark: z.strictObject({
    usd:z.string().min(1).max(128), usd_number:z.number().positive(),
    source:z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/),
    observed_at:z.iso.datetime().nullable(), collected_at:z.iso.datetime(), usable_until:z.iso.datetime(),
  }),
});

async function readEnvelope(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) throw new CandidateError("feed_invalid_payload");
  let bytes = 0;
  let raw = "";
  const decoder = new TextDecoder("utf8", {fatal:true});
  try {
    while (true) {
      const {done,value} = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 8192) {
        void reader.cancel().catch(()=>undefined);
        throw new CandidateError("feed_invalid_payload");
      }
      raw += decoder.decode(value,{stream:true});
    }
    return JSON.parse(raw + decoder.decode()) as unknown;
  } catch (error) {
    if (error instanceof CandidateError) throw error;
    throw new CandidateError("feed_invalid_payload");
  } finally {
    reader.releaseLock();
  }
}

export function collectorMarks(endpoint: string, get: typeof fetch = fetch, now = Date.now): MarketMarkProvider {
  const base = new URL(endpoint);
  if (base.protocol !== "http:" || !["127.0.0.1","[::1]","collector"].includes(base.hostname) ||
      base.username || base.password || base.search || base.hash || base.pathname !== "/") throw new Error("INVALID_RECON_FEED_URL");
  return {
    async mark(target: Target, signal?: AbortSignal) {
      const path = [target.chain,target.pair,target.token].map(encodeURIComponent).join("/");
      const url = new URL("/v3/evidence/" + path,base);
      if (target.chain === "solana") url.searchParams.set("side","base");
      const timeout = AbortSignal.timeout(5_000);
      let response: Response;
      try {
        response = await get(url,{redirect:"error",signal:signal ? AbortSignal.any([signal,timeout]) : timeout});
      } catch {
        throw new CandidateError("feed_unavailable");
      }
      if (!response.ok) {
        void response.body?.cancel().catch(()=>undefined);
        throw new CandidateError(response.status === 409 ? "feed_identity_mismatch" : "feed_unavailable");
      }
      const raw = await readEnvelope(response);
      if (!raw || typeof raw !== "object" || !("version" in raw) || raw.version !== 3) throw new CandidateError("feed_version_mismatch");
      const parsed = envelope.safeParse(raw);
      if (!parsed.success) throw new CandidateError("feed_invalid_payload");
      const {identity,mark} = parsed.data;
      if (identity.chain !== target.chain || identity.pool !== target.pair || identity.asset !== target.token) {
        throw new CandidateError("feed_identity_mismatch");
      }
      if (Date.parse(mark.usable_until) <= now()) throw new CandidateError("feed_unavailable");
      return {price_usd:mark.usd_number,source:mark.source};
    },
  };
}
