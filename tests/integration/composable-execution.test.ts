import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeEventTopics, encodeFunctionData, encodeAbiParameters, erc20Abi, keccak256, zeroHash } from "viem";
import type { createPublicClient, Hex } from "viem";
import { walletFixture, caps, noWait } from "../wallet-fixture.js";
import { defaultRisk } from "../../schemas/risk-config.js";
import { Equity } from "../../src/state/equity.js";
import { Positions } from "../../src/state/positions.js";
import { createLiveExecution } from "../../src/wallet/live.js";
import { createSigner } from "../../src/wallet/signer.js";
import { allowanceAbi, allowanceHolder, evmAdapter, settlerAbi } from "../../src/wallet/signers/evm.js";
import { evmNetworks } from "../../src/domain/networks.js";

const account = "0x0000000000000000000000000000000000000011";
const stable = "0x0000000000000000000000000000000000000022";
const token = "0x0000000000000000000000000000000000000033";
const pair = "0x0000000000000000000000000000000000000044";
const venue = "0x0000000000000000000000000000000000000055";

function transfer(address: Hex, from: Hex, to: Hex, value: bigint) {
  return {
    address,
    topics: encodeEventTopics({abi:erc20Abi,eventName:"Transfer",args:{from,to}}),
    data: encodeAbiParameters([{type:"uint256"}], [value]),
  };
}

function lane(chain: "ethereum" | "polygon", positions: Positions, equity: Equity) {
  const config = {...caps,chain,per_trade_limit_cents:150,daily_limit_cents:300};
  const network = evmNetworks[chain];
  const {journal,audit} = walletFixture();
  let chainId = network.chainId as number;
  let unavailable = false;
  let canonical = false;
  let height = 20n;
  let sendCount = 0;
  let signCount = 0;
  let providerCount = 0;
  let malformed = false;
  let allowedSettler: Hex = venue;
  let pendingLogs: ReturnType<typeof transfer>[] = [];
  const included = new Map<Hex, ReturnType<typeof transfer>[]>();
  const rpc = {
    readContract:async({args}:{args:bigint[]})=>{assert.deepEqual(args,[2n]);return allowedSettler;},
    getChainId:async()=>{if (unavailable) throw new Error("rpc timeout"); return chainId;},
    call:async()=>undefined, estimateGas:async()=>100n,
    estimateFeesPerGas:async()=>({maxFeePerGas:2n,maxPriorityFeePerGas:1n}),
    getTransactionCount:async()=>sendCount,
    getTransaction:async()=>undefined,
    sendRawTransaction:async({serializedTransaction}:{serializedTransaction:Hex})=>{
      sendCount++;
      included.set(keccak256(serializedTransaction),pendingLogs);
      throw new Error("broadcast acknowledgement lost");
    },
    getTransactionReceipt:async({hash}:{hash:Hex})=> included.has(hash) ?
      {transactionHash:hash,blockNumber:20n,blockHash:"canonical",status:"success",gasUsed:100n,effectiveGasPrice:2n,logs:included.get(hash)} : undefined,
    getBlockNumber:async()=>height,
    getBlock:async()=>({hash:canonical ? "canonical" : "orphan"}),
  };
  const adapter = evmAdapter(config,{address:account,sign:async tx=>{
    assert.equal(tx.chainId,network.chainId);
    return ++signCount === 1 ? "0x01" : "0x02";
  }},"fixture-key",async (url)=>{
    providerCount++;
    const query = new URL(String(url)).searchParams;
    assert.equal(query.get("chainId"),String(network.chainId));
    const sell = query.get("sellToken")! as Hex;
    const buy = query.get("buyToken")! as Hex;
    const amountIn = BigInt(query.get("sellAmount")!);
    const amountOut = sell.toLowerCase() === stable ? 100n : 120n;
    const minimum = amountOut - 1n;
    const inner = encodeFunctionData({abi:settlerAbi,args:[{recipient:account,buyToken:buy,minAmountOut:minimum},["0x12"],zeroHash]});
    const calldata = encodeFunctionData({abi:allowanceAbi,args:[venue,sell,amountIn,venue,inner]});
    pendingLogs = [transfer(sell,account,venue,amountIn),transfer(buy,venue,account,amountOut)];
    return Response.json({liquidityAvailable:true,sellToken:sell,buyToken:malformed ? venue : buy,sellAmount:String(amountIn),
      buyAmount:String(amountOut),minBuyAmount:String(minimum),
      issues:{allowance:null,balance:null,simulationIncomplete:false},
      transaction:{to:allowanceHolder,data:calldata,value:"0"}});
  },(()=>rpc) as unknown as typeof createPublicClient);

  const create = () => createLiveExecution({config,positions,equity,journal,audit,enabled:()=>true,stable,
    stableDecimals:2,usdPerUnit:1,decimals:new Map([[token,2]]),signer:createSigner(adapter,config,audit,journal,noWait)});
  const identity = {chain, token, pair,run_id:"same-signal"};
  return {create,identity,journal,setChain:(id:number)=>{chainId=id;},setUnavailable:(value:boolean)=>{unavailable=value;},
    setCanonical:()=>{canonical=true;},advance:()=>{height++;},malform:()=>{malformed=true;},providerCount:()=>providerCount,
    setSettler:(address:Hex)=>{allowedSettler=address;},sends:()=>sendCount};
}

test("two EVM networks quote and settle with separate RPC and replay, even with identical asset addresses",async()=>{
  const positions = new Positions();
  const equity = new Equity(10_000);
  const ethereum = lane("ethereum",positions,equity);
  const polygon = lane("polygon",positions,equity);
  const entry = {token,sizeCents:100};
  ethereum.setChain(137);
  await assert.rejects(ethereum.create().quote!(entry,75),/RPC_CHAIN_MISMATCH/);
  assert.equal(ethereum.providerCount(),0);
  ethereum.setChain(1);
  ethereum.setUnavailable(true);
  const [,success] = await Promise.allSettled([ethereum.create().quote!(entry,75),polygon.create().quote!(entry,75)]);
  assert.equal(success.status,"fulfilled");
  if (success.status === "fulfilled") assert.equal(success.value.amount_out,"100");
  ethereum.setUnavailable(false);
  const policy = {mode:"profit_only" as const,entry_at:Date.now(),entry_price:1,
    max_hold_sec:3600,min_profit_bps_for_exit:25,timeout_ladder:defaultRisk.timeout_ladder};
  const price = 1.02;
  for (const current of [ethereum,polygon]) {
    assert.equal(await current.create().enter(current.identity,100,price,100,policy),false);
    assert.equal(current.sends(),1);
    await current.create().reconcile();
    assert.equal(positions.get(current.identity),undefined);
    current.setCanonical();
  }
  await ethereum.create().reconcile();
  assert.equal(positions.get(ethereum.identity),undefined,"Ethereum confirmation depth has not been met");
  await polygon.create().reconcile();
  assert.equal(positions.get(polygon.identity)?.live_amount,"100");
  ethereum.advance();
  await ethereum.create().reconcile();
  assert.equal(positions.get(ethereum.identity)?.live_amount,"100");
  assert.equal(positions.count,2);
  for (const current of [ethereum,polygon]) {
    assert.equal((await current.create().quote!({position:positions.get(current.identity)!},75)).amount_out,"120");
    await current.create().exit(positions.get(current.identity)!,1.15,100,"manual");
    current.advance();
    await current.create().reconcile();
    await current.create().reconcile();
    assert.equal(current.sends(),2);
    assert.deepEqual(current.journal.filter(row=>row.stage==="live_settled").map(row=>row.status),["live_fill","live_close"]);
  }
  ethereum.setSettler(pair);
  await assert.rejects(ethereum.create().quote!(entry,75),/QUOTE_MISMATCH/);
  polygon.malform();
  await assert.rejects(polygon.create().quote!(entry,75),/QUOTE_MISMATCH/);
  assert.equal(positions.count,0);
});

test("enrolled EVM networks have unique chain IDs and matching SDK bindings", async()=>{
  const { marketNetworks } = await import("../../src/domain/networks.js");
  const { evmNetwork } = await import("../../src/wallet/signers/evm-networks.js");
  const { walletConfigSchema } = await import("../../schemas/wallet-config.js");
  const ids = new Set<number>();
  for (const chain of marketNetworks) {
    if (chain === "solana") continue;
    const {chainId,gasAsset,chain:sdk} = evmNetwork(chain);
    assert.equal(ids.has(chainId),false);
    assert.equal(sdk.nativeCurrency.symbol,gasAsset);
    assert.equal(sdk.id,chainId);
    ids.add(chainId);
  }
  assert.throws(()=>walletConfigSchema.parse({...caps,chain:"hyperevm"}));
});
