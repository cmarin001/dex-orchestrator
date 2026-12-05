import { readFile } from "node:fs/promises";
import { z } from "zod";
import { executionLimits,profileId,type ExecutionLimits } from "../../schemas/execution-profile.js";
import type { JournalEvent } from "../logging/types.js";
import { commandSchema } from "../control/commands.js";
import { configuredWallet } from "./config.js";

const profile = z.strictObject({
  signer_profile:profileId,rpc_provider:profileId,quote_provider:z.literal("jupiter"),
  limits:executionLimits,
  env:z.strictObject({
    LIVE_RPC_URL_FILE:z.string().min(1),
    SOLANA_KEY_FILE:z.string().min(1),
    JUPITER_API_KEY_FILE:z.string().min(1),
    LIVE_SETTLEMENT_TOKEN:z.string().min(1),
    LIVE_SETTLEMENT_DECIMALS:z.string().optional(),
    LIVE_SETTLEMENT_MAX_USD:z.string().optional(),
    LIVE_TOKEN_DECIMALS:z.string(),
  }),
});
type Profile = z.infer<typeof profile>;
export async function executionProfiles(env: NodeJS.ProcessEnv) {
  if (!env.HERMES_EXECUTION_PROFILES_FILE) return {};
  return z.record(profileId,profile).parse(JSON.parse(await readFile(env.HERMES_EXECUTION_PROFILES_FILE,"utf8")));
}

export function selectedExecution(journal: readonly JournalEvent[]) {
  for (let index=journal.length-1; index>=0; index--) {
    const event = journal[index]!;
    if (event.stage !== "control" || event.status !== "ok") continue;
    const command = commandSchema.parse(event.detail);
    if (command.action.type === "owner" && command.action.command.name === "apply_execution_profile") {
      return {request_id:command.id,...command.action.command.input.config};
    }
  }
}

export function effectiveLimits(ceiling:ExecutionLimits, requested?:ExecutionLimits) {
  if (!requested) return executionLimits.parse({daily_limit_cents:ceiling.daily_limit_cents,
    per_trade_limit_cents:Math.min(ceiling.per_trade_limit_cents,ceiling.daily_limit_cents),max_fee_native:ceiling.max_fee_native});
  return executionLimits.parse({
    daily_limit_cents:Math.min(ceiling.daily_limit_cents,requested.daily_limit_cents),
    per_trade_limit_cents:Math.min(ceiling.daily_limit_cents,ceiling.per_trade_limit_cents,
      requested.daily_limit_cents,requested.per_trade_limit_cents),
    max_fee_native:String(BigInt(ceiling.max_fee_native)<BigInt(requested.max_fee_native) ? ceiling.max_fee_native : requested.max_fee_native),
  });
}

export async function loadExecutionProfile(profile:Profile, env:NodeJS.ProcessEnv, requested?:ExecutionLimits) {
  const limits = effectiveLimits(profile.limits,requested);
  const usd = (cents:number) => `${Math.trunc(cents/100)}.${String(cents%100).padStart(2,"0")}`;
  return configuredWallet({
    ...env,...profile.env,WALLET_MODE:"env",LIVE_CHAIN:"solana",MEV_PROTECTION:"false",
    LIVE_SETTLEMENT_DECIMALS:profile.env.LIVE_SETTLEMENT_DECIMALS,
    LIVE_SETTLEMENT_MAX_USD:profile.env.LIVE_SETTLEMENT_MAX_USD,
    DAILY_LIMIT_USD:usd(limits.daily_limit_cents),PER_TRADE_LIMIT_USD:usd(limits.per_trade_limit_cents),
    LIVE_MAX_FEE_NATIVE:limits.max_fee_native,
  });
}

export function publicProfile(id:string, profile:Profile) {
  const {signer_profile,rpc_provider,quote_provider,limits} = profile;
  return {id,chain:"solana",settlement_mint:profile.env.LIVE_SETTLEMENT_TOKEN,signer_profile,rpc_provider,quote_provider,limits};
}
