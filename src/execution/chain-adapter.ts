import type { QuoteRequest, SwapQuote } from "./port.js";
import type { SignedTx, SimulationResult, TransactionIntent, TxReceipt, WalletChain } from "../wallet/types.js";

export type TransactionIdentifier = { id: string; expires_at_height?: number };
export type PreparedTransaction = { simulation: SimulationResult; sign: () => Promise<SignedTx> };

export interface SwapQuotes {
  quote(request: QuoteRequest): Promise<SwapQuote>;
}

export interface TransactionPreparation {
  prepare(intent: TransactionIntent): Promise<PreparedTransaction>;
  replace?(intent: TransactionIntent, identifier: TransactionIdentifier): Promise<PreparedTransaction | null>;
}

export interface TransactionDelivery {
  broadcast(bytes: Uint8Array): Promise<string>;
  receipt(intent: TransactionIntent, identifier: TransactionIdentifier): Promise<TxReceipt>;
}

export interface ChainAdapter extends TransactionPreparation, TransactionDelivery, Partial<SwapQuotes> {
  readonly chain: WalletChain;
  address(): Promise<string>;
}
