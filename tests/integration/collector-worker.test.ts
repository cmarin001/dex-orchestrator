import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { test } from "node:test";
import { readJournal } from "../../src/logging/logger.js";
import { candidateFixture, fixture } from "../phase3-fixture.js";

const binary=process.env.RECON_TEST_COLLECTOR_BINARY;
test("the paper worker consumes v4 evidence from the actual Go collector",{
  skip:!binary && "Requires a built Go collector",timeout:15_000,
},async t=>{
  const f=await fixture(t);
  const markFile=join(f.dir,"marks.jsonl");
  const candidateFile=join(f.dir,"candidates.json");
  const auditPath=join(f.dir,"audit.jsonl");
  const {identity,...candidate}=candidateFixture();
  await writeFile(markFile,"");
  await writeFile(candidateFile,JSON.stringify([{version:4,
    identity:{chain:identity.chain,pool:identity.pair,asset:identity.token},candidate}]));
  const collector=spawn(binary!,["-listen=127.0.0.1:0","-replay="+markFile,"-candidate-replay="+candidateFile],
    {stdio:["ignore","ignore","pipe"]});
  const collectorClosed=once(collector,"close");
  t.after(async()=>{if (collector.exitCode===null) collector.kill(); await collectorClosed;});
  let collectorLogs="";
  collector.stderr.on("data",chunk=>{collectorLogs+=String(chunk);});
  let host:string|undefined;
  for (let tries=0; tries<100 && collector.exitCode===null; tries++) {
    host=collectorLogs.match(/"address":"(127\.0\.0\.1:\d+)"/)?.[1];
    if (host) break;
    await sleep(25);
  }
  assert.ok(host,collectorLogs);
  const worker=spawn(process.execPath,["--import","tsx","src/index.ts"],{
    env:{PATH:process.env.PATH,LOG_LEVEL:"silent",AUDIT_PATH:auditPath,
      CONTROL_INBOX_PATH:join(f.dir,"inbox"),RISK_CONFIG_PATH:join(f.dir,"risk.jsonl"),
      OPERATING_MODE:"strategies",EXECUTION_MODE:"paper",LOOP_INTERVAL_MS:"30",
      RECON_FEED_URL:"http://"+host,ENABLE_DISCOVERY:"true",WATCHLIST:"[]"},
    stdio:["ignore","ignore","pipe"],
  });
  let workerLogs="";
  worker.stderr.on("data",chunk=>{workerLogs+=String(chunk);});
  const workerClosed=once(worker,"close");
  try {
    for (let tries=0; tries<150 && worker.exitCode===null; tries++) {
      const rows=await readJournal(auditPath,true);
      if (rows.some(event=>event.status==="paper_fill")) {
        assert.ok(rows.some(event=>event.stage==="collector_discovery"));
        assert.ok(rows.some(event=>event.stage==="scanner_batch"));
        return;
      }
      await sleep(40);
    }
    assert.fail("Worker did not fill from the Go replay fixture. "+workerLogs);
  } finally {
    if (worker.exitCode===null) worker.kill();
    await workerClosed;
  }
});
