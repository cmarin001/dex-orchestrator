import assert from "node:assert/strict";
import { test } from "node:test";
import { Transaction } from "@scure/btc-signer";
import { bitcoinKey } from "../../src/wallet/key-source.js";
import { bitcoinAdapter } from "../../src/wallet/signers/bitcoin.js";
import { createSigner } from "../../src/wallet/signer.js";
import { caps, intent, noWait, walletFixture } from "../wallet-fixture.js";

test("Bitcoin verifies the PSBT recipient, amount and fee cap before signing", async ()=>{
  const key = await bitcoinKey({BITCOIN_PRIVATE_KEY:"01".padStart(64,"0")},false);
  const recipient = await bitcoinKey({BITCOIN_PRIVATE_KEY:"02".padStart(64,"0")},false);
  let signed = 0;
  const config={...caps,chain:"bitcoin" as const};
  const methods:Record<string,unknown> = {getblockchaininfo:{chain:"main"},estimatesmartfee:{feerate:.00001},
    listunspent:[{txid:"01".repeat(32),vout:0,amount:.001,scriptPubKey:Buffer.from(key.script).toString("hex"),safe:true}],
    testmempoolaccept:[{allowed:true}]};
  const adapter = bitcoinAdapter(config,{...key,sign:async tx=>{
    signed++;
    assert.deepEqual(Buffer.from(tx.getOutput(0).script!),Buffer.from(recipient.script));
    assert.equal(tx.getOutput(0).amount,1000n);
    await key.sign(tx);
  }},false,async (_url,init)=>{
    const body=JSON.parse(String(init?.body));
    return Response.json({error:null,result:methods[body.method] ?? null});
  });
  const {audit,journal} = walletFixture();
  const signer = createSigner(adapter,config,audit,journal,noWait);
  const order={...intent,chain:"bitcoin" as const,route:"native" as const,token_in:key.address,token_out:recipient.address,
    amount_in:"1000",min_amount_out:"1000",max_fee_native:"1"};
  await assert.rejects(signer.signAndSend(order),/FEE_LIMIT_EXCEEDED/);
  assert.equal(signed,0);
  await signer.signAndSend({...order,max_fee_native:"1000"});
  assert.equal(signed,1);
});

test("Bitcoin RBF reuses every input and preserves the payment while reducing change", async ()=>{
  const key = await bitcoinKey({BITCOIN_PRIVATE_KEY:"01".padStart(64,"0")},false);
  const recipient = await bitcoinKey({BITCOIN_PRIVATE_KEY:"02".padStart(64,"0")},false);
  const script = Buffer.from(key.script).toString("hex");
  const txid = "01".repeat(32);
  const config={...caps,chain:"bitcoin" as const};
  const sent:Transaction[] = [];
  let original: Transaction | undefined;
  let originalFee = 0n;
  const methods:Record<string,unknown> = {getblockchaininfo:{chain:"main"},estimatesmartfee:{feerate:.00001},
    listunspent:[{txid,vout:0,amount:.001,scriptPubKey:script,safe:true}],
    gettxout:{value:.001,confirmations:3,scriptPubKey:{hex:script}},
    getnetworkinfo:{incrementalfee:.00001},testmempoolaccept:[{allowed:true}]};
  const adapter = bitcoinAdapter(config,{...key,sign:async tx=>{
    if (!original) originalFee=tx.fee;
    await key.sign(tx);
  }},false,async (_url,init)=>{
    const {method,params}=JSON.parse(String(init?.body));
    if (method==="sendrawtransaction") {
      const tx=Transaction.fromRaw(Buffer.from(params[0],"hex"));
      sent.push(tx);
      original ??= tx;
      return Response.json({error:null,result:tx.id});
    }
    if (method==="getmempoolentry") return Response.json({error:null,result:{fees:{base:Number(originalFee)/1e8},descendantcount:1}});
    if (method==="getrawtransaction" && original && params[0]===original.id) {
      return Response.json({error:null,result:{txid:original.id,confirmations:0,
        vsize:original.vsize,version:2,locktime:0,vin:[{txid,vout:0,sequence:0xfffffffd}],
        vout:Array.from({length:original.outputsLength},(_,i)=>{
          const out=original!.getOutput(i);
          return {value:Number(out.amount)/1e8,scriptPubKey:{hex:Buffer.from(out.script!).toString("hex")}};
        })}});
    }
    return Response.json({error:null,result:methods[method] ?? null});
  });
  const {audit,journal} = walletFixture();
  const order={...intent,chain:"bitcoin" as const,route:"native" as const,token_in:key.address,token_out:recipient.address,
    amount_in:"1000",min_amount_out:"1000"};
  const status=await createSigner(adapter,config,audit,journal,noWait).signAndSend(order);
  assert.equal(status.status,"pending");
  assert.equal(sent.length,2);
  assert.equal(status.tx_hash,sent[1]!.id);
  assert.deepEqual(sent[0]!.getInput(0).txid,sent[1]!.getInput(0).txid);
  assert.deepEqual(sent[0]!.getOutput(0),sent[1]!.getOutput(0));
  assert.ok(sent[1]!.getOutput(1).amount! < sent[0]!.getOutput(1).amount!);
});

test("Bitcoin Core simulator reconciles a signed transfer once after an ambiguous send and restart", async ()=>{
  const key = await bitcoinKey({BITCOIN_PRIVATE_KEY:"01".padStart(64,"0")},true);
  const recipient = await bitcoinKey({BITCOIN_PRIVATE_KEY:"02".padStart(64,"0")},true);
  const script = Buffer.from(key.script).toString("hex");
  const config = {...caps,chain:"bitcoin" as const};
  const {audit,journal} = walletFixture();
  const order = {...intent,chain:"bitcoin" as const,route:"native" as const,token_in:key.address,token_out:recipient.address,
    amount_in:"1000",min_amount_out:"1000"};
  let confirmations = 0;
  let sendCount = 0;
  let wrongId = true;
  let transaction: Transaction | undefined;
  const responses: Record<string,unknown> = {getblockchaininfo:{chain:"test"},estimatesmartfee:{feerate:.00001},
    listunspent:[{txid:"ab".repeat(32),vout:0,amount:.001,scriptPubKey:script,safe:true}],
    testmempoolaccept:[{allowed:true}]};
  const adapter = bitcoinAdapter(config,key,true,async (_url,init)=>{
    const {method,params} = JSON.parse(String(init?.body));
    if (method === "sendrawtransaction") {
      sendCount++;
      transaction = Transaction.fromRaw(Buffer.from(params[0],"hex"));
      assert.deepEqual(transaction.getOutput(0).script,recipient.script);
      assert.deepEqual(transaction.getOutput(1).script,key.script);
      assert.equal(transaction.getOutput(0).amount,1000n);
      const fee = 100_000n - transaction.getOutput(0).amount! - transaction.getOutput(1).amount!;
      assert.ok(fee > 0n && fee <= BigInt(config.max_fee_native));
      throw new Error("Core accepted the transaction before the connection closed");
    }
    if (method === "getrawtransaction" && transaction) {
      assert.equal(params[0],transaction.id);
      const vout = Array.from({length:transaction.outputsLength},(_,i)=>{
        const output = transaction!.getOutput(i);
        return {value:Number(output.amount)/1e8,scriptPubKey:{hex:Buffer.from(output.script!).toString("hex")}};
      });
      return Response.json({error:null,result:{txid:wrongId ? "ff".repeat(32) : transaction.id,confirmations,vout}});
    }
    return Response.json({error:null,result:responses[method] ?? null});
  });
  const signer = () => createSigner(adapter,config,audit,journal,noWait);
  const sent = await signer().signAndSend(order);
  assert.equal(sent.status,"pending");
  confirmations = 2;
  assert.equal((await signer().reconcile(order))?.status,"pending");
  wrongId = false;
  const settled = await signer().reconcile(order);
  assert.equal(settled?.tx_hash,sent.tx_hash);
  assert.equal(settled?.status,"confirmed");
  assert.equal(settled?.amount_out,"1000");
  assert.deepEqual(await signer().reconcile(order),settled);
  assert.equal(sendCount,1);
  assert.equal(journal.filter(row=>row.stage==="wallet" && (row.detail as {event:string}).event==="receipt").length,1);
});
