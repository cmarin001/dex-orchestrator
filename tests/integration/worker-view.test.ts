import assert from "node:assert/strict";
import { mkdtemp, open, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createDashboardApi } from "../../src/dashboard-api/routes.js";
import { createControl } from "../../src/control/service.js";
import { createMcp } from "../../src/mcp/tools.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { publishWorkerView, readWorkerView, type WorkerView } from "../../src/state/worker-view.js";

test("overview and REST/MCP health never read journal bytes at 142 and 426 MB", async t => {
  const directory = await mkdtemp(join(tmpdir(), "dex-worker-view-"));
  t.after(() => rm(directory, {recursive:true,force:true}));
  const auditPath = join(directory, "audit.jsonl");
  const file = await open(auditPath, "w");
  t.after(() => file.close());
  const at = new Date().toISOString();
  const view: WorkerView = {
    version:1, revision:"fixture", session:"7ba7b5ec-e431-449b-bf1e-fb15590900ff", state:"running", mode:"paper",
    replayReady:true,journalOffset:100,generatedAt:at,lastCycleAt:at,intervalMs:90_000,heartbeatTimeoutMs:180_000,
    overview:{operatingMode:"strategies",chains:["base"],entriesPaused:true,liveArmed:false,signerState:"normal",
      openPositions:0,equityCents:100_000,committedCents:0,realizedCents:0,pendingReconciliation:0,
      maxRiskPct:0.02,slippageBps:150,haltDrawdown:0.15,strategies:[],providersEnabled:0},
    audit:[{at,stage:"worker_cycle",status:"ok"}],
  };
  await publishWorkerView(auditPath, view);
  const events = async () => { throw new Error("journal touched"); };
  const opts = {auditPath,riskPath:join(directory,"risk"),workerView:true,events};
  const rest = createDashboardApi({...opts,initialCents:100_000,token:"fixture"});
  const mcp = createMcp(createControl(opts),"fixture",false,undefined,true);
  const client = new Client({name:"view-test", version:"1"});
  const [transport, server] = InMemoryTransport.createLinkedPair();
  await mcp.connect(server);
  await client.connect(transport);
  t.after(async()=>{await client.close();await mcp.close();});
  const headers = {Authorization:"Bearer fixture"};
  for (const size of [142_000_000,426_000_000]) {
    // Sparse and deliberately invalid. A parser must fail if it touches this file.
    await file.truncate(size);
    assert.equal((await stat(auditPath)).size,size);
    for (let wave=0;wave<4;wave++) {
      await Promise.all(Array.from({length:12},async()=>{
        const [overview, health, tool] = await Promise.all([
          rest.request("/api/v1/overview",{headers}),rest.request("/api/v1/health",{headers}),
          client.callTool({name:"get_health"}),
        ]);
        assert.equal(overview.status,200);
        assert.equal((await overview.json()).overview.equityCents,100_000);
        assert.equal(health.status,200);
        assert.ok(!tool.isError);
      }));
    }
  }
  const mcpView = await client.callTool({name:"get_worker_overview"});
  assert.ok(!mcpView.isError);
  assert.equal(mcpView.structuredContent?.journalOffset,100);
  assert.equal((await rest.request("/api/v1/overview")).status,401);
  await publishWorkerView(auditPath,{...view,replayReady:false,state:"starting"});
  assert.equal((await rest.request("/api/v1/overview",{headers})).status,503);
  const miss = await client.callTool({name:"get_health"});
  assert.equal(miss.isError,true);
  await writeFile(auditPath + ".worker-view-v1.json"," ".repeat(65537));
  await assert.rejects(readWorkerView(auditPath),/WORKER_VIEW_TOO_LARGE/);
});

test("bounded streaming recovery leaves the journal unchanged and ignores only an incomplete tail", async t=>{
  const {streamJournal} = await import("../../src/logging/logger.js");
  const {appendFile,readFile} = await import("node:fs/promises");
  const directory = await mkdtemp(join(tmpdir(),"dex-stream-replay-"));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const journal = join(directory,"audit.jsonl");
  const at = new Date().toISOString();
  const rows = [{at,stage:"replay-test",status:"ok",gaps:[],detail:"漢".repeat(40_000)}];
  await writeFile(journal,JSON.stringify(rows[0])+"\n");
  await appendFile(journal,'{"uncommitted":');
  const original = await readFile(journal);
  const replay = async () => {
    const events = [];
    for await (const event of streamJournal(journal,true)) events.push(event);
    return events;
  };
  assert.deepEqual(await replay(),rows);
  assert.deepEqual(await replay(),rows);
  assert.deepEqual(await readFile(journal),original);
  await assert.rejects(async()=>{for await (const _ of streamJournal(journal)) { /* consume */ }}, /Incomplete audit record/);
});
