import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { createHash, randomUUID } from "node:crypto";
import { test, type TestContext } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Keypair } from "@solana/web3.js";
import { tradeKey, type Target } from "../../schemas/common.js";
import { ReconCache } from "../../src/cache/recon-cache.js";
import { commandSchema, Inbox } from "../../src/control/commands.js";
import { OwnerGrant } from "../../src/control/owner-grant.js";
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

async function fixture(t:TestContext, target: Target, startDisabled = false) {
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
  const grantPath = join(dir,"grant.json");
  const binding = {id:randomUUID(),environment:"isolated-test"};
  if (!startDisabled) await writeFile(grantPath,JSON.stringify({
    ...binding,enabled:true,token_sha256:createHash("sha256").update(token).digest("hex"),
  }));
  const switchAccess = (action:string) => promisify(execFile)(process.execPath, ["--import","tsx","scripts/hermes-access.ts",action],{
    env:{HERMES_OWNER_GRANT_FILE:grantPath,HERMES_OWNER_ENVIRONMENT:binding.environment,HERMES_OWNER_MCP_TOKEN:token},
  });
  const grant = new OwnerGrant(grantPath,binding.environment);
  const control = createControl({...paths,ownerGrant:grant});
  const hosts: string[] = [];
  const server = createMcpHttp(control, token, "hermes-owner", hosts, false, true,grant).listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const bound = server.address();
  assert.ok(bound && typeof bound === "object");
  const url = new URL("http://127.0.0.1:" + bound.port + "/mcp");
  hosts.push(url.host);
  const client = new Client({name:"hermes-compatible-test",version:"1.0.0"});
  if (startDisabled) {
    assert.equal((await fetch(url,{method:"POST",headers:{Authorization:"Bearer "+token}})).status,403);
    assert.match((await switchAccess("status")).stdout,/OFF/);
    await switchAccess("on");
  }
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
    const controls = new WorkerControls(new Inbox(paths.inboxPath),paths.riskPath,cache,audit,liveConfigured,plane,undefined,sessionId,grant);
    for (const event of journal) { plane.replay(event); controls.replay(event); }
    await audit({stage:"worker_session_started",status:"ok",detail:{session_id:sessionId},gaps:[]});
    const readRisk = () => riskSnapshot(paths.riskPath,false,60_000);
    const pipeline: Pipeline = {audit,positions,equity:new Equity(100_000),call:localAgent,mode:new ModeRuntime(plane,localAgent),
      maxOpenPositions:5,maxPositionBps:100,exitMode:"profit_only",executionMode:liveConfigured ? "live" : "paper",
      entriesBlocked:() => controls.paused,riskSnapshot:readRisk,riskConfig:async () => (await readRisk()).config};
    const runOwner = ownerWorker({pipeline,cache,marks,controls,auditPath:paths.auditPath,signal:abort.signal});
    return {pipeline,controls,journal,positions,drain:() => controls.drain(positions,runOwner)};
  }
  return {paths,control,worker,audit,abort,marks,call,client,url,dir,grantPath,binding,grant,switchAccess};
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
    assert.ok(items.some(row => row.path.split(", ").includes("/api/v1/controls/" + path)), path);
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
  assert.equal((await f.call("get_equity_summary")).committed_cents,100);
  const matchingView = await f.call("get_live_view",{token:base.token});
  assert.equal((matchingView.items as object[]).length,1);
  assert.deepEqual((await f.call("get_live_view",{token:"unknown"})).items,[]);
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
  assert.equal((await f.call("get_equity_summary")).committed_cents,0);
  const reads = await f.call("get_journal",{run_id:"owner-paper-buy"});
  for (const status of ["paper_fill","paper_close"]) {
    assert.ok((reads.items as {status:string}[]).some(row=>row.status===status));
  }
  const tradeProjection = await f.call("list_legacy_trades",{token:base.token});
  assert.deepEqual((tradeProjection.items as {run_id:string}[]).map(row=>row.run_id),["owner-paper-buy"]);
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
      stable:address(4),stableDecimals:6,usdPerUnit:1,decimals:new Map([[solana.token,2]]),enabled,exitAllowed:() => controls.liveExitEnabled,ownerAllowed:request=>controls.ownerExitAllowed(request)});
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
        "get_execution_status", "get_owner_parity", "get_journal", "get_equity_summary", "list_legacy_trades"]) {
        assert.ok(!tools.some(tool=>tool.name === name));
        assert.ok((await client.callTool({name})).isError);
      }
    } finally { await client.close(); await server.close(); }
  }
});

test("delegated lifecycle transitions preserve independent owner locks and survive replay", async t => {
  const f = await fixture(t,base);
  let worker = await f.worker();
  const apply = async (action:string) => {
    await f.call("manage_lifecycle",{request_id:action,action});
    await worker.drain();
    return f.call("get_execution_status",{request_id:action});
  };
  await f.call("pause_entries",{request_id:"pause"});
  await worker.drain();
  assert.equal(worker.controls.paused,true);
  assert.equal((await apply("reconcile_resume")).state,"applied");
  assert.equal(worker.controls.paused,false);
  assert.equal((await apply("emergency_stop")).state,"applied");
  assert.equal(worker.controls.signerState,"reduce_only");
  worker = await f.worker();
  assert.equal(worker.controls.signerState,"reduce_only");
  assert.equal((await apply("recover_emergency")).state,"applied");
  assert.equal(worker.controls.signerState,"normal");
  await apply("trip_breaker");
  assert.equal(worker.controls.paused,true);
  await apply("reset_breaker");
  assert.equal(worker.controls.paused,false);
  await apply("disarm_signer");
  assert.equal(worker.controls.signerState,"disarmed");
  await apply("rearm_signer");
  assert.equal(worker.controls.signerState,"normal");
  await apply("flatten");
  assert.ok(worker.controls.delegatedFlatten());
  await f.control.safety.activate("flatten","independent-owner","host-flatten");
  assert.equal((await apply("recover_flatten")).state,"rejected");
  assert.equal(worker.controls.signerState,"reduce_only");
});

test("committed owner parity matches current MCP and REST registration", async () => {
  await promisify(execFile)(process.execPath, ["--import","tsx","scripts/generate-hermes-owner-parity.ts","--check"]);
});

test("one MCP grant configures, arms, enters, partially exits, flattens, recovers, trades and revokes across restart", async t => {
  const f = await fixture(t,solana);
  await f.audit({stage:"execution_mode",status:"ok",detail:{mode:"live",chain:"solana"},gaps:[]});
  let broadcasts = 0;
  const adapter: ChainAdapter = {
    chain:"solana",address:async()=>address(8),
    prepare:async intent=>({
      simulation:{ok:true,max_fee_native:"1"},
      sign:async()=>({id:intent.run_id,bytes:Buffer.from(intent.run_id)}),
    }),
    broadcast:async bytes=>{broadcasts++;return Buffer.from(bytes).toString();},
    receipt:async (intent,{id})=>({chain:"solana",status:"confirmed",tx_hash:id,amount_in:intent.amount_in,
      amount_out:intent.reduce_only ? String(BigInt(intent.amount_in)*20000n) : "50"}),
  };
  async function runtime() {
    const worker = await f.worker();
    const wallet = {...caps,chain:"solana" as const,daily_limit_cents:1000};
    const {controls,pipeline,positions,journal} = worker;
    const enabled = () => controls.liveExecutionEnabled;
    const signer = createSigner(adapter,wallet,f.audit,journal,noWait,intent=>
      intent.reduce_only ? controls.liveExitEnabled : enabled(),()=>controls.signerState);
    pipeline.live = createLiveExecution({config:wallet,signer,audit:f.audit,journal,positions,equity:pipeline.equity,
      stable:address(4),stableDecimals:6,usdPerUnit:1,decimals:new Map([[solana.token,2]]),enabled,
      exitAllowed:()=>controls.liveExitEnabled,ownerAllowed:request=>controls.ownerExitAllowed(request)});
    return worker;
  }
  const w = await runtime();
  await f.call("update_risk",{request_id:"configure",config});
  await w.drain();
  assert.deepEqual((await f.call("get_risk")).config,config);
  await f.call("set_live_execution",{request_id:"arm-lifecycle",enabled:true});
  await w.drain();
  assert.equal(w.controls.liveExecutionEnabled,true);
  const buy = (request_id:string) => f.call("submit_entry_swap",{request_id,target:solana,size_cents:100});
  const lifecycle = async (request_id:string,action:string) => {
    await f.call("manage_lifecycle",{request_id,action});
    await w.drain();
    return f.call("get_execution_status",{request_id});
  };
  await buy("first");
  await w.drain();
  assert.equal((await f.call("get_execution_status",{request_id:"first"})).state,"live_fill");
  await f.call("partial_exit",{request_id:"partial",run_id:"owner-first",amount_bps:5000});
  await w.drain();
  assert.equal((await f.call("get_execution_status",{request_id:"partial"})).state,"partial_close");
  assert.equal(w.positions.list()[0]!.live_amount,"25");
  assert.equal(w.positions.list()[0]!.cost_cents,50);
  assert.equal((await f.call("list_positions")).items instanceof Array,true);
  assert.equal((await lifecycle("flatten-order","flatten")).state,"applied");
  const stopWatch = new AbortController();
  const watcher = watchPositions(w.positions,w.pipeline.equity,f.audit,stopWatch.signal,localAgent,15,
    w.controls.exits,w.pipeline.live,async()=>125,w.pipeline.mode,()=>false,()=>false,f.marks,undefined,undefined,
    w.controls.ownerExits,request=>w.controls.ownerExitAllowed(request),()=>w.controls.delegatedFlatten());
  try {
    for (let tries=0; w.positions.count && tries<50; tries++) await sleep(20);
    assert.equal(w.positions.count,0);
  } finally { stopWatch.abort(); await watcher; }
  const flattened = await f.call("get_execution_status",{request_id:"flatten-order"});
  assert.equal((flattened.children as {state:string}[])[0]?.state,"live_close");
  assert.equal((await lifecycle("recover-order","recover_flatten")).state,"applied");
  assert.equal(w.controls.signerState,"normal");
  await buy("second");
  await w.drain();
  assert.equal((await f.call("get_execution_status",{request_id:"second"})).state,"live_fill");
  assert.equal(broadcasts,4);
  await buy("cancelled-buy");
  await f.call("cancel_intent",{request_id:"cancel",intent_request_id:"cancelled-buy"});
  await w.drain();
  assert.deepEqual((await f.call("get_execution_status",{request_id:"cancelled-buy"})).gaps,["intent_cancelled"]);
  await buy("revoked-buy");
  await rm(f.grantPath);
  const restarted = await runtime();
  await restarted.drain();
  assert.equal(broadcasts,4);
  assert.deepEqual((await f.control.receipt({request_id:"revoked-buy"},"hermes-owner"))?.gaps,["owner_grant_inactive"]);
  assert.equal((await fetch(f.url,{method:"POST",headers:{Authorization:"Bearer "+token}})).status,403);
});

test("MCP profile revision reloads the live worker in place with bounded limits and no network traffic", async t => {
  const f = await fixture(t,solana);
  const key = join(f.dir,"fixture-key.json");
  const rpc = join(f.dir,"rpc-url");
  const jupiter = join(f.dir,"quote-key");
  const profile = join(f.dir,"profiles.json");
  const offline = join(f.dir,"offline.mjs");
  await Promise.all([
    writeFile(key,JSON.stringify([...Keypair.fromSeed(new Uint8Array(32).fill(7)).secretKey]),{mode:0o600}),
    writeFile(rpc,"http://127.0.0.1:1"),
    writeFile(jupiter,"fixture-quote-key"),
    writeFile(offline,'globalThis.fetch = async () => new Response("offline fixture",{status:503});'),
  ]);
  const decimals = JSON.stringify({[solana.token]:2});
  await writeFile(profile,JSON.stringify({backup:{
    signer_profile:"same-wallet",rpc_provider:"fixture-backup",quote_provider:"jupiter",
    limits:{daily_limit_cents:500,per_trade_limit_cents:90,max_fee_native:"2000"},
    env:{LIVE_RPC_URL_FILE:rpc,SOLANA_KEY_FILE:key,JUPITER_API_KEY_FILE:jupiter,LIVE_SETTLEMENT_TOKEN:address(4),LIVE_TOKEN_DECIMALS:decimals},
  }}));
  let diagnostics = "";
  const worker = spawn(process.execPath,["--import","tsx","--import",offline,"src/index.ts"],{
    stdio:["ignore","ignore","pipe"],env:{
      PATH:process.env.PATH, HOME:f.dir, EXECUTION_MODE:"live",LIVE_CHAIN:"solana",SOLANA_KEY_FILE:key,JUPITER_API_KEY_FILE:jupiter,
      LIVE_RPC_URL_FILE:rpc,DAILY_LIMIT_USD:"5",PER_TRADE_LIMIT_USD:"1",LIVE_MAX_FEE_NATIVE:"2000",
      LIVE_SETTLEMENT_TOKEN:address(4),LIVE_TOKEN_DECIMALS:decimals,WATCHLIST:JSON.stringify([solana]),LOOP_INTERVAL_MS:"25",
      HERMES_OWNER_GRANT_FILE:f.grantPath,HERMES_OWNER_ENVIRONMENT:f.binding.environment,HERMES_EXECUTION_PROFILES_FILE:profile,
      AUDIT_PATH:f.paths.auditPath,RISK_CONFIG_PATH:f.paths.riskPath,CONTROL_INBOX_PATH:f.paths.inboxPath,
    },
  });
  worker.stderr.on("data", chunk=>{ diagnostics += chunk.toString(); });
  const exited = once(worker,"exit");
  try {
    await f.call("apply_execution_profile",{request_id:"switch-profile",config:{
      profile_id:"backup",limits:{daily_limit_cents:400,per_trade_limit_cents:100,max_fee_native:"1000"},
    }});
    let state:Record<string,unknown> = {};
    for (let tries=0; tries<120; tries++) {
      state = await f.call("get_execution_status",{request_id:"switch-profile"});
      if (state.state === "profile_loaded" || state.state === "rejected" || worker.exitCode !== null) break;
      await sleep(35);
    }
    assert.equal(state.state,"profile_loaded",JSON.stringify({state,diagnostics}));
    const runtime = (await f.call("get_owner_runtime")).profile as Record<string,unknown>;
    assert.equal(runtime.rpc_provider,"fixture-backup");
    assert.equal(runtime.settlement_mint,address(4));
    assert.deepEqual(runtime.effective_limits,{daily_limit_cents:400,per_trade_limit_cents:90,max_fee_native:"1000"});
    assert.equal((await f.call("get_status")).live_execution_enabled,false);
    const journal = await readJournal(f.paths.auditPath,true);
    assert.equal(journal.filter(row=>row.stage==="wallet").length,0);
    assert.ok(journal.filter(row=>row.stage==="worker_profile_loaded").length >= 2);
  } finally {
    if (worker.exitCode === null) worker.kill("SIGTERM");
    await exited;
  }
});

test("revocation while the signer prepares or signs an MCP intent prevents broadcast", async t => {
  for (const phase of ["prepare","sign"]) await t.test(phase, async t => {
    const f = await fixture(t,solana);
    const w = await f.worker();
    let signatures = 0;
    let broadcasts = 0;
    const adapter: ChainAdapter = {
      chain:"solana",address:async()=>address(8),
      prepare:async () => {
        if (phase==="prepare") await f.switchAccess("off");
        return {simulation:{ok:true,max_fee_native:"1"},sign:async()=>{
          signatures++;
          if (phase==="sign") await f.switchAccess("off");
          return {id:"fixture-id",bytes:Uint8Array.of(1)};
        }};
      },
      broadcast:async()=>{ broadcasts++; return "fixture-id"; },
      receipt:async()=>{ throw new Error("No broadcast should need reconciliation"); },
    };
    const capsForTest = {...caps,chain:"solana" as const,daily_limit_cents:1000};
    const signer = createSigner(adapter,capsForTest,f.audit,w.journal,noWait,intent=>
      intent.reduce_only ? w.controls.liveExitEnabled : w.controls.liveExecutionEnabled,()=>w.controls.signerState);
    w.pipeline.live = createLiveExecution({config:capsForTest,signer,audit:f.audit,journal:w.journal,
      positions:w.positions,equity:w.pipeline.equity,stable:address(4),stableDecimals:6,usdPerUnit:1,
      decimals:new Map([[solana.token,2]]),enabled:()=>w.controls.liveExecutionEnabled,
      ownerAllowed:request=>w.controls.ownerExitAllowed(request)});
    await f.call("set_live_execution",{request_id:"arm-revoke",enabled:true});
    await w.drain();
    await f.call("submit_entry_swap",{request_id:"inflight",target:solana,size_cents:100});
    await w.drain();
    assert.equal(signatures,phase==="sign" ? 1 : 0);
    assert.equal(broadcasts,0);
    assert.equal(w.positions.count,0);
    assert.equal((await readJournal(f.paths.auditPath)).filter(row=>row.status==="live_fill").length,0);
  });
});

test("the restarted worker reconciles an already-broadcast swap under a revoked MCP grant", async t => {
  const f = await fixture(t,solana);
  let confirmed = false;
  let broadcasts = 0;
  const adapter: ChainAdapter = {
    chain:"solana",address:async()=>address(9),
    prepare:async()=>({simulation:{ok:true,max_fee_native:"1"},
      sign:async()=>({id:"broadcast-before-revocation",bytes:Uint8Array.of(1)})}),
    broadcast:async()=>{ broadcasts++; return "broadcast-before-revocation"; },
    receipt:async(intent,{id})=>confirmed ?
      {chain:"solana",status:"confirmed",tx_hash:id,amount_in:intent.amount_in,amount_out:"50"} :
      {chain:"solana",status:"pending",tx_hash:id},
  };
  async function runtime() {
    const w = await f.worker();
    const capsForTest = {...caps,chain:"solana" as const};
    const signer = createSigner(adapter,capsForTest,f.audit,w.journal,noWait,()=>w.controls.liveExecutionEnabled);
    w.pipeline.live = createLiveExecution({config:capsForTest,signer,audit:f.audit,journal:w.journal,
      positions:w.positions,equity:w.pipeline.equity,stable:address(4),stableDecimals:6,usdPerUnit:1,
      decimals:new Map([[solana.token,2]]),enabled:()=>w.controls.liveExecutionEnabled,
      ownerAllowed:request=>w.controls.ownerExitAllowed(request)});
    return w;
  }
  const w = await runtime();
  await f.call("set_live_execution",{request_id:"arm-then-revoke",enabled:true});
  await w.drain();
  await f.call("submit_entry_swap",{request_id:"broadcast-first",target:solana,size_cents:100});
  await w.drain();
  assert.equal((await f.call("get_execution_status",{request_id:"broadcast-first"})).state,"pending_reconciliation");
  await rm(f.grantPath);
  assert.equal(w.controls.liveExecutionEnabled,false);
  const restarted = await runtime();
  confirmed = true;
  await restarted.pipeline.live!.reconcile();
  assert.equal(restarted.positions.count,1);
  assert.equal(broadcasts,1);
  assert.equal((await readJournal(f.paths.auditPath)).filter(row=>row.status==="live_fill").length,1);
});

test("isolated staging uses one runtime switch for MCP access, drops old work and reconciles sent swaps", async t => {
  const f = await fixture(t,solana,true);
  await f.audit({stage:"execution_mode",status:"ok",detail:{mode:"live",chain:"solana"},gaps:[]});
  const firstGrant = f.grant.bind(token);
  assert.ok(firstGrant);
  await f.switchAccess("on");
  assert.deepEqual(f.grant.bind(token),firstGrant);
  let confirmed = false;
  let broadcasts = 0;
  let signatures = 0;
  const adapter: ChainAdapter = {
    chain:"solana",address:async()=>address(9),
    prepare:async intent=>({simulation:{ok:true,max_fee_native:"1"},
      sign:async()=>{signatures++;return {id:intent.run_id,bytes:Buffer.from(intent.run_id)};}}),
    broadcast:async bytes=>{broadcasts++;return Buffer.from(bytes).toString();},
    receipt:async(intent,{id})=>confirmed
      ? {chain:"solana",status:"confirmed",tx_hash:id,amount_in:intent.amount_in,
        amount_out:intent.reduce_only ? String(BigInt(intent.amount_in)*20000n) : "50"}
      : {chain:"solana",status:"pending",tx_hash:id},
  };
  async function runtime() {
    const w = await f.worker();
    const policy = {...caps,chain:"solana" as const,daily_limit_cents:1000};
    const signer = createSigner(adapter,policy,f.audit,w.journal,noWait,
      intent=>intent.reduce_only ? w.controls.liveExitEnabled : w.controls.liveExecutionEnabled,()=>w.controls.signerState);
    w.pipeline.live = createLiveExecution({config:policy,signer,audit:f.audit,journal:w.journal,positions:w.positions,
      equity:w.pipeline.equity,stable:address(4),stableDecimals:6,usdPerUnit:1,
      decimals:new Map([[solana.token,2]]),enabled:()=>w.controls.liveExecutionEnabled,
      exitAllowed:()=>w.controls.liveExitEnabled,ownerAllowed:r=>w.controls.ownerExitAllowed(r)});
    return w;
  }
  const live = await runtime();
  assert.equal((await f.call("get_status")).live_execution_enabled,false);
  assert.equal(broadcasts,0);
  await f.call("update_risk",{request_id:"switch-risk",config});
  await f.call("set_live_execution",{request_id:"switch-arm",enabled:true});
  await live.drain();
  assert.equal(live.controls.liveExecutionEnabled,true);
  assert.deepEqual((await f.call("get_risk")).config,config);
  const entry = (request_id:string) => ({request_id,target:solana,size_cents:100});
  await f.call("submit_entry_swap",entry("already-sent"));
  await live.drain();
  assert.equal((await f.call("get_execution_status",{request_id:"already-sent"})).state,"pending_reconciliation");
  assert.equal(broadcasts,1);
  await f.call("submit_entry_swap",entry("queued-before-off"));
  await f.switchAccess("off");
  assert.equal(live.controls.liveExecutionEnabled,false);
  assert.equal(f.grant.bind(token),undefined);
  const rpc = async (method:string, params?:object) => fetch(f.url,{
    method:"POST",headers:{Authorization:"Bearer "+token,Accept:"application/json, text/event-stream",
      "Content-Type":"application/json"},body:JSON.stringify({jsonrpc:"2.0",id:1,method,params}),
  });
  for (const [method,params] of [
    ["tools/list",{}],["resources/read",{uri:"audit://journal"}],
    ["tools/call",{name:"get_status",arguments:{}}],
    ["tools/call",{name:"submit_entry_swap",arguments:entry("submitted-off")}],
  ] as const) assert.equal((await rpc(method,params)).status,403,method);

  // Leave the old command in the inbox until after ON, so it cannot pass merely
  // because a worker happened to drain while access was OFF.
  const restarted = await runtime();
  confirmed = true;
  await restarted.pipeline.live!.reconcile();
  assert.equal(restarted.positions.count,1);
  assert.equal(signatures,1);
  assert.equal(broadcasts,1);
  await f.switchAccess("on");
  assert.notEqual(f.grant.bind(token)?.id,firstGrant.id);
  assert.equal((await f.call("get_status")).live_execution_enabled,false);
  await live.drain();
  assert.equal(live.controls.liveExecutionEnabled,false,"ON must not revive the old worker's arm");
  assert.deepEqual((await f.call("get_execution_status",{request_id:"queued-before-off"})).gaps,["owner_grant_inactive"]);
  assert.ok((await f.client.callTool({name:"submit_entry_swap",arguments:entry("queued-before-off")})).isError);
  assert.equal(signatures,1);
  assert.equal(broadcasts,1);
  assert.equal((await f.call("get_execution_status",{request_id:"already-sent"})).state,"live_fill");
  await f.call("set_live_execution",{request_id:"new-arm",enabled:true});
  await f.call("partial_exit",{request_id:"new-exit",run_id:"owner-already-sent",amount_bps:5000});
  await restarted.drain();
  assert.equal(restarted.controls.liveExecutionEnabled,true);
  assert.equal((await f.call("get_execution_status",{request_id:"new-exit"})).state,"partial_close");
  assert.equal(broadcasts,2);
});

test("an MCP read in progress cannot return data after OFF then ON", async t => {
  const f = await fixture(t,base);
  let markStarted!: () => void;
  let finishRead!: () => void;
  const started = new Promise<void>(resolve=>{markStarted=resolve;});
  const done = new Promise<void>(resolve=>{finishRead=resolve;});
  const control = createControl({...f.paths,ownerGrant:f.grant,events:async()=>{
    markStarted();
    await done;
    return [];
  }});
  const hosts:string[] = [];
  const server = createMcpHttp(control,token,"hermes-owner",hosts,false,true,f.grant).listen(0,"127.0.0.1");
  t.after(()=>server.close());
  await once(server,"listening");
  const bound = server.address();
  assert.ok(bound && typeof bound === "object");
  const url = new URL("http://127.0.0.1:"+bound.port+"/mcp");
  hosts.push(url.host);
  const client = new Client({name:"switch-read-fixture",version:"1.0.0"});
  await client.connect(new StreamableHTTPClientTransport(url,{requestInit:{headers:{Authorization:"Bearer "+token}}}));
  t.after(()=>client.close());
  const response = client.callTool({name:"get_status",arguments:{}}).then(
    result=>({result}), error=>({error}),
  );
  try {
    await started;
    await f.switchAccess("off");
    await f.switchAccess("on");
  } finally { finishRead(); }
  const outcome = await response;
  assert.ok("result" in outcome ? outcome.result.isError : /Hermes access is disabled/.test(String(outcome.error)));
  assert.equal((await client.callTool({name:"get_status",arguments:{}})).isError,undefined);
});
