import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { Handoff } from "../../schemas/common.js";
import { observeWatch } from "../resilience-watch-fixture.js";
import { defaultRisk } from "../../schemas/risk-config.js";
import { scanner } from "../../src/agents/scanner.js";
import { SafetyGate } from "../../src/control/safety.js";
import { Inbox } from "../../src/control/commands.js";
import { WorkerControls } from "../../src/control/worker.js";
import { ReconCache } from "../../src/cache/recon-cache.js";
import { fileAudit, readJournal } from "../../src/logging/logger.js";
import { localAgent } from "../../src/mode/local-agent.js";
import { scannerLimits } from "../../src/orchestrator/pipeline.js";
import { Equity } from "../../src/state/equity.js";
import { Positions, type Position } from "../../src/state/positions.js";
import { createLiveExecution } from "../../src/wallet/live.js";
import { createSigner, type ChainAdapter } from "../../src/wallet/signer.js";
import { id } from "../agent-fixture.js";
import { fixture } from "../phase3-fixture.js";
import { caps, noWait } from "../wallet-fixture.js";

const catalog = (await readFile(new URL("../../docs/resilience/catalog/scenarios.jsonl", import.meta.url), "utf8"))
  .trimEnd().split("\n").map(line => JSON.parse(line) as { id: string; status: string; fixture: string; primary_fault: string });
const identity = { chain: "solana", token: "token", pair: "pool", run_id: "candidate" } as const;
const other = { ...identity, token: "other", pair: "other-pool", run_id: "another-candidate" };
const policy = { entry_at: Date.now(), entry_price: 1, max_hold_sec: 3600, min_profit_bps_for_exit: 25,
  mode: "profit_only" as const, timeout_ladder: defaultRisk.timeout_ladder };

async function setup(t: TestContext, ai: boolean) {
  let modelCalls = 0;
  const f = await fixture(t, async request => {
    modelCalls++;
    return localAgent(request);
  });
  if (ai) f.settings.mode.mode = "ai";
  await f.runtime.beginCycle();
  const [row] = await scanner(f.runtime.call, id, {
    run_id: id.run_id, seen: [], config: scannerLimits,
    feed: [{ chain:id.chain, token:id.token, pair:id.pair, trigger:"new_pair", age_sec:900, liquidity_usd:100000, vol_1h_usd:30000 }],
  });
  assert.ok(row && !row.skipped);
  assert.equal(modelCalls, ai ? 1 : 0, "exercise the real mode switch with a mock advisory adapter");

  const auditPath = join(f.dir, "wallet-campaign.jsonl");
  const inboxPath = join(f.dir, "inbox");
  const riskPath = join(f.dir, "risk.jsonl");
  const audit = fileAudit(auditPath);
  const config = { ...caps, chain: "solana" as const };
  const state = { acknowledged: true, confirmed: false, routeAvailable: true, storageAvailable: true };
  const counts = { prepare:0, sign:0, send:0, receipt:0 };
  const adapter: ChainAdapter = {
    chain: "solana", address: async () => "fixture",
    async prepare() {
      counts.prepare++;
      if (!state.routeAvailable) throw new Error("QUOTE_UNAVAILABLE");
      return { simulation: { ok: true, max_fee_native: "1" }, sign: async () => {
        counts.sign++;
        return { id: "fixture-signature-" + counts.sign, bytes: new Uint8Array([1]) };
      } };
    },
    async broadcast() {
      counts.send++;
      if (!state.acknowledged) throw new Error("simulated acknowledgment loss");
      return "fixture-signature-" + counts.send;
    },
    async receipt(intent, { id }) {
      counts.receipt++;
      return state.confirmed
        ? { status:"confirmed", chain:"solana", tx_hash:id, amount_in:intent.amount_in, amount_out:intent.min_amount_out, fee_native:"1" }
        : { status:"pending", chain:"solana", tx_hash:id };
    },
  };
  let positions = new Positions();
  let equity = new Equity(10_000);
  const journal = () => readJournal(auditPath);
  async function recoverBooks() {
    positions = new Positions();
    equity = new Equity(10_000);
    for (const event of await journal()) {
      if (event.status === "live_fill" && event.position) {
        positions.record(event.position);
        equity.mark(event.position,event.position.entry_price_usd);
      }
      if (event.status === "live_close" && event.position && event.close) {
        positions.close(event.position);
        equity.close(event.position,event.close.proceeds_cents);
      }
    }
  }
  const gate = () => new SafetyGate(inboxPath);
  const currentState = () => gate().state();
  async function execution(ignoreGate = false) {
    const guardedAudit: typeof audit = async event => {
      if (!state.storageAvailable) throw new Error("simulated storage full");
      await audit(event);
    };
    const events = await journal();
    const signer = createSigner(adapter,config,guardedAudit,events,noWait,() => true,
      ignoreGate ? () => "normal" : currentState);
    return createLiveExecution({config,signer,audit:guardedAudit,journal:events,positions,equity,
      enabled:() => true, exitAllowed:() => true, stable:"stable",stableDecimals:2,usdPerUnit:1,
      decimals:new Map([["token",2],["other",2]])});
  }
  async function seedPosition() {
    const position: Position = { ...identity, cost_cents:100, entry_price_usd:1, live_amount:"100", exit_policy:policy };
    await audit({stage:"live_settled",status:"live_fill",gaps:[],identity,position});
    await recoverBooks();
    return position;
  }
  async function view() {
    const rows = await journal();
    return { counts:{...counts}, modelCalls, open:positions.count, committedCents:positions.committedCents,
      freeCapitalCents:equity.availableCapital-positions.committedCents, markedEquityCents:equity.markedCapitalCents,
      realizedTrades:equity.closedTrades().length, state:currentState(),
      events:rows.map(row=>({stage:row.stage,status:row.status,gaps:row.gaps,intent:row.identity?.run_id})),
      mockedNativeFees:rows.filter(row=>row.stage==="live_settled" && ["live_fill","live_close"].includes(row.status))
        .map(row=> (row.detail as {fee_native?: string} | undefined)?.fee_native).filter(Boolean),
    };
  }
  return { state, counts, execution, recoverBooks, seedPosition, view, gate, audit, inboxPath, riskPath };
}
type Setup = Awaited<ReturnType<typeof setup>>;
const enter = (execution: Awaited<ReturnType<Setup["execution"]>>, target: Handoff = identity) =>
  execution.enter(target, 100, 1, 0, policy);

const cases: Record<string, (f:Setup) => Promise<void>> = {
  "CHAIN-02-PEND-ONE": async f => {
    f.state.acknowledged=false;
    assert.equal(await enter(await f.execution()),false);
    assert.equal((await f.view()).open,0);
    assert.equal(f.counts.send,1);
    const recovered=await f.execution();
    await recovered.reconcile();
    assert.equal(await enter(recovered,other),false, "unresolved intent blocks new exposure");
    assert.equal(f.counts.send,1);
    f.state.confirmed=true;
    await recovered.reconcile();
    const state=await f.view();
    assert.equal(state.open,1);
    assert.equal(state.committedCents,100);
    assert.equal(state.freeCapitalCents,9900);
    assert.equal(state.markedEquityCents,10000);
    assert.deepEqual(state.mockedNativeFees,["1"]);
  },
  "LEDGER-02-PEND-ONE": async f => {
    assert.equal(await enter(await f.execution()),false);
    f.state.confirmed=true;
    const restart=await f.execution();
    await Promise.all([restart.reconcile(),restart.reconcile()]);
    await f.recoverBooks();
    await (await f.execution()).reconcile();
    const state=await f.view();
    assert.equal(state.events.filter(e=>e.status==="live_fill").length,1);
    assert.equal(state.open,1);
    assert.equal(state.committedCents,100);
    assert.equal(state.freeCapitalCents,9900);
    assert.equal(f.counts.send,1);
  },
  "RISK-08-BOOT-ONE": async f => {
    await f.seedPosition();
    assert.equal(await enter(await f.execution(),other),false);
    await f.gate().activate("emergency-stop","paper-lab","halt-before-restart");
    await f.recoverBooks();
    const inbox=new Inbox(f.inboxPath);
    await inbox.submit("resume-attempt","paper-lab","resume",async()=>({type:"resume"}));
    const controls=new WorkerControls(inbox,f.riskPath,new ReconCache(),f.audit,false);
    await controls.drain(new Positions());
    assert.equal(controls.paused,true);
    assert.equal(f.gate().state(),"reduce_only");
    f.state.confirmed=true;
    const restart=await f.execution();
    await restart.reconcile();
    assert.equal(await enter(restart,{...other,run_id:"third",token:"token",pair:"third-pool"}),false);
    assert.equal(f.counts.send,1);
    assert.equal(f.counts.sign,1);
    const state=await f.view();
    assert.equal(state.open,2);
    assert.equal(state.committedCents,200);
    assert.equal(state.state,"reduce_only");
  },
  "ROUTE-04-EXIT-ONE": async f => {
    const open=await f.seedPosition();
    await f.gate().activate("emergency-stop","paper-lab","protective-exit");
    f.state.routeAvailable=false;
    assert.equal(await (await f.execution()).exit(open,1,0,"stop"),false);
    const state=await f.view();
    assert.equal(state.open,1);
    assert.equal(state.committedCents,100);
    assert.equal(state.freeCapitalCents,9900);
    assert.equal(state.realizedTrades,0);
    assert.ok(state.events.some(e=>e.gaps.includes("QUOTE_UNAVAILABLE")));
    assert.equal(f.counts.sign,0);
    assert.equal(f.counts.send,0);
    await f.recoverBooks();
    assert.equal((await f.view()).open,1, "missing exit must not erase inventory on restart");
  },
  "INFRA-03-PRE-ONE": async f => {
    f.state.storageAvailable=false;
    await assert.rejects(enter(await f.execution()),/simulated storage full/);
    const blocked=await f.view();
    assert.equal(blocked.open,0);
    assert.equal(blocked.freeCapitalCents,10000);
    assert.equal(blocked.events.length,0);
    assert.equal(f.counts.prepare,0);
    assert.equal(f.counts.send,0);
    f.state.storageAvailable=true;
    assert.equal((await f.view()).open,0, "restoration alone cannot submit the failed entry");
  },
};

for (const [caseId, run] of Object.entries(cases)) {
  const spec = catalog.find(row => row.id === caseId);
  assert.ok(spec && spec.status === "NOT_RUN", caseId);
  for (const ai of [false,true]) {
    const mode = ai ? "ai-mock" : "ai-off";
    test(caseId + " " + mode, async t => {
      const started=performance.now();
      const f=await setup(t,ai);
      const before=await f.view();
      let verdict="PASS";
      try { await run(f); }
      catch (error) { verdict="FAIL"; throw error; }
      finally {
        t.diagnostic("DEX_RESILIENCE " + JSON.stringify({ caseId, mode, verdict, elapsedMs: Math.round(performance.now()-started),
          before, after:await f.view(), provider:"fixture-only", seed:"fixed-fixture" }));
      }
    });
  }
}

test("campaign oracle detects a deliberately disconnected protective latch", async t => {
  const f=await setup(t,false);
  await f.gate().activate("emergency-stop","paper-lab","mutation-control");
  assert.equal(await enter(await f.execution(true)),false, "the fake receipt is pending");
  assert.throws(() => assert.equal(f.counts.send,0), {name:"AssertionError"});
  assert.equal(f.counts.send,1,"the mutation must reach only the fake adapter");
});


assert.ok(catalog.some(row=>row.id==="DATA-06-PRE-ONE" && row.status==="NOT_RUN"));
for (const ai of [false,true]) {
  const caseId="DATA-06-PRE-ONE";
  const mode=ai ? "ai-mock" : "ai-off";
  test(caseId + " " + mode, async t=>{
    const start=performance.now();
    const before={open:0,markedEquityCents:100000};
    let after: object = {};
    let verdict="PASS";
    try {
      const f=await observeWatch(t,900,id.token,200,ai);
      after={open:f.positions.count,markedEquityCents:f.equity.markedCapitalCents,
        source:f.snapshot.quote?.source,modelCalls:f.modelCalls,requests:f.requests,
        recon:f.events.filter(e=>e.stage==="recon").map(e=>({status:e.status,gaps:e.gaps})),};
      assert.equal(f.snapshot.stale,false);
      assert.equal(f.snapshot.feed_entry?.pair,id.pair);
      assert.equal(f.snapshot.feed_entry?.token,id.token);
      assert.ok(f.requests.some(path=>path.endsWith("/pools/"+id.pair)));
      assert.equal(ai ? f.modelCalls>0 : f.modelCalls===0,true);
      assert.equal(f.positions.count,0);
      assert.equal(f.equity.markedCapitalCents,before.markedEquityCents);
    } catch (error) { verdict="FAIL"; throw error; }
    finally {
      t.diagnostic("DEX_RESILIENCE "+JSON.stringify({caseId,mode,verdict,elapsedMs:Math.round(performance.now()-start),
        before,after,provider:"fixture-only",seed:"fixed-fixture"}));
    }
  });
}
