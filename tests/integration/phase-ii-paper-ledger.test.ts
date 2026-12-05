import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { tradeKey } from "../../schemas/common.js";
import { watchPositions } from "../../src/exits/watcher.js";
import { fileAudit, readJournal, replayPositions } from "../../src/logging/logger.js";
import { runCandidate } from "../../src/orchestrator/pipeline.js";
import { fixture } from "../phase3-fixture.js";
import { localAgent } from "../../src/mode/local-agent.js";

const markets = [
  {chain:"solana",token:"So11111111111111111111111111111111111111112",pair:"HJPjoWUrhoZzkNfRpHuieeFk9WcZWjwy6PBjZ81ngndJ"},
  {chain:"ethereum"}, {chain:"polygon"},
] as const;
const scenarios = [
  {label:"profit",mark:3,sign:1}, {label:"loss",mark:1,sign:-1},
];
for (const { label, mark, sign, market } of markets.flatMap(market => scenarios.map(scenario => ({...scenario,market})))) {
  test(market.chain + " paper ledger reconciles one costed " + label + " after open, duplicate evaluation and close", async t => {
    const f = await fixture(t);
    const baseline = f.snapshot();
    const identity = { ...baseline.identity, ...market };
    assert.ok(baseline.feed_entry);
    const snapshot = { ...baseline, identity, feed_entry: { ...baseline.feed_entry,
      chain: identity.chain, token: identity.token, pair: identity.pair } };
    const path = join(f.dir,"phase-ii-audit.jsonl");
    const audit = fileAudit(path);
    const pipeline = { ...f.pipeline, audit, mode: undefined, call: localAgent, executionMode: "paper" as const,
      exitMode: "stop_loss" as const,
      paperCosts: { version: 1 as const, feeBps: 20, slippageBps: 25, fixedCents: 1 } };
    assert.equal(await runCandidate(snapshot, pipeline), "paper_fill");
    assert.equal(await runCandidate(snapshot, pipeline), "skipped");
    const [position] = await replayPositions(path);
    assert.ok(position);
    assert.equal(pipeline.positions.count, 1);
    assert.ok(position.exit_policy);
    const abort = new AbortController();
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(2500)]);
    await watchPositions(pipeline.positions, pipeline.equity, async event => {
      await audit(event);
      if (event.stage === "logger") abort.abort();
    }, signal, pipeline.call, 1, new Set([tradeKey(position)]), undefined, undefined,
    undefined, undefined, undefined, { mark: async () => ({ source: "fixture", price_usd: mark }) });
    assert.equal(pipeline.positions.count, 0);
    assert.deepEqual(await replayPositions(path), []);
    const events = await readJournal(path);
    assert.equal(events.filter(row => row.status === "paper_fill").length, 1);
    const closes = events.filter(row => row.status === "paper_close");
    assert.equal(closes.length, 1);
    assert.equal(Math.sign(closes[0]!.close!.proceeds_cents - position.cost_cents), sign);
    assert.equal(pipeline.equity.closedTrades().length, 1);
    assert.equal(pipeline.equity.availableCapital,
      pipeline.equity.initialCents + closes[0]!.close!.proceeds_cents - position.cost_cents);
  });
}
