import type { ExecutionAttribution } from "../control/owner-contract.js";
import type {Handoff} from "../../schemas/common.js";
import type {ExitPolicy} from "../../schemas/exit-policy.js";
import type {PaperClose} from "../../schemas/trade-history.js";
import type {WalletChain} from "../../schemas/transaction-intent.js";
import type {Position} from "../state/positions.js";

export type QuoteRequest = { token_in: string; token_out: string; amount_in: string; slippage_bps: number };
export type SwapQuote = QuoteRequest & {
  provider: string; amount_out: string; min_amount_out: string; retrieved_at: number;
};

export interface EntryAuthorization {
  readonly revision:string;
  current():Promise<boolean>;
}

export interface ExecutionPort {
  readonly chain:WalletChain;
  readonly perTradeCents:number;
  enabled():boolean;
  reconcile():Promise<void>;
  pendingCount?():number;
  hasRequest?(requestId:string):boolean;
  quote?(request: { token: string; sizeCents: number } | { position: Position }, slippageBps: number):Promise<SwapQuote>;
  enter(identity:Handoff,costCents:number,price:number,slippageBps:number,policy:ExitPolicy,
    expiresAt?:number,strategyId?:string,authorization?:EntryAuthorization, coordinator?:ExecutionAttribution):Promise<boolean>;
  exit(position:Position,price:number,slippageBps:number,reason:PaperClose["exit_reason"],
    allowed?:()=>boolean, coordinator?:ExecutionAttribution, amountBps?:number):Promise<boolean>;
}
