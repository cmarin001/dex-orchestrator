import { createPublicClient, decodeEventLog, decodeFunctionData, erc20Abi, getAddress, hexToBytes, http, keccak256, parseAbi } from "viem";
import type { Hex, TransactionSerializableEIP1559 } from "viem";
import { isEvmNetwork } from "../../domain/networks.js";
import { evmNetwork } from "./evm-networks.js";
import type { QuoteRequest } from "../../execution/port.js";
import { z } from "zod";
import type { WalletConfig } from "../../../schemas/wallet-config.js";
import type { EvmKey } from "../key-source.js";
import type { ChainAdapter } from "../../execution/chain-adapter.js";

export { networks } from "./evm-networks.js";
export const allowanceHolder = "0x0000000000001fF3684f28c67538d4D072C22734";
export const allowanceAbi = parseAbi(["function exec(address operator,address token,uint256 amount,address target,bytes data) payable returns (bytes)"]);
const settlerRegistry = "0x00000000000004533Fe15556B1E086BB1A72cEae";
const settlerRegistryAbi = parseAbi(["function ownerOf(uint256 feature) view returns (address)"]);
export const settlerAbi = parseAbi(["function execute((address recipient,address buyToken,uint256 minAmountOut) slippage,bytes[] actions,bytes32 zid) payable returns (bool)"]);
const amount = z.string().regex(/^(0|[1-9][0-9]{0,77})$/);
const positiveAmount = amount.refine(value => value !== "0");
const hex = z.custom<Hex>(x => typeof x === "string" && /^0x(?:[a-fA-F0-9]{2})+$/.test(x));
const quoteSchema = z.object({
  liquidityAvailable:z.literal(true), sellToken:z.string(),buyToken:z.string(),sellAmount:positiveAmount,minBuyAmount:positiveAmount,
  issues:z.object({allowance:z.null(),balance:z.null(),simulationIncomplete:z.literal(false)}),
  transaction:z.object({to:z.string(),data:hex,value:amount}),
});

export function evmAdapter(config: WalletConfig, key: EvmKey, apiKey: string, request = fetch,
  makeClient = createPublicClient): ChainAdapter {
  if (!isEvmNetwork(config.chain) || !apiKey) throw new Error("EVM_CONFIG_INVALID");
  const network = evmNetwork(config.chain);
  const { chain } = network;
  if (config.mev_protection && chain.id !== 1) throw new Error("MEV_RELAY_REQUIRES_ETHEREUM");
  const client = makeClient({chain,transport:http(config.rpc_url,{retryCount:0,timeout:10_000})});
  const relay = config.mev_protection ? makeClient({chain,transport:http("https://rpc.flashbots.net",{retryCount:0,timeout:10_000})}) : client;
  const chainId = config.chain;
  async function bindCalldata(intent: { token_in: string; token_out: string; amount_in: string; min_amount_out: string }, calldata: Hex) {
    const sellToken = getAddress(intent.token_in);
    const buyToken = getAddress(intent.token_out);
    try {
      const {args:[operator,token,inAmount,target,data]} = decodeFunctionData({abi:allowanceAbi,data:calldata});
      const {args:[minimum,actions]} = decodeFunctionData({abi:settlerAbi,data});
      if (operator !== target || getAddress(token) !== sellToken || inAmount !== BigInt(intent.amount_in) ||
          getAddress(minimum.recipient) !== getAddress(key.address) || getAddress(minimum.buyToken) !== buyToken ||
          minimum.minAmountOut < BigInt(intent.min_amount_out) || !actions.length) throw new Error();
      // The 0x registry's current taker Settler is authoritative for new signatures.
      const current = await client.readContract({address:settlerRegistry,abi:settlerRegistryAbi,functionName:"ownerOf",args:[2n]});
      if (getAddress(target) !== getAddress(current)) throw new Error();
    } catch { throw new Error("QUOTE_MISMATCH"); }
  }
  function sign(tx: TransactionSerializableEIP1559) {
    return async () => {
      const signed = await key.sign(tx);
      return {id:keccak256(signed),bytes:hexToBytes(signed)};
    };
  }
  async function feeBound(tx: TransactionSerializableEIP1559) {
    const execution = tx.gas! * tx.maxFeePerGas!;
    if (network.feeModel !== "op-stack") return execution;
    const { estimateL1Fee } = await import("viem/op-stack");
    const l1 = await estimateL1Fee(client,{...tx,account:key.address,chain});
    return execution + l1 * 2n;
  }
  async function requireChain() {
    if (await client.getChainId() !== chain.id) throw new Error("RPC_CHAIN_MISMATCH");
  }
  async function fetchQuote(input: QuoteRequest, minimum?: string) {
    const slip = z.number().int().min(0).max(10_000).parse(input.slippage_bps);
    const sellToken = getAddress(input.token_in);
    const buyToken = getAddress(input.token_out);
    const sellAmount = positiveAmount.parse(input.amount_in);
    if (sellToken === buyToken) throw new Error("ROUTE_MISMATCH");
    await requireChain();
    const url = new URL("https://api.0x.org/swap/allowance-holder/quote");
    url.search = new URLSearchParams({chainId:String(chain.id),sellToken,buyToken,sellAmount,
      taker:key.address,slippageBps:String(slip)}).toString();
    const response = await request(url,{headers:{"0x-api-key":apiKey,"0x-version":"v2"},signal:AbortSignal.timeout(10_000),redirect:"error"});
    if (!response.ok) throw new Error("QUOTE_UNAVAILABLE");
    const body: unknown = await response.json();
    const q = quoteSchema.parse(body);
    const to = getAddress(q.transaction.to);
    if (getAddress(q.sellToken) !== sellToken || getAddress(q.buyToken) !== buyToken ||
        q.sellAmount !== sellAmount || (minimum && BigInt(q.minBuyAmount) < BigInt(minimum)) ||
        to !== getAddress(allowanceHolder) || BigInt(q.transaction.value) !== 0n) throw new Error("QUOTE_MISMATCH");
    await bindCalldata({...input,min_amount_out:q.minBuyAmount},q.transaction.data);
    return {body,q,to};
  }
  return {
    chain:chainId,
    address:async () => key.address,
    async quote(input) {
      const {body,q} = await fetchQuote(input);
      const {buyAmount} = z.object({buyAmount:positiveAmount}).parse(body);
      if (BigInt(buyAmount) < BigInt(q.minBuyAmount)) throw new Error("QUOTE_MISMATCH");
      return {...input,provider:"0x",amount_out:buyAmount,min_amount_out:q.minBuyAmount,retrieved_at:Date.now()};
    },
    async prepare(intent) {
      if (intent.route !== "0x") throw new Error("ROUTE_MISMATCH");
      const {q,to} = await fetchQuote({...intent,slippage_bps:0},intent.min_amount_out);
      const call = {account:key.address,to,data:q.transaction.data,value:0n};
      try { await client.call(call); } catch { throw new Error("SIMULATION_FAILED"); }
      const gas = (await client.estimateGas(call)*120n + 99n)/100n;
      const fees = await client.estimateFeesPerGas({type:"eip1559"});
      const tx = {type:"eip1559" as const,chainId:chain.id,to,data:call.data,value:0n,gas,...fees};
      const cost = await feeBound(tx);
      return {simulation:{ok:true,max_fee_native:String(cost)},sign:async () => {
        const nonce = await client.getTransactionCount({address:key.address,blockTag:"pending"});
        return sign({...tx,nonce})();
      }};
    },
    async replace(intent,{id}) {
      if (await client.getChainId() !== chain.id) return null;
      // An absent or already included original is not evidence that a replacement is safe.
      const old = await client.getTransaction({hash:id as Hex}).catch(() => undefined);
      if (!old || old.hash.toLowerCase() !== id.toLowerCase() || old.blockHash !== null ||
          old.type !== "eip1559" || !old.to || getAddress(old.to) !== getAddress(allowanceHolder) ||
          getAddress(old.from) !== key.address || old.value !== 0n ||
          old.chainId !== chain.id || old.maxFeePerGas === undefined || old.maxPriorityFeePerGas === undefined) return null;
      if (await client.getTransactionCount({address:key.address,blockTag:"latest"}) !== old.nonce) return null;
      await bindCalldata(intent,old.input);
      const call = {account:key.address,to:old.to,data:old.input,value:0n};
      try { await client.call(call); } catch { return null; }
      const market = await client.estimateFeesPerGas({type:"eip1559"});
      const bump = (previous: bigint, suggested: bigint) => {
        const floor = (previous * 120n + 99n) / 100n + 1n;
        return suggested > floor ? suggested : floor;
      };
      const priority = bump(old.maxPriorityFeePerGas,market.maxPriorityFeePerGas);
      const maximum = bump(old.maxFeePerGas,market.maxFeePerGas);
      const tx = {type:"eip1559" as const,chainId:chain.id,nonce:old.nonce,to:old.to,data:old.input,value:0n,
        gas:old.gas,maxPriorityFeePerGas:priority,maxFeePerGas:maximum > priority ? maximum : priority,
        accessList:old.accessList};
      const cost = await feeBound(tx);
      return {simulation:{ok:true,max_fee_native:String(cost)},sign:sign(tx)};
    },
    broadcast:bytes => relay.sendRawTransaction({serializedTransaction:("0x"+Buffer.from(bytes).toString("hex")) as Hex}),
    async receipt(intent,{id}) {
      const tx_hash = id as Hex;
      const pending = {chain:chainId,tx_hash,status:"pending"} as const;
      await requireChain();
      const rc = await client.getTransactionReceipt({hash:tx_hash}).catch(() => undefined);
      if (!rc || rc.transactionHash.toLowerCase() !== tx_hash.toLowerCase()) return pending;
      const height = await client.getBlockNumber({cacheTime:0});
      if (height - rc.blockNumber + 1n < BigInt(config.confirmations ?? network.minimumConfirmations)) return pending;
      const block = await client.getBlock({blockNumber:rc.blockNumber});
      if (block.hash !== rc.blockHash) return pending;
      const fee_native = (rc.gasUsed*rc.effectiveGasPrice + ((rc as {l1Fee?:bigint}).l1Fee ?? 0n)).toString();
      if (rc.status === "reverted") return {chain:chainId,tx_hash,status:"failed",fee_native};
      const wallet = key.address.toLowerCase();
      const deltas = new Map<string,bigint>();
      for (const log of rc.logs) {
        const asset = log.address.toLowerCase();
        if (asset !== intent.token_in.toLowerCase() && asset !== intent.token_out.toLowerCase()) continue;
        try {
          const {args} = decodeEventLog({abi:erc20Abi,eventName:"Transfer",data:log.data,topics:log.topics});
          const delta = (args.to.toLowerCase() === wallet ? args.value : 0n) - (args.from.toLowerCase() === wallet ? args.value : 0n);
          deltas.set(asset,(deltas.get(asset) ?? 0n)+delta);
        } catch { continue; }
      }
      const input = -(deltas.get(intent.token_in.toLowerCase()) ?? 0n);
      const output = deltas.get(intent.token_out.toLowerCase()) ?? 0n;
      return {chain:chainId,tx_hash,status:"confirmed",fee_native,
        ...(input > 0n ? {amount_in:input.toString()} : {}), ...(output > 0n ? {amount_out:output.toString()} : {})};
    },
  };
}
