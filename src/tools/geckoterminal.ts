import { candleSchema } from "../../schemas/early-momentum.js";
import { z } from "zod";
import { normalizeAddress } from "../../schemas/common.js";
import type { Target } from "../../schemas/common.js";
import { CandidateError, SystemError } from "../orchestrator/errors.js";
import { getJson } from "./dexscreener.js";
import type { Fetch } from "./dexscreener.js";

const networks = { ethereum: "eth", polygon: "polygon_pos", arbitrum: "arbitrum", optimism:"optimism", bsc: "bsc", base: "base", solana: "solana" };
const response = z.object({
  data: z.object({
    attributes: z.object({ address: z.string(), reserve_in_usd: z.string() }),
    relationships: z.object({ base_token: z.object({ data: z.object({ id: z.string() }) }) }),
  }),
});

const poolUrl = ({chain,pair}: Target) =>
  new URL(`https://api.geckoterminal.com/api/v2/networks/${networks[chain]}/pools/${encodeURIComponent(pair)}`);
const marketFields = response.shape.data.extend({
  attributes: response.shape.data.shape.attributes.extend({
    pool_created_at: z.iso.datetime({offset:true}),
    volume_usd: z.object({h1:z.string().trim().min(1)}),
  }),
});

export async function geckoWatchedPool(target: Target, request: Fetch = fetch) {
  let raw: unknown;
  try {
    raw = await getJson(poolUrl(target), request, { Accept: "application/json;version=20230203" });
  } catch (error) {
    if (error instanceof CandidateError) throw new CandidateError("watched_pool_not_found");
    if (error instanceof SystemError) throw new CandidateError("watched_pool_provider_unavailable");
    throw error;
  }
  const result = z.object({data:marketFields}).safeParse(raw);
  if (!result.success) throw new CandidateError("watched_pool_evidence_invalid");
  const {chain, pair, token} = target;
  const {attributes,relationships} = result.data.data;
  if (normalizeAddress(chain,attributes.address) !== pair ||
      normalizeAddress(chain,relationships.base_token.data.id) !== `${networks[chain]}_${token}`) {
    throw new CandidateError("watched_pool_identity_mismatch");
  }
  const liquidity = Number(attributes.reserve_in_usd);
  const volume = Number(attributes.volume_usd.h1);
  const createdAt = Date.parse(attributes.pool_created_at);
  const fetchedAt = Math.floor(Date.now()/1000);
  const age = fetchedAt - Math.floor(createdAt/1000);
  if (!attributes.reserve_in_usd.trim() || ![liquidity,volume].every(n=>Number.isFinite(n) && n>=0) ||
      !Number.isSafeInteger(age) || age<0 || createdAt<=0) throw new CandidateError("watched_pool_evidence_invalid");
  return {liquidity,volume,age,fetchedAt};
}

export async function geckoTerminal(target: Target, request: Fetch = fetch) {
  const { chain, pair, token } = target;
  const network = networks[chain];
  const payload = response.safeParse(await getJson(poolUrl(target), request, { Accept: "application/json;version=20230203" }));
  if (payload.success) {
    const { attributes, relationships } = payload.data.data;
    const reserve = Number(attributes.reserve_in_usd);
    if (normalizeAddress(chain, attributes.address) === pair &&
        normalizeAddress(chain, relationships.base_token.data.id) === `${network}_${token}` &&
        attributes.reserve_in_usd.trim() && Number.isFinite(reserve) && reserve >= 0) {
      return { liquidity_usd: reserve };
    }
  }
  throw new CandidateError("GeckoTerminal returned no matching pool");
}

const minuteOhlcv = z.object({
  data:z.object({attributes:z.object({ohlcv_list:z.array(z.tuple([
    z.number().int().nonnegative(),z.number(),z.number(),z.number(),z.number(),z.number(),
  ])).max(240)})}),
  meta:z.object({base:z.object({address:z.string()}),quote:z.object({address:z.string()})}),
});

export async function geckoMinuteCandles(target:Target, at:number, request:Fetch=fetch) {
  const {chain,pair,token}=target;
  const url=new URL(`https://api.geckoterminal.com/api/v2/networks/${networks[chain]}/pools/${encodeURIComponent(pair)}/ohlcv/minute`);
  url.search=new URLSearchParams({aggregate:"1",limit:"120",currency:"usd",token,
    include_empty_intervals:"false",before_timestamp:String(Math.floor(at/1000))}).toString();
  const parsed=minuteOhlcv.safeParse(await getJson(url,request,{Accept:"application/json;version=20230203"}));
  if (!parsed.success || ![parsed.data.meta.base.address,parsed.data.meta.quote.address].some(address=>normalizeAddress(chain,address)===token)) {
    throw new CandidateError("GeckoTerminal returned no matching OHLCV token");
  }
  const candles=parsed.data.data.attributes.ohlcv_list
    .filter(([timestamp])=>timestamp*1000+60_000<=at)
    .map(([timestamp,open,high,low,close,volumeUsd])=>candleSchema.parse({openAt:timestamp*1000,open,high,low,close,volumeUsd}))
    .sort((a,b)=>a.openAt-b.openAt);
  if (new Set(candles.map(c=>c.openAt)).size!==candles.length) throw new CandidateError("GeckoTerminal returned duplicate candles");
  return candles;
}
