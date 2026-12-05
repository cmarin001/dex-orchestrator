import type { EntryAuthorization, ExecutionPort } from "../execution/port.js";
import { randomUUID, createHash } from "node:crypto";
import { z } from "zod";
import { handoff } from "../../schemas/common.js";
import { exitReasonSchema } from "../../schemas/trade-history.js";
import { transactionIntentSchema } from "../../schemas/transaction-intent.js";
import type { WalletConfig } from "../../schemas/wallet-config.js";
import type { Audit } from "../logging/logger.js";
import type { JournalEvent } from "../logging/types.js";
import { CandidateError, SystemError } from "../orchestrator/errors.js";
import type { Equity } from "../state/equity.js";
import { positionSchema, type Position, type Positions } from "../state/positions.js";
import type { ExitPolicy } from "../../schemas/exit-policy.js";
import type { Handoff } from "../../schemas/common.js";
import { executionAttribution, type ExecutionAttribution } from "../control/owner-contract.js";
import type { Signer } from "./signer.js";

const orderSchema = z.strictObject({
  intent:transactionIntentSchema,identity:z.strictObject(handoff),position:positionSchema,
  coordinator:executionAttribution.optional(),source_run_id:z.string(),action:z.enum(["entry","exit"]), reason:exitReasonSchema.optional(),
}).refine(order => order.intent.reduce_only === (order.action === "exit"), "Intent direction mismatch");
type Order = z.infer<typeof orderSchema>;
const walletNotSent = new Set(["INTENT_EXPIRED","PER_TRADE_LIMIT_EXCEEDED","DAILY_LIMIT_EXCEEDED",
  "SIMULATION_FAILED","FEE_LIMIT_EXCEEDED","QUOTE_UNAVAILABLE","QUOTE_MISMATCH","ROUTE_MISMATCH",
  "UNRECONCILED_TRANSACTION","LIVE_EXECUTION_DISABLED","DEPLOYMENT_PAUSED","UNAPPROVED_PROGRAM","SIMULATION_TOKEN_MISMATCH","RPC_CHAIN_MISMATCH","SIGNER_DISARMED","REDUCE_ONLY_VIOLATION","RISK_REVISION_CHANGED"]);

type Settings = {stable:string; stableDecimals:number; usdPerUnit:number; decimals:Map<string,number>};
type Shared = {ownerAllowed?: (request:ExecutionAttribution)=>boolean;exitAllowed?: () => boolean; entryAllowed?: () => boolean; onClose?: (chain:string,pnl:number)=>void; enabled: () => boolean; config:WalletConfig; signer:Signer; audit:Audit; journal:JournalEvent[]; positions:Positions; equity:Equity} & Settings;

export function createLiveExecution(settings: Shared):ExecutionPort {
  const {config,signer,audit,positions,equity,stable,stableDecimals,usdPerUnit,decimals} = settings;
  const requests = new Set<string>();
  const pending = new Map<string,Order>();
  for (const row of settings.journal) {
    if (row.stage === "live_intent") {
      const previous = z.object({action:z.enum(["entry","exit"]),intent:z.record(z.string(),z.unknown())}).parse(row.detail);
      const order = orderSchema.parse({...row.detail as object,
        intent:{reduce_only:previous.action === "exit",...previous.intent}});
      if (order.intent.chain !== config.chain) throw new SystemError("LIVE_JOURNAL_CHAIN_MISMATCH");
      if (order.coordinator) requests.add(order.coordinator.request_id);
      pending.set(order.intent.run_id,order);
    }
    if (row.stage === "live_settled" && row.identity) pending.delete(row.identity.run_id);
  }
  let queue = Promise.resolve();
  function serialize<T>(fn:()=>Promise<T>) {
    const result = queue.then(fn);
    queue = result.then(()=>undefined,()=>undefined);
    return result;
  }
  async function execute(order: Order, recoverOnly = false, allowed?:()=>boolean, authorization?:EntryAuthorization) {
    const {intent,identity,position,action} = order;
    const permitted = () => (action === "entry" ? settings.entryAllowed?.() : allowed?.()) !== false &&
      (!order.coordinator || settings.ownerAllowed?.(order.coordinator) !== false);
    const receipt = await (recoverOnly ? signer.reconcile(intent) : signer.signAndSend(intent, permitted,authorization)).catch(async (error: unknown) => {
      if (!(error instanceof Error) || !walletNotSent.has(error.message)) throw new SystemError("Live execution requires reconciliation");
      if (error.message === "UNRECONCILED_TRANSACTION") return null;
      await audit({identity,stage:"live_settled",status:"failed",detail:{reason:error.message},gaps:[error.message]});
      pending.delete(intent.run_id);
      return null;
    });
    if ((!receipt && !recoverOnly) || receipt?.status === "pending") return false;
    if (!receipt || receipt.status === "replaced") {
      await audit({identity,stage:"live_settled",status:"failed",detail:receipt,gaps:["intent_not_landed"]});
      pending.delete(intent.run_id);
      return false;
    }
    if (receipt.status === "failed") {
      await audit({identity,stage:"live_settled",status:"failed",detail:receipt,gaps:["transaction_failed"]});
      pending.delete(intent.run_id);
      return false;
    }
    if (!receipt.amount_in || !receipt.amount_out || BigInt(receipt.amount_in) !== BigInt(intent.amount_in) ||
        BigInt(receipt.amount_out) < BigInt(intent.min_amount_out)) throw new SystemError("CONFIRMED_RECEIPT_REQUIRES_MANUAL_RECONCILIATION");
    const at = Date.now();
    if (action === "entry") {
      const units = Number(receipt.amount_out) / 10 ** tokenDecimals(identity.token);
      const price = position.cost_cents / 100 / units;
      const open = positionSchema.parse({...position,entry_price_usd:price,
        live_amount:receipt.amount_out,exit_policy:{...position.exit_policy,entry_price:price,entry_at:at}});
      await audit({identity,stage:"live_settled",status:"live_fill",detail:receipt,gaps:[],position:open});
      positions.record(open);
      equity.mark(open,price,at);
    } else {
      const proceeds = Math.floor(Number(receipt.amount_out) / 10 ** stableDecimals * 100);
      const exit_price = proceeds / 100 / (Number(receipt.amount_in) / 10 ** tokenDecimals(identity.token));
      if (!Number.isSafeInteger(proceeds) || proceeds <= 0 || !Number.isFinite(exit_price)) throw new SystemError("INVALID_PROCEEDS");
      const held = BigInt(position.live_amount!);
      const spent = BigInt(receipt.amount_in);
      const basis = Number(BigInt(position.cost_cents) * spent / held);
      const remaining = spent < held ? positionSchema.parse({
        ...position, cost_cents:position.cost_cents-basis, live_amount:String(held-spent),
      }) : undefined;
      const sold = remaining ? positionSchema.parse({...position,cost_cents:basis,live_amount:receipt.amount_in}) : position;
      await audit({identity,stage:"live_settled",status:"live_close",detail:receipt,gaps:[],position:sold,remaining_position:remaining,
        close:{exit_at:at,exit_price,exit_reason:order.reason!,proceeds_cents:proceeds}});
      positions.close(position);
      equity.close(sold,proceeds,at);
      if (remaining) {
        positions.record(remaining);
        equity.mark(remaining,exit_price,at);
      }
      settings.onClose?.(position.chain,proceeds-sold.cost_cents);
    }
    pending.delete(intent.run_id);
    return true;
  }
  async function submit(order: Order, allowed?:()=>boolean, authorization?:EntryAuthorization) {
    const enabled = order.action === "exit" ? settings.exitAllowed?.() ?? settings.enabled() :
      settings.enabled() && settings.entryAllowed?.() !== false;
    if (!enabled || (order.coordinator && (requests.has(order.coordinator.request_id) || settings.ownerAllowed?.(order.coordinator) === false)) || pending.size || allowed?.()===false) return false;
    const validated = orderSchema.parse(order);
    await audit({identity:order.identity,stage:"live_intent",status:"ok",detail:validated,gaps:[]});
    if (validated.coordinator) requests.add(validated.coordinator.request_id);
    pending.set(order.intent.run_id,validated);
    return execute(validated,false,allowed,authorization);
  }
  function tokenDecimals(token:string) {
    const n = decimals.get(config.chain === "solana" ? token : token.toLowerCase());
    if (n === undefined) throw new CandidateError("LIVE_TOKEN_DECIMALS_REQUIRED");
    return n;
  }
  function units(amount:number, precision:number, round: (value:number)=>number) {
    if (!Number.isFinite(amount) || amount <= 0) throw new CandidateError("LIVE_AMOUNT_INVALID");
    const scaled = amount * 10 ** precision;
    if (!Number.isSafeInteger(round(scaled)) || round(scaled) <= 0) throw new CandidateError("LIVE_AMOUNT_INVALID");
    return BigInt(round(scaled)).toString();
  }
  function intent(identity:Handoff, size_cents:number, token_in:string, token_out:string,
    amount_in:string, min_amount_out:string, reduce_only:boolean) {
    return transactionIntentSchema.parse({run_id:identity.run_id,chain:identity.chain,token_in,token_out,amount_in,
      min_amount_out,max_fee_native:config.max_fee_native,deadline_sec:Math.floor(Date.now()/1000)+60,
      size_cents,reduce_only,route:config.chain === "solana" ? "jupiter" : "0x"});
  }
  function settlementFor(costCents: number) {
    return units(costCents/100/usdPerUnit,stableDecimals,Math.floor);
  }
  return {
    pendingCount: () => pending.size,
    hasRequest: requestId => requests.has(requestId),
    async quote(request, slippageBps) {
      if (config.chain !== "solana" || !signer.quote) throw new CandidateError("LIVE_QUOTE_UNAVAILABLE");
      if ("position" in request) {
        const position = request.position;
        if (position.chain !== config.chain || !position.live_amount) throw new CandidateError("LIVE_POSITION_REQUIRED");
        return signer.quote({token_in:position.token,token_out:stable,amount_in:position.live_amount,slippage_bps:slippageBps});
      }
      tokenDecimals(request.token);
      return signer.quote({token_in:stable,token_out:request.token,amount_in:settlementFor(request.sizeCents),slippage_bps:slippageBps});
    },
    chain:config.chain,
    enabled:settings.enabled,
    perTradeCents:config.per_trade_limit_cents,
    async reconcile() {
      return serialize(async()=>{ for (const order of pending.values()) await execute(order,true); });
    },
    enter(identity:Handoff, cost_cents:number, price:number, slippageBps:number, exit_policy:ExitPolicy, expiresAt = Date.now()+60_000, strategyId?:string,authorization?:EntryAuthorization, coordinator?:ExecutionAttribution) {
      return serialize(async()=> {
        if (identity.chain !== config.chain || positions.get(identity) || identity.token === stable) return false;
        const settlement = settlementFor(cost_cents);
        const actualSettlementUnits = Number(settlement) / 10 ** stableDecimals;
        const minimum = units((actualSettlementUnits/price)*(1-slippageBps/10_000),tokenDecimals(identity.token),Math.ceil);
        const hash = createHash("sha256").update(JSON.stringify([identity.run_id,identity.chain,identity.token,identity.pair])).digest("hex");
        const walletRun = { ...identity, run_id: hash.slice(0,8)+"-"+hash.slice(8,12)+"-4"+hash.slice(13,16)+"-8"+hash.slice(17,20)+"-"+hash.slice(20,32) };
        const tx = { ...intent(walletRun,cost_cents,stable,identity.token,settlement,minimum,false),
          deadline_sec:Math.min(Math.floor(expiresAt/1000),Math.floor(Date.now()/1000)+60) };
        return submit({coordinator,identity:walletRun,intent:tx,source_run_id:identity.run_id,action:"entry",position:{...identity,cost_cents:Math.round(actualSettlementUnits*100),entry_price_usd:price,exit_policy,...(strategyId ? {strategy_id:strategyId} : {})}},undefined,authorization);
      });
    },
    exit(position:Position, price:number, slippageBps:number, reason:z.infer<typeof exitReasonSchema>, allowed?:()=>boolean, coordinator?:ExecutionAttribution, amountBps = 10000) {
      return serialize(async()=> {
        if (allowed?.()===false) return false;
        const open = positions.get(position);
        if (!open?.live_amount || open.run_id !== position.run_id || open.chain !== config.chain) return false;
        position = open;
        const identity = {chain:position.chain,token:position.token,pair:position.pair,run_id:randomUUID()};
        const held = BigInt(open.live_amount);
        if (!Number.isInteger(amountBps) || amountBps < 1 || amountBps > 10000) return false;
        const amount = held * BigInt(amountBps) / 10000n;
        if (amount <= 0n || BigInt(open.cost_cents) * amount / held < 1n) return false;
        const usd = Number(amount) / 10 ** tokenDecimals(position.token) * price;
        const minimum = units(usd*(1-slippageBps/10_000),stableDecimals,Math.ceil);
        const tx = intent(identity,Math.ceil(usd*100*usdPerUnit),position.token,stable,String(amount),minimum,true);
        return submit({coordinator,identity,intent:tx,source_run_id:position.run_id,action:"exit",position,reason},allowed);
      });
    },
  };
}
export type LiveExecution = ExecutionPort;
