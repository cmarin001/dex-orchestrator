import assert from "node:assert/strict";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { test } from "node:test";
import { collectorMarks } from "../../src/market-data/collector-client.js";
import { fileAudit, readJournal } from "../../src/logging/logger.js";
import { defaultRisk } from "../../schemas/risk-config.js";
import { fixture } from "../phase3-fixture.js";

const target = {chain:"solana",token:"So11111111111111111111111111111111111111112",
  pair:"E6RbuozUjZshXH3sRKgCaoXPzfc7EMFiyu4HRxf6ERrH"} as const;

test("mark ingest refuses partial, wrong-version and wrong-identity v3 responses", async()=>{
  const now = Date.now();
  const row = {version:3,identity:{chain:target.chain,asset:target.token,pool:target.pair},entry:"ineligible",
    reason:"security_not_published",mark:{usd:"2.00000000000000000001",usd_number:2,source:"fixture",
      collected_at:new Date(now).toISOString(),observed_at:null,usable_until:new Date(now+1000).toISOString()}};
  const read = (body:unknown) => collectorMarks("http://127.0.0.1:8876",async()=>Response.json(body),()=>now).mark(target);
  assert.deepEqual(await read(row),{price_usd:2,source:"fixture"});
  await assert.rejects(read({...row,version:2}),/feed_version_mismatch/);
  await assert.rejects(read({...row,identity:{...row.identity,chain:"base"}}),/feed_identity_mismatch/);
  await assert.rejects(read({...row,mark:{...row.mark,usd_number:undefined}}),/feed_invalid_payload/);
  await assert.rejects(read({...row,mark:{...row.mark,usable_until:new Date(now).toISOString()}}),/feed_unavailable/);
});

test("real feed-only worker with an open position and stopped collector has no provider egress", {timeout:12_000}, async t=>{
  const f = await fixture(t);
  const auditPath = join(f.dir,"pilot.jsonl");
  const path = join(f.dir,"egress");
  const identity = {...target,run_id:"pilot-position"};
  const openedAt = Date.now();
  const position = {...identity,cost_cents:100,entry_price_usd:1,exit_policy:{
    mode:"profit_only" as const,entry_price:1,entry_at:openedAt,max_hold_sec:3600,
    min_profit_bps_for_exit:25,timeout_ladder:defaultRisk.timeout_ladder,
  }};
  await fileAudit(auditPath)({identity,position,stage:"logger",status:"paper_fill",gaps:[]});
  const worker = spawn(process.execPath,["--import","tsx","--import","./tests/collector-egress-preload.ts","src/index.ts"],{
    env:{PATH:process.env.PATH,EXECUTION_MODE:"paper",OPERATING_MODE:"strategies",ENABLE_DISCOVERY:"true",
      RECON_FEED_URL:"http://127.0.0.1:1",AUDIT_PATH:auditPath,
      LOOP_INTERVAL_MS:"50",MARK_REFRESH_MS:"25",RISK_CONFIG_PATH:join(f.dir,"risk"),DEX_EGRESS_TEST_LOG:path},
    stdio:["ignore","ignore","pipe"],
  });
  let stderr = "";
  worker.stderr.on("data", b=>{stderr += String(b);});
  const exited = once(worker,"exit");
  try {
    const deadline = Date.now() + 8000;
    while (Date.now()<deadline && worker.exitCode===null) {
      const journal = await readJournal(auditPath,true);
      if (journal.some(event=>event.stage==="position_mark" && event.detail==="feed_unavailable") &&
          journal.some(event=>event.stage==="collector_ingest" && event.gaps.includes("feed_unavailable"))) {
        const calls = (await readFile(path,"utf8")).trim().split("\n");
        assert.ok(calls.length>0);
        assert.ok(calls.every(call=>call.startsWith("fetch 127.0.0.1/v3/evidence/solana/") || call==="fetch 127.0.0.1/v4/candidates/base"));
        assert.ok(!journal.some(event=>event.stage==="market_discovery" || event.stage==="recon"));
        return;
      }
      await sleep(30);
    }
    assert.fail("paper worker did not report typed feed failure " + stderr);
  } finally {
    if (worker.exitCode===null) worker.kill();
    await exited;
  }
});

test("candidate ingest accepts only an exact unexpired v4 identity and isolates chain outages",async()=>{
  const {candidateFixture}=await import("../phase3-fixture.js");
  const now=Date.now();
  const {identity:base,...candidate}=candidateFixture(()=>now);
  const wire={chain:base.chain,pool:base.pair,asset:base.token};
  const row={version:4,identity:wire,candidate};
  const read=(body:unknown)=>collectorMarks("http://collector:8876",async()=>Response.json(body),()=>now).candidate(base);
  assert.deepEqual((await read(row)).identity,base);
  await assert.rejects(read({...row,version:3}),/feed_version_mismatch/);
  await assert.rejects(read({...row,identity:{...wire,asset:target.token}}),/feed_identity_mismatch/);
  await assert.rejects(read({...row,candidate:{...candidate,feed_entry:{...candidate.feed_entry,token:target.token}}}),/feed_identity_mismatch/);
  await assert.rejects(read({...row,candidate:{...candidate,expires_at:now}}),/feed_unavailable/);

  const feed=collectorMarks("http://collector:8876",async input=>{
    const url=new URL(String(input));
    assert.equal(url.hostname,"collector");
    return url.pathname.startsWith("/v4/candidates/base/") ? Response.json(row) : new Response(null,{status:503});
  },()=>now);
  const [solana,evm]=await Promise.allSettled([feed.candidate({...target,run_id:"isolated"}),feed.candidate(base)]);
  assert.equal(solana.status,"rejected");
  if (solana.status==="rejected") assert.match(String(solana.reason),/feed_unavailable/);
  assert.equal(evm.status,"fulfilled");
});
