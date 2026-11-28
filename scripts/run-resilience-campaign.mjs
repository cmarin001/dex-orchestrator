import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const output = process.argv[2] ? resolve(process.argv[2]) : await mkdtemp(join(tmpdir(), "dex-resilience-"));
const raw = await readFile(join(root,"docs/resilience/catalog/scenarios.jsonl"),"utf8");
const catalog = raw.trimEnd().split("\n").map(line => JSON.parse(line));
const ids = new Set(catalog.map(row => row.id));
if (catalog.length !== 2400 || ids.size !== catalog.length || catalog.some(row => row.status !== "NOT_RUN")) {
  throw new Error("The original scenario catalog changed or contains duplicate IDs");
}
await mkdir(output,{recursive:true});
const file = "tests/integration/resilience-campaign.test.ts";
const modes = ["ai-off","ai-mock"];
const mapped = new Map(Object.entries({
  "CHAIN-02-PEND-ONE": ["P0","wallet signer and execution adapter","Drop mock broadcast acknowledgment; keep receipt pending across restart, then confirm"],
  "LEDGER-02-PEND-ONE": ["P0","execution and durable ledger","Deliver one fixture confirmation through concurrent and repeated reconciliation"],
  "RISK-08-BOOT-ONE": ["P0","control, recovery and wallet signer","Restart with exposure, a pending order and a durable emergency latch; queue resume"],
  "ROUTE-04-EXIT-ONE": ["P0","reduce-only exit and wallet reservation","Reject exit preparation for a missing quote, then reload the inventory journal"],
  "INFRA-03-PRE-ONE": ["P0","durable intent journal","Inject a storage-full exception at the initial intent write"],
  "DATA-06-PRE-ONE": ["P1","Recon A, Merge and cache","Remove the watched pool from discovery while providing matching exact-pool data"],
}));
const unverifiedOracles = {
  "CHAIN-02-PEND-ONE":"Real finality, durable native fee reservations, and independent operations during the fault",
  "LEDGER-02-PEND-ONE":"Cross-process contention and full native-unit fee accounting",
  "RISK-08-BOOT-ONE":"Loss-budget and high-water restoration, and external confirmation evidence",
  "ROUTE-04-EXIT-ONE":"Venue-wide route loss, alert delivery, and failed on-chain fee accounting",
  "INFRA-03-PRE-ONE":"Actual filesystem exhaustion, watchdog alert delivery, and recovery under independent load",
  "DATA-06-PRE-ONE":"Qualified live-provider exact-pool observation and unrelated pipeline operations under the same fault",
};
if ([...mapped.keys()].some(id => !ids.has(id))) throw new Error("Implemented case missing from catalog");
const owners = {MARKET:"Market data",TOKEN:"Asset safety",DATA:"Recon and cache",ROUTE:"Execution quoting",
  CHAIN:"Wallet adapters",LEDGER:"Portfolio ledger",RISK:"Deterministic risk",AI:"Intelligence runtime",
  INFRA:"Worker reliability",SEC:"Operator control",STRAT:"Research",OPS:"Operations"};
const hash = value => createHash("sha256").update(value).digest("hex");
const config = { modes, externalAdapters:"none", fixture:"fixed-fixture", mappedIds:[...mapped.keys()].sort(),
  schemaVersion:2, capitalCents:{walletFixture:10000,reconFixture:100000}, timeoutMs:45000 };
const args = ["--import","tsx","--test","--test-reporter=tap",file];
const start = new Date();
const result = spawnSync(process.execPath,args,{cwd:root,encoding:"utf8",timeout:config.timeoutMs,maxBuffer:2_000_000,
  env:{PATH:process.env.PATH,LOG_LEVEL:"silent"}});
const stdout = result.stdout ?? "";
await writeFile(join(output,"tap.log"),stdout+(result.stderr??"")+(result.error ? "\n"+result.error.message+"\n" : ""));
const diagnostics = new Map([...stdout.matchAll(/^# DEX_RESILIENCE (.*)$/gm)].map(([,value])=>{
  const row=JSON.parse(value);
  return [row.caseId+" "+row.mode,row];
}));
const results = new Map([...stdout.matchAll(/^(not ok|ok) \d+ - ([A-Z0-9-]+) (ai-off|ai-mock)$/gm)]
  .map(([,result,id,mode])=>[id+" "+mode,result]));
const coverage = catalog.map(row=>{
  const domain=row.id.split("-")[0];
  const implementation=mapped.get(row.id);
  const paired=Object.fromEntries(modes.map(mode=>{
    const key=row.id+" "+mode;
    const recorded=results.get(key);
    const detail=diagnostics.get(key);
    const verdict=!implementation || !recorded ? "NOT_RUN" :
      recorded==="ok" && detail?.verdict==="PASS" ? "PASS" : "FAIL";
    return [mode,{verdict, ...(detail?{detail}:{}),
      ...(!implementation?{reason:"No purpose-built fixture in this campaign"}:
        !recorded?{reason:"Test did not emit a result"}:{})}];
  }));
  return {id:row.id,owner:owners[domain],component:implementation?.[1] ?? owners[domain],
    provisionalPriority:implementation?.[0] ?? (["RISK","LEDGER","CHAIN","SEC"].includes(domain)?"P0":"P1"),
    mappingStatus:implementation?"implemented":"provisional-domain-only",
    catalogOracleCoverage:implementation?"PARTIAL":"NOT_RUN",
    unverifiedOracles:unverifiedOracles[row.id]??null,
    layer:implementation?"integration":null,injection:implementation?.[2]??null,
    expectedPreconditions:row.fixture, expectedFault:row.primary_fault, expectedVariation:row.variation,
    expectedInvariants:[row.deterministic_response,row.lifecycle_assertion,row.compound_assertion,row.financial_assertion],
    recoveryGate:row.recovery_gate,runs:paired,realProvider:{verdict:"BLOCKED",reason:"No authorized paid provider in this isolated run"}};
});
const counts = rows => Object.fromEntries(modes.map(mode=>{
  const totals={PASS:0,FAIL:0,NOT_RUN:0};
  for(const row of rows) totals[row.runs[mode].verdict]++;
  return [mode,totals];
}));
const summary = {
  commit:execFileSync("git",["rev-parse","HEAD"],{cwd:root,encoding:"utf8"}).trim(),
  node:process.version,catalogSha256:hash(raw),configurationSha256:hash(JSON.stringify(config)),config,
  startedAt:start.toISOString(),finishedAt:new Date().toISOString(),command:[process.execPath,...args],
  catalogCases:coverage.length,implementedCases:mapped.size,totals:counts(coverage),
  fullCatalogCasesVerified:0,
  byDomain:Object.fromEntries(Object.keys(owners).map(domain=>[domain,counts(coverage.filter(row=>row.id.startsWith(domain+"-")))])),
  oracleControlPassed:/^ok \d+ - campaign oracle detects a deliberately disconnected protective latch$/m.test(stdout),
  exitCode:result.status,realAiProviderRuns:0,
};
await writeFile(join(output,"coverage.jsonl"),coverage.map(row=>JSON.stringify(row)).join("\n")+"\n");
await writeFile(join(output,"summary.json"),JSON.stringify(summary,null,2)+"\n");
process.stdout.write(JSON.stringify({...summary,artifacts:output},null,2)+"\n");
if (result.status!==0 || !summary.oracleControlPassed ||
    modes.some(mode=>summary.totals[mode].PASS!==mapped.size)) process.exitCode=1;
