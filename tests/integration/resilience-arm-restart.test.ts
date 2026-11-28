import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { Inbox } from "../../src/control/commands.js";
import { WorkerControls } from "../../src/control/worker.js";
import { fileAudit, readJournal } from "../../src/logging/logger.js";
import { Positions } from "../../src/state/positions.js";
import { controlFixture } from "../control-fixture.js";

test("worker restart expires applied and queued live-entry approval without changing receipts", async t => {
  const f = await controlFixture(t, true);
  const audit = fileAudit(f.paths.auditPath);
  const formerSession = randomUUID();
  const inbox = new Inbox(f.paths.inboxPath);
  const initial = new WorkerControls(inbox, f.paths.riskPath, f.cache, audit, true, undefined, undefined, formerSession);
  await audit({stage:"worker_session_started",status:"ok",gaps:[],detail:{session_id:formerSession}});
  await f.control.submit("live-execution", {request_id:"applied-before-restart",enabled:true}, "operator");
  await initial.drain(new Positions());
  assert.equal(initial.liveExecutionEnabled, true);
  assert.equal((await f.control.status()).live_execution_enabled, true);
  await f.control.submit("live-execution", {request_id:"queued-before-restart",enabled:true}, "operator");
  assert.equal((await inbox.find("queued-before-restart"))?.worker_session_id, formerSession);
  const sessionId = randomUUID();
  const restarted = new WorkerControls(inbox, f.paths.riskPath, f.cache, audit, true, undefined, undefined, sessionId);
  for (const event of await readJournal(f.paths.auditPath)) restarted.replay(event);
  await audit({stage:"worker_session_started",status:"ok",gaps:[],detail:{session_id:sessionId}});

  assert.equal(restarted.liveExecutionEnabled, false);
  assert.equal(restarted.liveExitEnabled, true);
  assert.equal((await f.control.status()).live_execution_enabled, false);
  await restarted.drain(new Positions());
  assert.equal(restarted.liveExecutionEnabled, false);
  const old = await f.control.submit("live-execution", {request_id:"applied-before-restart",enabled:true}, "operator");
  assert.equal(old.state, "applied");
  const stale = await f.control.submit("live-execution", {request_id:"queued-before-restart",enabled:true}, "operator");
  assert.equal(stale.state, "rejected");
  assert.deepEqual(stale.gaps, ["live_arming_session_mismatch"]);

  await f.control.submit("live-execution", {request_id:"current-session",enabled:true}, "operator");
  await restarted.drain(new Positions());
  assert.equal(restarted.liveExecutionEnabled, true);
  assert.equal((await f.control.status()).live_execution_enabled, true);
});
