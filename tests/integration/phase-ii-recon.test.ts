import assert from "node:assert/strict";
import { test } from "node:test";
import { runCandidate } from "../../src/orchestrator/pipeline.js";
import { fixture } from "../phase3-fixture.js";

test("missing Rug Check evidence blocks the entry and a fresh complete snapshot can be evaluated again", async t => {
  const f = await fixture(t);
  await f.runtime.beginCycle();
  const snapshot = f.snapshot();
  let rejected = 0;
  const pipeline = { ...f.pipeline, rejectRecon: () => { rejected++; } };
  const initial = { ...snapshot, checks_raw: { ...snapshot.checks_raw, honeypot_sim_ok: null } };
  assert.equal(await runCandidate(initial, pipeline), "skipped");
  assert.deepEqual(f.events.at(-1)?.gaps, ["risk_not_clear"]);
  assert.equal(f.pipeline.positions.count, 0);
  assert.equal(rejected, 0);
  assert.equal(await runCandidate({ ...initial, checks_raw: { ...initial.checks_raw, honeypot_sim_ok: false } }, pipeline), "skipped");
  assert.equal(rejected, 1);
  assert.equal(f.pipeline.positions.count, 0);
  const refreshed = await runCandidate(f.snapshot(), pipeline);
  assert.equal(refreshed, "paper_fill");
  assert.equal(f.pipeline.positions.count, 1);
});
