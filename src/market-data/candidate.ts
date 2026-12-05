import { z } from "zod";
import { scannerFeedFields } from "../../schemas/scanner.js";
import { chainSchema, type Handoff, type Target } from "../../schemas/common.js";
import { earlyMomentumEvidenceSchema } from "../../schemas/early-momentum.js";
import { checks } from "../../schemas/recon-snapshot.js";

const tick = z.number().int().nonnegative();
const qty = z.number().nonnegative();
const observation = z.strictObject({
  at:tick, source:z.string().min(1), price:z.number().positive(), volume:qty, liquidity:qty, age:qty,
  volume24h:qty.optional(), holders:qty.nullish(), top10:qty.nullish(), whaleNet:z.number().optional(),
  btcPrice:z.number().positive().optional(), gasUsd:qty.optional(), marketCap:qty.optional(),
});
const strategy = z.strictObject({
  current:observation, history:z.array(observation).max(1500),
  candles:z.array(z.strictObject({interval:qty,open:qty,close:qty,volume:qty})).max(1500).optional(),
  launchpad:z.string().optional(), walletBuys:z.array(z.string()).max(1000).optional(), sellSimulation:z.boolean().optional(),
  earlyMomentum:z.strictObject({observedAt:tick,data:earlyMomentumEvidenceSchema}).optional(),
});
const sourced = z.strictObject({value:qty,source:z.string().min(1),fetched_at:tick});
const age = z.strictObject({status:z.enum(["fresh","expired","future","invalid","missing"]),age_ms:tick.nullable()});
export const candidateSchema = z.strictObject({
  stale:z.boolean(), gap:z.string().nullable(), expected_slippage_bps:qty,
  feed_entry:z.strictObject({
    ...scannerFeedFields, chain:chainSchema, token:z.string(), pair:z.string(),
    social_score:z.number().nullable(), as_of:tick,
  }).nullable(),
  quote:sourced.nullable(), volume_24h:sourced.optional(), market_cap:sourced.optional(),
  checks_raw:checks, provenance:z.record(z.string(),z.strictObject({source:z.string(),fetched_at:tick,ok:z.boolean().optional()})),
  assessment:z.enum(["clear","flagged","unknown"]), sources_disagree:z.boolean(), expires_at:tick.nullable(),
  evidence_age:z.strictObject({market:age,security:age}), gaps:z.array(z.string()).max(50),
  strategy:strategy.optional(),
});
export type Merged = z.infer<typeof candidateSchema> & {identity:Handoff};

export interface CandidateFeed {
  candidate(identity:Handoff,signal?:AbortSignal):Promise<Merged>;
  discover(chain:Target["chain"],signal?:AbortSignal):Promise<Target[]>;
}

export interface StrategyContextSupplement {
  refresh(at:number):Promise<void>;
  get(key:string,at:number):{
    fetched_at:number; launchpad?:string; candles?:Array<{interval:number;open:number;close:number;volume:number}>;
    wallet_buys?:string[]; sell_simulation?:boolean; early_momentum?: z.infer<typeof earlyMomentumEvidenceSchema>;
  } | undefined;
}
