import { serve } from "@hono/node-server";
import { createDashboardApi } from "../../src/dashboard-api/routes.js";
import { DelegateRegistry, engineOwnerActor } from "../../src/control/delegates.js";
import { tradeReview } from "../../src/decisions/paper-entry.js";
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
import { ReconCache } from "../support/recon-cache.js";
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

async function fixture(t:TestContext, target: Target, startDisabled = false, liveConfigured = target.chain === "solana") {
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
  async function worker(authority:{permits:OwnerGrant["permits"]}=grant) {
    const journal = await readJournal(paths.auditPath);
    const sessionId = randomUUID();
    const positions = new Positions();
    const settings = await initialSettings({});
    if (liveConfigured) {
      const limits = settings.chain.memecoinFilters.base!;
      settings.chain = { ...settings.chain, enabledChains:[target.chain],perChainCapitalPct:{[target.chain]:1},
        assetClasses:{[target.chain]:["memecoin"]},memecoinFilters:{[target.chain]:limits} };
    }
    const registry = new Registry();
    await registry.reload();
    const plane = new ControlPlane(settings,registry,new Budget(join(dir,"budget.jsonl")),audit,Date.now,undefined,grant=>authority.permits(grant));
    const controls = new WorkerControls(new Inbox(paths.inboxPath),paths.riskPath,cache,audit,liveConfigured,plane,undefined,sessionId,authority);
    for (const event of journal) { plane.replay(event); controls.replay(event); }
    await audit({stage:"worker_session_started",status:"ok",detail:{session_id:sessionId},gaps:[]});
    const readRisk = () => riskSnapshot(paths.riskPath,false,60_000);
    const pipeline: Pipeline = {audit,positions,equity:new Equity(100_000),call:localAgent,mode:new ModeRuntime(plane,localAgent),
      maxOpenPositions:5,maxPositionBps:100,exitMode:"profit_only",executionMode:liveConfigured ? "live" : "paper",
      entriesBlocked:() => controls.paused,riskSnapshot:readRisk,riskConfig:async () => (await readRisk()).config};
    const runOwner = ownerWorker({pipeline,cache,feed:{candidate:async identity=>cache.read(identity)},marks,controls,auditPath:paths.auditPath,signal:abort.signal});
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
      HERMES_OWNER_GRANT_FILE:f.grantPath,HERMES_OWNER_ENVIRONMENT:f.binding.environment,HERMES_EXECUTION_PROFILES_FILE:profile,AI_GATEWAY_API_KEY:"fixture-offline-jev-key",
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
    const jev = {executionMode:"live",responseModels:["fixture-jev"],approvalThreshold:.75,timeoutMs:100,
      dailyBudgetUsd:5,maxCostPerRequestUsd:.2};
    await f.call("configure_jev",{request_id:"jev-reload",config:jev});
    let applied:Record<string,unknown> = {};
    for(let attempts=0;attempts<100;attempts++) {
      applied = await f.call("get_execution_status",{request_id:"jev-reload"});
      if (applied.state==="applied" || applied.state==="rejected") break;
      await sleep(35);
    }
    assert.equal(applied.state,"applied",JSON.stringify(applied));
    const jevStatus = (await f.call("get_jev_status")).configuration as Record<string,unknown>;
    assert.deepEqual(jevStatus.trading,jev);
    assert.equal(jevStatus.active,true);
    assert.equal((await f.call("get_status")).live_execution_enabled,false);
    const journal = await readJournal(f.paths.auditPath,true);
    assert.equal(journal.filter(row=>row.stage==="wallet").length,0);
    assert.ok(journal.filter(row=>row.stage==="worker_profile_loaded").length >= 2);
  } finally {
    if (worker.exitCode === null) worker.kill("SIGTERM");
    await exited;
  }
});

test("paper worker reloads Jev paper review policy without credentials in control responses", async t=>{
  const f = await fixture(t,base);
  const offline = join(f.dir,"offline-paper.mjs");
  await writeFile(offline,'globalThis.fetch = async () => new Response("offline fixture",{status:503});');
  const worker = spawn(process.execPath,["--import","tsx","--import",offline,"src/index.ts"],{
    stdio:"ignore",env:{PATH:process.env.PATH,HOME:f.dir,EXECUTION_MODE:"paper",WATCHLIST:JSON.stringify([base]),LOOP_INTERVAL_MS:"25",
      AUDIT_PATH:f.paths.auditPath,RISK_CONFIG_PATH:f.paths.riskPath,CONTROL_INBOX_PATH:f.paths.inboxPath,
      HERMES_OWNER_GRANT_FILE:f.grantPath,HERMES_OWNER_ENVIRONMENT:f.binding.environment,AI_GATEWAY_API_KEY:"offline-paper-credential"},
  });
  const stopped = once(worker,"exit");
  try {
    const paperReview = {responseModels:["fixture-jev"],approvalThreshold:.75,timeoutMs:100,dailyBudgetUsd:4,maxCostPerRequestUsd:.2};
    await f.call("configure_jev",{request_id:"paper-review",config:{paperReview}});
    let outcome:Record<string,unknown> = {};
    for(let tries=0;tries<120;tries++) {
      outcome = await f.call("get_execution_status",{request_id:"paper-review"});
      if (["applied","rejected"].includes(String(outcome.state)) || worker.exitCode!==null) break;
      await sleep(35);
    }
    assert.equal(outcome.state,"applied",JSON.stringify(outcome));
    const status = (await f.call("get_jev_status")).configuration as Record<string,unknown>;
    assert.deepEqual(status.paper_review,paperReview);
    assert.equal(status.paper_review_active,true);
    assert.ok(!JSON.stringify(status).includes("offline-paper-credential"));
  } finally {
    if (worker.exitCode===null) worker.kill("SIGTERM");
    await stopped;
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

test("owner REST and independent MCP share worker effects, catalog and isolated delegates during a Jev outage", {timeout:60_000}, async t=>{
  const f = await fixture(t,solana);
  const delegates = new DelegateRegistry(join(f.dir,"delegates.json"),"fixture");
  const token = "direct-owner-fixture-012345678901234567890123";
  const legacy = "read-only-fixture-token";
  const access = {token,delegates};
  const control = createControl({...f.paths,ownerGrant:delegates});
  const app = createDashboardApi({...f.paths,initialCents:100_000,token:legacy,engineAccess:access,ownerGrant:delegates});
  const server = serve({fetch:app.fetch,port:0,hostname:"127.0.0.1"});
  t.after(()=>server.close());
  const hosts:string[] = [];
  const mcp = createMcpHttp(control,token,engineOwnerActor,hosts,false,true,undefined,access).listen(0,"127.0.0.1");
  t.after(()=>mcp.close());
  if (!mcp.listening) await once(mcp,"listening");
  if (!server.listening) await once(server,"listening");
  const mcpAddress = mcp.address();
  const http = server.address();
  assert.ok(mcpAddress && typeof mcpAddress==="object" && http && typeof http==="object");
  const mcpUrl = new URL("http://127.0.0.1:"+mcpAddress.port+"/mcp");
  const minimalApi = "http://127.0.0.1:"+http.port;
  hosts.push(mcpUrl.host);
  const client = new Client({name:"independent-owner",version:"1"});
  await client.connect(new StreamableHTTPClientTransport(mcpUrl,{requestInit:{headers:{Authorization:"Bearer "+token}}}));
  t.after(()=>client.close());
  const controlUrl = "/api/v1/control/operations";
  const auth = (value:string)=>({Authorization:"Bearer "+value,"content-type":"application/json"});
  async function rest(name:string,input:unknown={}) {
    const response = await app.request(controlUrl+"/"+name,{method:"POST",headers:auth(token),body:JSON.stringify(input)});
    const parsed = await response.json() as Record<string,unknown>;
    assert.ok(response.ok,JSON.stringify(parsed));
    return parsed;
  }
  async function tool(name:string,args:Record<string,unknown>={}) {
    const result = await client.callTool({name,arguments:args});
    assert.ok(!result.isError,JSON.stringify(result));
    return result.structuredContent as Record<string,unknown>;
  }
  const catalog = await (await app.request(controlUrl,{headers:auth(token)})).json() as {operations:{name:string}[]};
  assert.deepEqual(catalog.operations.map(row=>row.name).sort(),(await client.listTools()).tools.map(row=>row.name).sort());
  assert.equal((await app.request(controlUrl,{headers:auth(legacy)})).status,401);
  const one = {id:randomUUID(),name:"Hermes",token:"fixture-hermes-client-01234567890123456789"};
  const two = {id:randomUUID(),name:"Other client",token:"fixture-second-client-01234567890123456789"};
  for (const [index, item] of [one,two].entries()) {
    const send = index ? tool : rest;
    const created = await send("create_delegate",{id:item.id,name:item.name,token_sha256:createHash("sha256").update(item.token).digest("hex")});
    assert.deepEqual(created,{id:item.id,name:item.name,enabled:false});
    assert.equal((await app.request(controlUrl,{headers:auth(item.token)})).status,401);
    await send("set_delegate_access",{id:item.id,enabled:true});
    const publicList = await (await app.request(controlUrl,{headers:auth(item.token)})).json() as {operations:{name:string}[]};
    assert.ok(!publicList.operations.some(row=>row.name.includes("delegate")));
  }
  const delegateClient = new Client({name:"hermes-delegate",version:"1"});
  await delegateClient.connect(new StreamableHTTPClientTransport(mcpUrl,{requestInit:{headers:auth(one.token)}}));
  t.after(()=>delegateClient.close());
  assert.ok(!(await delegateClient.listTools()).tools.some(op=>op.name==="set_delegate_access"));
  await f.audit({stage:"execution_mode",status:"ok",detail:{mode:"live",chain:"solana"},gaps:[]});
  const w = await f.worker(delegateRegistryForWorker(delegates));
  let broadcasts = 0;
  let duringPrepare: (() => Promise<void>) | undefined;
  const wallet = {...caps,chain:"solana" as const,daily_limit_cents:2500};
  const adapter:ChainAdapter = {
    chain:"solana",address:async()=>address(5),
    quote:async request=>({...request,provider:"fixture",amount_out:"50",min_amount_out:"49",retrieved_at:Date.now()}),
    prepare:async intent=>{
      await duringPrepare?.();
      return {simulation:{ok:true,max_fee_native:"1"},sign:async()=>({id:intent.run_id,bytes:Buffer.from(intent.run_id)})};
    },
    broadcast:async bytes=>{ broadcasts++; return Buffer.from(bytes).toString(); },
    receipt:async(intent,{id})=>({chain:"solana",tx_hash:id,status:"confirmed",amount_in:intent.amount_in,
      amount_out:intent.reduce_only?"1000000":"50"}),
  };
  const signer = createSigner(adapter,wallet,f.audit,w.journal,noWait,intent=>intent.reduce_only
    ? w.controls.liveExitEnabled : w.controls.liveExecutionEnabled,()=>w.controls.signerState);
  w.pipeline.live = createLiveExecution({config:wallet,signer,audit:f.audit,journal:w.journal,positions:w.positions,equity:w.pipeline.equity,
    stable:address(4),stableDecimals:6,usdPerUnit:1,decimals:new Map([[solana.token,2]]),enabled:()=>w.controls.liveExecutionEnabled,
    exitAllowed:()=>w.controls.liveExitEnabled,ownerAllowed:request=>w.controls.ownerExitAllowed(request)});
  w.pipeline.jevBuy = tradeReview({id:"jev",evaluate:async()=>{throw new Error("fixture gateway unavailable");}},
    f.audit,{reserve:async()=>true,approvalThreshold:.7,timeoutMs:50},"buy");
  assert.equal(await w.pipeline.jevBuy({identity:{...solana,run_id:"outage"},deadline:Date.now()+1000,facts:{size_cents:100}}),undefined);
  assert.equal(((await rest("get_jev_status")).decisions as unknown[]).length,1);
  assert.equal(((await tool("get_jev_status")).decisions as unknown[]).length,1);
  const stopped = new AbortController();
  const watcher = watchPositions(w.positions,w.pipeline.equity,f.audit,stopped.signal,localAgent,10,
    w.controls.exits,w.pipeline.live,async()=>125,w.pipeline.mode,()=>false,()=>false,f.marks,undefined,undefined,
    w.controls.ownerExits,request=>w.controls.ownerExitAllowed(request),()=>w.controls.delegatedFlatten());
  try {
    for (const [idx, call] of [rest,tool].entries()) {
      const key = idx ? "mcp" : "rest";
      await call("update_risk",{request_id:key+"-risk",config});
      await call("set_live_execution",{request_id:key+"-arm",enabled:true});
      await w.drain();
      assert.equal((await call("get_receipts_request_id",{request_id:key+"-risk"})).state,"applied");
      await call("request_quote",{request_id:key+"-quote",side:"entry",target:solana,size_cents:100});
      await w.drain();
      assert.equal((await call("get_execution_status",{request_id:key+"-quote"})).state,"quoted");
      await call("submit_entry_swap",{request_id:key+"-buy",target:solana,size_cents:100});
      await w.drain();
      assert.equal((await call("get_execution_status",{request_id:key+"-buy"})).outcome,"settled");
      await call("close_position",{request_id:key+"-close",run_id:"owner-"+key+"-buy"});
      await w.drain();
      for(let attempt=0;w.positions.count && attempt<50;attempt++) await sleep(15);
      assert.equal((await call("get_execution_status",{request_id:key+"-close"})).state,"live_close");
    }
    async function delegateTool(name:string,arguments_:Record<string,unknown>) {
      const result = await delegateClient.callTool({name,arguments:arguments_});
      assert.ok(!result.isError,JSON.stringify(result));
    }
    await delegateTool("submit_entry_swap",{request_id:"delegate-filled",target:solana,size_cents:100});
    await w.drain();
    assert.equal((await tool("get_execution_status",{request_id:"delegate-filled"})).state,"live_fill");
    await delegateTool("close_position",{request_id:"delegate-close",run_id:"owner-delegate-filled"});
    await w.drain();
    for(let attempt=0;w.positions.count && attempt<50;attempt++) await sleep(15);
    assert.equal((await rest("get_execution_status",{request_id:"delegate-close"})).state,"live_close");
    await delegateTool("submit_entry_swap",{request_id:"delegate-revoked-during-prepare",target:solana,size_cents:100});
    duringPrepare = async()=>{await rest("set_delegate_access",{id:one.id,enabled:false});};
    await w.drain();
    duringPrepare = undefined;
    assert.equal(broadcasts,6);
    assert.equal((await tool("get_execution_status",{request_id:"delegate-revoked-during-prepare"})).outcome,"rejected");
    await rest("set_delegate_access",{id:one.id,enabled:true});
    const accepted = await delegateClient.callTool({name:"submit_entry_swap",arguments:{request_id:"delegate-old",target:solana,size_cents:100}});
    assert.ok(!accepted.isError);
    await rest("set_delegate_access",{id:one.id,enabled:false});
    assert.equal((await app.request(controlUrl,{headers:auth(two.token)})).status,200);
    await rest("set_delegate_access",{id:one.id,enabled:true});
    await w.drain();
    assert.deepEqual((await tool("get_execution_status",{request_id:"delegate-old"})).gaps,["owner_grant_inactive"]);
    assert.equal(broadcasts,6);
    if (process.env.OWNER_APP_CHECKOUT) await browserWalkthrough(f,w,minimalApi,token,legacy);
  } finally { stopped.abort(); await watcher; }
});

function delegateRegistryForWorker(registry:DelegateRegistry) {
  return {permits:registry.permits.bind(registry)};
}

async function browserWalkthrough(f:Awaited<ReturnType<typeof fixture>>,w:Awaited<ReturnType<Awaited<ReturnType<typeof fixture>>["worker"]>>,
  api:string,token:string,legacy:string,target:Target = solana) {
  const password = "fixture-operator-password";
  const filename = (name:string)=>join(f.dir,name);
  const browserFixture = filename("browser-fixture.json");
  await Promise.all([
    writeFile(filename("password"),password),writeFile(filename("session"),"fixture-session-signing-secret-0123456789"),
    writeFile(filename("owner"),token),writeFile(browserFixture,JSON.stringify({password,risk:config,target})),
  ]);
  const checkout = process.env.OWNER_APP_CHECKOUT!;
  const web = spawn("npm",["run","dev","--","--host","127.0.0.1"],{cwd:checkout,detached:true,stdio:"inherit",env:{...process.env,
    DEX_API_ORIGIN:api, DASHBOARD_API_TOKEN:legacy, DEX_ENGINE_OWNER_TOKEN_FILE:filename("owner"),
    OPERATOR_PASSWORD_FILE:filename("password"),OPERATOR_SESSION_SECRET_FILE:filename("session"),
  }});
  const exited = once(web,"exit");
  const signal = new AbortController();
  const draining = (async()=>{while (!signal.signal.aborted) { await w.drain(); await sleep(20); }})();
  const url = "http://127.0.0.1:8080";
  try {
    let ready = false;
    for (let i=0;i<100 && !ready;i++) {
      ready = await fetch(url,{signal:AbortSignal.timeout(500)}).then(r=>r.ok).catch(()=>false);
      if (!ready) await sleep(100);
    }
    assert.ok(ready,"Dashboard dev server not ready");
    const result = await promisify(execFile)(process.execPath,["scripts/owner-control-browser.mjs"],{cwd:checkout,timeout:35_000,
      env:{...process.env,CHROMIUM_EXECUTABLE:process.env.CHROMIUM_EXECUTABLE,OWNER_CONTROL_APP_ORIGIN:url,OWNER_CONTROL_FIXTURE_FILE:browserFixture}});
    console.log(result.stdout);
  } finally {
    signal.abort();
    if (web.exitCode===null && web.pid) process.kill(-web.pid,"SIGTERM");
    await Promise.all([draining,exited]);
  }
}

test("a configured EVM quote reaches the same durable receipt from owner REST and MCP",async t=>{
  const f = await fixture(t,base);
  const w = await f.worker();
  w.pipeline.executionMode = "live";
  const stable = "0x00000000000000000000000000000000000000ff";
  const signer = createSigner({
    chain:"base",address:async()=>stable,
    quote:async input=>({...input, provider:"fixture-evm",amount_out:"300",min_amount_out:"290",retrieved_at:Date.now()}),
    prepare:async()=>assert.fail("quote must not prepare a transaction"),
    broadcast:async()=>assert.fail("quote must not broadcast"),
    receipt:async()=>assert.fail("no transaction to reconcile"),
  },caps,f.audit,w.journal,noWait);
  w.pipeline.live = createLiveExecution({config:caps,signer,positions:w.positions,equity:w.pipeline.equity,
    enabled:()=>false,audit:f.audit,journal:w.journal,stable,stableDecimals:6,usdPerUnit:1,
    decimals:new Map([[base.token.toLowerCase(),6]])});
  const ownerToken = "evm-quote-owner-fixture-no-secrets-12345";
  const delegates = new DelegateRegistry(join(f.dir,"evm-delegates.json"),"fixture");
  const rest = createDashboardApi({...f.paths,initialCents:100_000,token:"fixture-read",engineAccess:{token:ownerToken,delegates}});
  const input = {side:"entry",target:base,size_cents:100};
  const path = "/api/v1/control/operations/";
  const send = async (operation:string, data:Record<string,unknown>)=>{
    const result = await rest.request(path+operation,{method:"POST",headers:{
      authorization:"Bearer "+ownerToken,"content-type":"application/json",
    },body:JSON.stringify(data)});
    assert.ok(result.ok,await result.clone().text());
    return await result.json();
  };
  await f.call("request_quote",{...input,request_id:"mcp-evm"});
  await send("request_quote",{...input,request_id:"rest-evm"});
  await w.drain();
  const a = await f.call("get_execution_status",{request_id:"mcp-evm"});
  const b = await send("get_execution_status",{request_id:"rest-evm"});
  assert.equal(a.state,"quoted");
  assert.equal(b.state,"quoted");
  const rows = (await readJournal(f.paths.auditPath)).filter(row=>row.stage==="owner_quote");
  assert.equal(rows.length,2);
  assert.ok(rows.every(row=>JSON.stringify(row.detail).includes("fixture-evm")));
});

for (const chain of ["ethereum","polygon"] as const) {
  test(chain + " owner REST and delegated MCP share live entry, partial exit, and close with a mock signer", {timeout:60_000}, async t=>{
    const target = {...base,chain};
    const f = await fixture(t,target,false,true);
    await f.audit({stage:"execution_mode",status:"ok",detail:{mode:"live",chain},gaps:[]});
    const w = await f.worker();
    const {controls,pipeline,positions,journal} = w;
    const stable = "0x00000000000000000000000000000000000000ff";
    const wallet = {...caps,chain,per_trade_limit_cents:200,daily_limit_cents:1_000};
    let sends = 0;
    const signer = createSigner({
      chain,address:async()=>stable,
      quote:async request=>({...request,provider:"fixture",amount_out:"50",min_amount_out:"49",retrieved_at:Date.now()}),
      prepare:async intent=>({simulation:{ok:true,max_fee_native:"1"},
        sign:async()=>({id:intent.run_id,bytes:Buffer.from(intent.run_id)})}),
      broadcast:async bytes=>{sends++;return Buffer.from(bytes).toString();},
      receipt:async(intent,{id})=>({chain,status:"confirmed",tx_hash:id,amount_in:intent.amount_in,
        amount_out:intent.reduce_only ? String(BigInt(intent.amount_in)*20_000n) : "50"}),
    },wallet,f.audit,journal,noWait,intent=>
      intent.reduce_only ? controls.liveExitEnabled : controls.liveExecutionEnabled,()=>controls.safety.state());
    pipeline.live = createLiveExecution({config:wallet,signer,positions,equity:pipeline.equity,
      enabled:()=>controls.liveExecutionEnabled,exitAllowed:()=>controls.liveExitEnabled,
      ownerAllowed:request=>controls.ownerExitAllowed(request),audit:f.audit,journal,
      stable,stableDecimals:6,usdPerUnit:1,decimals:new Map([[target.token.toLowerCase(),2]])});
    const ownerToken = "evm-live-owner-fixture-no-secrets-12345";
    const delegates = new DelegateRegistry(join(f.dir,"evm-execution-delegates.json"),"fixture");
    const rest = createDashboardApi({...f.paths,initialCents:100_000,token:"fixture-read",engineAccess:{token:ownerToken,delegates}});
    async function restCommand(operation:string,input:Record<string,unknown>) {
      const result = await rest.request("/api/v1/control/operations/"+operation,{method:"POST",headers:{
        authorization:"Bearer "+ownerToken,"content-type":"application/json",
      },body:JSON.stringify(input)});
      assert.ok(result.ok,await result.clone().text());
      return result.json();
    }
    const stopped = new AbortController();
    const watcher = watchPositions(positions,pipeline.equity,f.audit,stopped.signal,localAgent,10,controls.exits,
      pipeline.live,async()=>100,pipeline.mode,()=>false,()=>false,f.marks,undefined,undefined,
      controls.ownerExits,request=>controls.ownerExitAllowed(request));
    try {
      for (const [surface, call] of [["rest",restCommand],["mcp",f.call]] as const) {
        await call("update_risk",{request_id:surface+"-risk",config});
        await call("set_live_execution",{request_id:surface+"-arm",enabled:true});
        await w.drain();
        assert.equal(controls.liveExecutionEnabled,true);
        await call("submit_entry_swap",{request_id:surface+"-entry",target,size_cents:100});
        await w.drain();
        const opened = await call("get_execution_status",{request_id:surface+"-entry"});
        assert.equal(opened.state,"live_fill",JSON.stringify(opened));
        const run_id = opened.position_run_id;
        await call("partial_exit",{request_id:surface+"-partial",run_id,amount_bps:4000});
        await w.drain();
        assert.equal(positions.list()[0]?.live_amount,"30");
        await call("close_position",{request_id:surface+"-close",run_id});
        await w.drain();
        for (let attempt=0;positions.count && attempt<100;attempt++) await sleep(15);
        assert.equal((await call("get_execution_status",{request_id:surface+"-close"})).state,"live_close");
      }
      assert.equal(sends,6);
      const events = (await readJournal(f.paths.auditPath)).filter(row=>row.stage==="live_settled");
      assert.deepEqual(events.map(row=>row.status),["live_fill","live_close","live_close","live_fill","live_close","live_close"]);
      if (process.env.OWNER_APP_CHECKOUT && process.env.OWNER_APP_EVM_BROWSER_CHAIN === chain) {
        const server = serve({fetch:rest.fetch,port:0,hostname:"127.0.0.1"});
        t.after(()=>server.close());
        if (!server.listening) await once(server,"listening");
        const address = server.address();
        assert.ok(address && typeof address === "object");
        await browserWalkthrough(f,w,"http://127.0.0.1:"+address.port,ownerToken,"fixture-read",target);
      }
    } finally {
      stopped.abort();
      await watcher;
    }
  });
}
