import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import { test, type TestContext } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Keypair } from "@solana/web3.js";
import { tradeKey, type Target } from "../../schemas/common.js";
import { ReconCache } from "../../src/cache/recon-cache.js";
import { commandSchema, Inbox } from "../../src/control/commands.js";
import { ownerInputs } from "../../src/control/owner-contract.js";
import { ControlPlane } from "../../src/control/plane.js";
import { changes } from "../../src/control/phase3.js";
import { ownerWorker } from "../../src/control/owner-worker.js";
import { createControl, controlInputs } from "../../src/control/service.js";
import { safetyActions } from "../../src/control/safety.js";
import { WorkerControls } from "../../src/control/worker.js";
import { watchPositions } from "../../src/exits/watcher.js";
import { fileAudit, readJournal } from "../../src/logging/logger.js";
import { createMcpHttp } from "../../src/mcp/http.js";
import { createMcp } from "../../src/mcp/tools.js";
import { initialSettings } from "../../src/mode/config.js";
import { ModeRuntime } from "../../src/mode/runtime.js";
import { Budget } from "../../src/providers/budget.js";
import { Registry } from "../../src/strategies/registry.js";
import { localAgent } from "../../src/mode/local-agent.js";
import type { Pipeline } from "../../src/orchestrator/pipeline.js";
import { Equity } from "../../src/state/equity.js";
import { Positions } from "../../src/state/positions.js";
import { riskSnapshot } from "../../src/state/risk-config.js";
import { createLiveExecution } from "../../src/wallet/live.js";
import { createSigner, type ChainAdapter } from "../../src/wallet/signer.js";
import { config, target as base } from "../control-fixture.js";
import { caps, noWait } from "../wallet-fixture.js";

const token = "fixture-bearer-owner-01234567890123456789";
const address = (seed: number) => Keypair.fromSeed(new Uint8Array(32).fill(seed)).publicKey.toBase58();
const solana = {chain:"solana",token:address(1),pair:address(2)} as const;

async function fixture(t:TestContext, target: Target) {
  const dir = await mkdtemp(join(tmpdir(), "hermes-owner-"));
  t.after(() => rm(dir, {recursive:true,force:true}));
  const paths = {auditPath:join(dir,"audit.jsonl"),riskPath:join(dir,"risk.jsonl"),inboxPath:join(dir,"inbox")};
  const audit = fileAudit(paths.auditPath);
  const abort = new AbortController();
  t.after(() => abort.abort());
  const marks = {mark:async () => ({price_usd:2,source:"fixture"})};
  const cache = new ReconCache();
  const now = Date.now();
  const value = (value:number) => ({value,source:"fixture",fetched_at:now});
  cache.track(target,true);
  cache.put({
    target,
    market:{trigger:"new_pair",source_fetched_at:now,price_usd:value(2),liquidity_usd:value(50_000),
      vol_1h_usd:value(20_000),age_sec:value(900)},
    security:{assessment:"clear",sources_disagree:false,source_fetched_at:now,
      checks_raw:{renounced:true,mint_auth_disabled:true,freeze_auth_disabled:true,lp_locked_or_burned:true,
        honeypot_sim_ok:true,holder_top10_pct:12},
      provenance:{holder_top10_pct:{source:"fixture",ok:true,fetched_at:now}}},
  });
  const control = createControl(paths);
  const hosts: string[] = [];
  const server = createMcpHttp(control, token, "hermes-owner", hosts, false, true).listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const bound = server.address();
  assert.ok(bound && typeof bound === "object");
  const url = new URL("http://127.0.0.1:" + bound.port + "/mcp");
  hosts.push(url.host);
  const client = new Client({name:"hermes-compatible-test",version:"1.0.0"});
  await client.connect(new StreamableHTTPClientTransport(url, {requestInit:{headers:{Authorization:"Bearer " + token}}}));
  t.after(() => client.close());
  async function call(name:string, args:Record<string,unknown> = {}) {
    const result = await client.callTool({name,arguments:args});
    assert.ok(!result.isError, JSON.stringify(result));
    return result.structuredContent as Record<string, unknown>;
  }
  async function worker() {
    const journal = await readJournal(paths.auditPath);
    const liveConfigured = target.chain === "solana";
    const sessionId = randomUUID();
    const positions = new Positions();
    const settings = await initialSettings({});
    if (liveConfigured) {
      const limits = settings.chain.memecoinFilters.base!;
      settings.chain = { ...settings.chain, enabledChains:["solana"],perChainCapitalPct:{solana:1},
        assetClasses:{solana:["memecoin"]},memecoinFilters:{solana:limits} };
    }
    const registry = new Registry();
    await registry.reload();
    const plane = new ControlPlane(settings,registry,new Budget(join(dir,"budget.jsonl")),audit);
    const controls = new WorkerControls(new Inbox(paths.inboxPath),paths.riskPath,cache,audit,liveConfigured,plane,undefined,sessionId);
    for (const event of journal) { plane.replay(event); controls.replay(event); }
    await audit({stage:"worker_session_started",status:"ok",detail:{session_id:sessionId},gaps:[]});
    const readRisk = () => riskSnapshot(paths.riskPath,false,60_000);
    const pipeline: Pipeline = {audit,positions,equity:new Equity(100_000),call:localAgent,mode:new ModeRuntime(plane,localAgent),
      maxOpenPositions:5,maxPositionBps:100,exitMode:"profit_only",executionMode:liveConfigured ? "live" : "paper",
      entriesBlocked:() => controls.paused,riskSnapshot:readRisk,riskConfig:async () => (await readRisk()).config};
    const runOwner = ownerWorker({pipeline,cache,marks,controls,auditPath:paths.auditPath,signal:abort.signal});
    return {pipeline,controls,journal,positions,drain:() => controls.drain(positions,runOwner)};
  }
  return {paths,control,worker,audit,abort,marks,call,client,url,dir};
}

test("authenticated MCP executes paper entry and full close, and publishes parity from registrations", async t => {
  const f = await fixture(t,base);
  assert.equal((await fetch(f.url,{method:"POST"})).status,401);
  assert.equal((await fetch(f.url,{method:"POST",headers:{Authorization:"Bearer dashboard-token"}})).status,401);
  const worker = await f.worker();
  const listed = (await f.client.listTools()).tools.map(tool=>tool.name).sort();
  const { items } = await f.call("get_owner_parity");
  assert.ok(Array.isArray(items));
  assert.deepEqual(items.map(({tool}) => tool).sort(),listed);
  for (const command of [...Object.keys(changes),...Object.keys(ownerInputs),...safetyActions.map(action=>action.replaceAll("-","_"))]) {
    assert.ok(listed.includes(command),command);
  }
  for (const path of Object.keys(controlInputs)) {
    assert.ok(items.some(row => row.path === "/api/v1/controls/" + path), path);
  }
  assert.equal((await f.call("update_risk",{request_id:"configuration",config})).state,"queued");
  await worker.drain();
  assert.equal((await f.call("get_receipts_request_id",{request_id:"configuration"})).state,"applied");
  assert.deepEqual((await f.call("get_risk")).config,config);
  await f.call("set_watch_target",{request_id:"watch",target:base});
  await worker.drain();
  assert.deepEqual((await f.call("get_watchlist")).items,[base]);
  assert.deepEqual((await f.worker()).controls.watched([]),[base]);
  await f.call("request_quote",{request_id:"quote",side:"entry",target:base,size_cents:100});
  await worker.drain();
  assert.equal((await f.call("get_execution_status",{request_id:"quote"})).state,"quoted");
  const entry = {request_id:"paper-buy",target:base,size_cents:100};
  assert.equal((await f.call("submit_entry_swap",entry)).state,"queued");
  assert.equal((await f.call("get_execution_status",{request_id:entry.request_id})).state,"queued");
  await worker.drain();
  const fill = await f.call("get_execution_status",{request_id:entry.request_id});
  assert.equal(fill.state,"paper_fill");
  assert.equal(fill.position_run_id,"owner-paper-buy");
  assert.equal((await f.call("submit_entry_swap",entry)).state,"applied");
  assert.ok((await f.client.callTool({name:"submit_entry_swap",arguments:{...entry,size_cents:101}})).isError);
  await f.call("close_position",{request_id:"paper-close",run_id:fill.position_run_id});
  await worker.drain();
  assert.equal((await f.call("get_execution_status",{request_id:"paper-close"})).state,"awaiting_exit");
  assert.ok(worker.controls.ownerExits.has(tradeKey(worker.positions.list()[0]!)));
  const watcher = watchPositions(worker.positions,worker.pipeline.equity,f.audit,f.abort.signal,localAgent,20,
    worker.controls.exits,undefined,undefined,undefined,undefined,undefined,f.marks,undefined,undefined,worker.controls.ownerExits);
  try {
    let result = await f.call("get_execution_status",{request_id:"paper-close"});
    for (let tries=0; result.state !== "paper_close" && tries < 50; tries++) {
      await sleep(20);
      result = await f.call("get_execution_status",{request_id:"paper-close"});
    }
    assert.equal(result.state,"paper_close");
  } finally { f.abort.abort(); await watcher; }
  const journal = await readJournal(f.paths.auditPath);
  assert.equal(journal.filter(e=>e.status==="paper_fill").length,1);
  assert.equal(journal.filter(e=>e.status==="paper_close").length,1);
  assert.equal(worker.positions.count,0);
  for (const event of journal.filter(e=>e.status==="paper_fill" || e.status==="paper_close")) {
    assert.equal((event.detail as {coordinator:{actor:string}}).coordinator.actor,"hermes-owner");
  }
});

test("authenticated Solana MCP entry reaches signer once through timeout, retry and fresh worker replay", async t => {
  const f = await fixture(t,solana);
  await f.audit({stage:"execution_mode",status:"ok",detail:{mode:"live",chain:"solana"},gaps:[]});
  let broadcasts = 0;
  let confirmed = false;
  const adapter: ChainAdapter = {
    chain:"solana",address:async()=>address(3),
    quote:async request=>({...request,provider:"fixture",amount_out:"50",min_amount_out:"50",retrieved_at:Date.now()}),
    prepare:async intent=>({simulation:{ok:true,max_fee_native:"1"},
      sign:async()=>({id:intent.reduce_only ? "exit-signature" : "local-signature",bytes:Uint8Array.of(1)})}),
    broadcast:async()=>{broadcasts++;throw new Error("RPC timed out after accepting transaction");},
    receipt:async (intent, {id})=>confirmed
      ? {chain:"solana",status:"confirmed",tx_hash:id,amount_in:intent.amount_in,amount_out:intent.reduce_only ? "1000000" : "50"}
      : {chain:"solana",status:"pending",tx_hash:id},
  };
  const wallet = {...caps,chain:"solana" as const};
  async function runtime() {
    const worker = await f.worker();
    const {controls,pipeline,positions,journal} = worker;
    const signer = createSigner(adapter,wallet,f.audit,journal,noWait,intent=>
      intent.reduce_only ? controls.liveExitEnabled : controls.liveExecutionEnabled,()=>controls.safety.state());
    const enabled = () => controls.liveExecutionEnabled;
    pipeline.live = createLiveExecution({config:wallet,signer,audit:f.audit,journal,positions,equity:pipeline.equity,
      stable:address(4),stableDecimals:6,usdPerUnit:1,decimals:new Map([[solana.token,2]]),enabled,exitAllowed:() => controls.liveExitEnabled});
    return worker;
  }
  const worker = await runtime();
  await f.call("set_mode",{request_id:"human",reason:"fixture",config:{mode:"human",humanApprovalRequired:true}});
  await worker.drain();
  assert.equal((await f.call("get_mode")).humanApprovalRequired,true);
  const input = {request_id:"live-buy",target:solana,size_cents:100};
  assert.ok((await f.client.callTool({name:"submit_entry_swap",arguments:{...input,target:{...solana,token:"1".repeat(33)}}})).isError);
  await f.call("request_quote",{...input,request_id:"live-quote",side:"entry"});
  await worker.drain();
  const quote = await f.call("get_execution_status",{request_id:"live-quote"});
  assert.equal((quote.result as {quote:{kind:string}}).quote.kind,"provider_quote");
  await f.call("set_live_execution",{request_id:"arm",enabled:true});
  await worker.drain();
  assert.equal((await f.call("get_status")).live_execution_enabled,true);
  await f.call("submit_entry_swap",input);
  await worker.drain();
  const pending = await f.call("get_execution_status",{request_id:input.request_id});
  assert.equal(pending.state,"pending_reconciliation");
  assert.equal(pending.tx_hash,"local-signature");
  assert.equal(worker.positions.count,0);
  assert.equal(broadcasts,1);
  // Simulate process loss after the intent reached disk, before its inbox completion marker.
  await rm(join(f.paths.inboxPath,"done-live-buy"));
  const beforeRestart = (await readJournal(f.paths.auditPath)).filter(row =>
    row.stage !== "control" || commandSchema.parse(row.detail).id !== "live-buy");
  await writeFile(f.paths.auditPath,beforeRestart.map(row=>JSON.stringify(row)).join("\n")+"\n");
  const restarted = await runtime();
  assert.equal(restarted.controls.liveExecutionEnabled,false);
  await f.call("submit_entry_swap",input);
  await f.call("reconcile_transactions",{request_id:"reconcile-pending"});
  await restarted.drain();
  assert.equal((await f.call("get_execution_status",{request_id:input.request_id})).state,"pending_reconciliation");
  confirmed = true;
  await f.call("reconcile_transactions",{request_id:"reconcile-confirmed"});
  await restarted.drain();
  assert.equal((await f.call("get_execution_status",{request_id:input.request_id})).state,"live_fill");
  assert.equal(restarted.positions.count,1);
  assert.equal(broadcasts,1);
  const position = restarted.positions.list()[0]!;
  await f.call("submit_exit_swap",{request_id:"live-exit",run_id:position.run_id});
  await restarted.drain();
  const watcher = watchPositions(restarted.positions,restarted.pipeline.equity,f.audit,f.abort.signal,localAgent,20,
    restarted.controls.exits,restarted.pipeline.live,async()=>150,restarted.pipeline.mode,
    () => false,() => false,f.marks,undefined,undefined,restarted.controls.ownerExits);
  try {
    let result = await f.call("get_execution_status",{request_id:"live-exit"});
    for (let tries=0; result.state !== "live_close" && tries < 50; tries++) {
      await sleep(20);
      result = await f.call("get_execution_status",{request_id:"live-exit"});
    }
    assert.equal(result.state,"live_close");
    assert.equal(result.tx_hash,"exit-signature");
  } finally { f.abort.abort(); await watcher; }
  assert.equal(broadcasts,2);
  assert.equal(restarted.positions.count,0);
  const journal = await readJournal(f.paths.auditPath);
  assert.equal(journal.filter(row=>row.status==="live_fill").length,1);
  assert.equal(journal.filter(row=>row.status==="live_close").length,1);
  assert.equal(journal.filter(row=>row.stage==="strategy_signal").length,0);
});

test("old MCP profiles cannot call Hermes owner commands", async t => {
  const f = await fixture(t,base);
  for (const profile of [{readOnly:false}, {readOnly:true}, {readOnly:false,harness:{grants:{}}}]) {
    const server = createMcp(f.control,"legacy",profile.readOnly,profile.harness);
    const client = new Client({name:"legacy-test",version:"1.0.0"});
    const [remote,local] = InMemoryTransport.createLinkedPair();
    await server.connect(local);
    await client.connect(remote);
    try {
      const tools = (await client.listTools()).tools;
      for (const name of [...Object.keys(ownerInputs), ...safetyActions.map(action=>action.replaceAll("-","_")),
        "get_execution_status", "get_owner_parity"]) {
        assert.ok(!tools.some(tool=>tool.name === name));
        assert.ok((await client.callTool({name})).isError);
      }
    } finally { await client.close(); await server.close(); }
  }
});

test("owner safety controls reach the shared worker gate without a browser approval", async t => {
  const f = await fixture(t,base);
  const worker = await f.worker();
  assert.equal((await f.call("flatten",{request_id:"flatten"})).state,"reduce_only");
  assert.equal(worker.controls.safety.flattenRequested(),true);
  assert.equal(worker.controls.paused,true);
  assert.equal((await f.call("emergency_stop",{request_id:"stop"})).state,"reduce_only");
  assert.equal((await f.call("disarm_signer",{request_id:"disarm",confirmation:"DISARM"})).state,"disarmed");
  assert.equal(worker.controls.safety.state(),"disarmed");
  assert.equal(worker.controls.safety.flattenRequested(),false);
});


test("committed owner parity matches current MCP and REST registration", async () => {
  await promisify(execFile)(process.execPath, ["--import","tsx","scripts/generate-hermes-owner-parity.ts","--check"]);
});
