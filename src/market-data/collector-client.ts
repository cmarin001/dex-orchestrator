import { z } from "zod";
import { chainSchema, type Target } from "../../schemas/common.js";
import { CandidateError } from "../orchestrator/errors.js";
import { candidateSchema, type CandidateFeed } from "./candidate.js";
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

async function readEnvelope(response: Response, limit:number) {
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
      if (bytes > limit) {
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

const candidateEnvelope = z.strictObject({
  version:z.literal(4), identity:z.strictObject({chain:chainSchema,pool:z.string(),asset:z.string()}),
  candidate:candidateSchema,
});
const discoveryEnvelope = z.strictObject({
  version:z.literal(4),chain:chainSchema,
  items:z.array(z.strictObject({chain:chainSchema,pool:z.string(),asset:z.string()})).max(24),
});

function requireVersion(raw:unknown, version:number) {
  if (!raw || typeof raw !== "object" || !("version" in raw) || raw.version !== version) {
    throw new CandidateError("feed_version_mismatch");
  }
}

export function collectorFeed(endpoint: string, get: typeof fetch = fetch, now = Date.now): MarketMarkProvider & CandidateFeed {
  const base = new URL(endpoint);
  if (base.protocol !== "http:" || !["127.0.0.1","[::1]","collector"].includes(base.hostname) ||
      base.username || base.password || base.search || base.hash || base.pathname !== "/") throw new Error("INVALID_RECON_FEED_URL");

  async function read(path:string, version:number, signal?:AbortSignal) {
    const timeout = AbortSignal.timeout(5_000);
    let response:Response;
    try {
      response = await get(new URL(path,base),{redirect:"error",signal:signal ? AbortSignal.any([signal,timeout]) : timeout});
    } catch {
      throw new CandidateError("feed_unavailable");
    }
    if (!response.ok) {
      void response.body?.cancel().catch(()=>undefined);
      throw new CandidateError(response.status === 409 ? "feed_identity_mismatch" : "feed_unavailable");
    }
    const raw = await readEnvelope(response,version===3 ? 8192 : 1024*1024);
    requireVersion(raw,version);
    return raw;
  }
  const identityPath = ({chain,pair,token}:Target) => [chain,pair,token].map(encodeURIComponent).join("/");
  function matches(id:{chain:Target["chain"];pool:string;asset:string}, target:Target) {
    return id.chain===target.chain && id.pool===target.pair && id.asset===target.token;
  }
  return {
    async mark(target, signal) {
      const parsed = envelope.safeParse(await read("/v3/evidence/"+identityPath(target),3,signal));
      if (!parsed.success) throw new CandidateError("feed_invalid_payload");
      const {identity,mark} = parsed.data;
      if (!matches(identity,target)) throw new CandidateError("feed_identity_mismatch");
      if (Date.parse(mark.usable_until) <= now()) throw new CandidateError("feed_unavailable");
      return {price_usd:mark.usd_number,source:mark.source};
    },
    async candidate(identity,signal) {
      const parsed = candidateEnvelope.safeParse(await read("/v4/candidates/"+identityPath(identity),4,signal));
      if (!parsed.success) throw new CandidateError("feed_invalid_payload");
      const {identity:wire,candidate} = parsed.data;
      if (!matches(wire,identity) || candidate.feed_entry && (candidate.feed_entry.chain!==identity.chain ||
          candidate.feed_entry.token!==identity.token || candidate.feed_entry.pair!==identity.pair)) {
        throw new CandidateError("feed_identity_mismatch");
      }
      if (candidate.stale || candidate.expires_at===null || candidate.expires_at<=now()) {
        throw new CandidateError("feed_unavailable");
      }
      return {...candidate,identity};
    },
    async discover(chain,signal) {
      const parsed = discoveryEnvelope.safeParse(await read("/v4/candidates/"+encodeURIComponent(chain),4,signal));
      if (!parsed.success) throw new CandidateError("feed_invalid_payload");
      if (parsed.data.chain!==chain || parsed.data.items.some(row=>row.chain!==chain)) throw new CandidateError("feed_identity_mismatch");
      return parsed.data.items.map(row=>({chain:row.chain,pair:row.pool,token:row.asset}));
    },
  };
}

export const collectorMarks = collectorFeed;
