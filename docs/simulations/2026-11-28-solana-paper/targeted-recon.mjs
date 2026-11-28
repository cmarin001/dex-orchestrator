import {readFile,writeFile} from "node:fs/promises";
import {pathToFileURL} from "node:url";
import {resolve} from "node:path";
import {randomUUID} from "node:crypto";
const imp=p=>import(pathToFileURL(resolve(p)));
const {reconA}=await imp("src/agents/recon-a.ts");
const {reconB}=await imp("src/agents/recon-b.ts");
const {dexScreenerMarks}=await imp("src/market-data/dexscreener.ts");
const {toRugChecks}=await imp("schemas/recon-checks.ts");
const {merge}=await imp("src/cache/merge.ts");
const {localAgent}=await imp("src/mode/local-agent.ts");
const {runCandidate}=await imp("src/orchestrator/pipeline.ts");
const {Equity}=await imp("src/state/equity.ts");
const {Positions}=await imp("src/state/positions.ts");
const {chainRoutingSchema}=await imp("schemas/chain-routing.ts");
const {ModeRuntime}=await imp("src/mode/runtime.ts");
const {ControlPlane}=await imp("src/control/plane.ts");
const {Registry}=await imp("src/strategies/registry.ts");
const {Budget}=await imp("src/providers/budget.ts");
const {initialSettings}=await imp("src/mode/config.ts");
const dir=process.argv[2];
const targets=JSON.parse(await readFile(dir+"/watch.json","utf8")).slice(4,7);
const out=[];
const settings=await initialSettings({OPERATING_MODE:"strategies"});
settings.chain=chainRoutingSchema.parse({enabledChains:["solana"],perChainCapitalPct:{solana:1},assetClasses:{solana:["memecoin"]},memecoinFilters:{solana:{maxAgeSec:86400,minLiquidityUsd:15000,maxLiquidityUsd:500000,minHolders:0,maxTop10Pct:40}}});
const registry=new Registry();await registry.reload();
const equity=new Equity(100000),positions=new Positions();
let audit=async()=>{};
const plane=new ControlPlane(settings,registry,new Budget(dir+"/targeted-budget.jsonl"),event=>audit(event));
const mode=new ModeRuntime(plane,()=>{throw Error("External reasoning forbidden in this lab")});
for(const target of targets){
  const identity={...target,run_id:randomUUID()};
  const record={target,at:new Date().toISOString(),trigger:"vol_spike",reconA:null,reconB:null,stages:[]};
  audit=async e=>{record.stages.push({stage:e.stage,status:e.status,gaps:e.gaps,detail:e.stage==="rug-check"?e.detail:undefined});};
  try{
    const rows=await reconA(localAgent,identity,{run_id:identity.run_id,chain:"solana",modes:["vol_spike"],seen:[],config:{min_liquidity_usd:15000,min_vol_1h_usd:10000,min_age_sec:600,max_age_sec:86400}});
    const matched=rows.find(r=>!("status" in r)&&r.token===identity.token&&r.pair===identity.pair);
    record.reconA=matched??{matched:false,sourceError:rows.find(r=>"status" in r)??null};
    if(!matched||matched.skipped){record.outcome="recon_a_target_absent_or_filtered";out.push(record);continue;}
    const observed=await dexScreenerMarks.mark(identity,AbortSignal.timeout(9000));
    const at=matched.source_fetched_at*1000;
    const marketField=value=>({value,source:matched.source,fetched_at:at});
    const risk=await reconB(localAgent,identity,matched.age_sec);
    const checks_raw=toRugChecks(risk.checks_raw);
    const good=Object.entries(risk.provenance).filter(([,s])=>s.ok);
    const earliest=good.length?Math.min(...good.map(([,s])=>s.fetched_at*1000)):Date.now();
    const provenance=Object.fromEntries(good.map(([name,s])=>[name,{source:name,ok:true,fetched_at:s.fetched_at*1000}]));
    for(const [key,v] of Object.entries(checks_raw))if(typeof v==="number"&&good.length)provenance[key]={source:good.map(([n])=>n).join("+"),fetched_at:earliest,ok:true};
    record.reconB={reason:risk.reason,provenance:risk.provenance,checks:checks_raw};
    const snapshot={target,market:{source_fetched_at:at,trigger:matched.trigger,liquidity_usd:marketField(matched.liquidity_usd),vol_1h_usd:marketField(matched.vol_1h_usd),age_sec:marketField(matched.age_sec),price_usd:{value:observed.price_usd,source:observed.source,fetched_at:Date.now()}},security:{source_fetched_at:earliest,checks_raw,provenance,assessment:risk.sources_disagree||!good.length?"unknown":"clear",sources_disagree:risk.sources_disagree}};
    await mode.beginCycle();
    record.outcome=await runCandidate(merge(identity,snapshot),{audit,call:mode.call,mode,equity,positions,maxPositionBps:100,maxOpenPositions:5,
      executionMode:"paper",paperCosts:{version:1,feeBps:30,slippageBps:20,fixedCents:0}});
  }catch(e){record.outcome="exception";record.error={type:e.name,message:e.message};}
  out.push(record);
}
await writeFile(dir+"/targeted.json",JSON.stringify(out,null,2));
