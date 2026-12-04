import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { chainRoutingSchema } from "../../schemas/chain-routing.js";
import { Inbox } from "../../src/control/commands.js";
import { readJournal } from "../../src/logging/logger.js";
import { fixture } from "../phase3-fixture.js";

test("the executable paper worker applies queued Solana routing before its first discovery refresh", async t => {
  const f = await fixture(t);
  const inboxPath = join(f.dir, "paper-inbox");
  const auditPath = join(f.dir, "paper-audit.jsonl");
  const chain = chainRoutingSchema.parse({
    enabledChains: ["solana"], perChainCapitalPct: { solana: 1 },
    assetClasses: { solana: ["memecoin"] },
    memecoinFilters: { solana: { maxAgeSec: 86400, minLiquidityUsd: 15000, maxLiquidityUsd: 500000,
      minHolders: 0, maxTop10Pct: 40 } },
  });
  await new Inbox(inboxPath).submit("paper-solana", "paper-test", JSON.stringify(chain),
    async () => ({ type: "phase3", command: { type: "chain", config: chain } }));
  const child = spawn(process.execPath,
    ["--import", "tsx", "--import", "./tests/paper-startup-routing-preload.ts", "src/index.ts"], {
      env: { PATH: process.env.PATH, EXECUTION_MODE: "paper", OPERATING_MODE: "strategies",
        ENABLE_DISCOVERY: "true", WATCHLIST: "[]", AUDIT_PATH: auditPath,
        CONTROL_INBOX_PATH: inboxPath, RISK_CONFIG_PATH: join(f.dir, "paper-risk.jsonl"), LOG_LEVEL: "silent" },
      stdio: ["ignore", "ignore", "pipe"],
    });
  const closed = once(child, "close");
  let stderr = "";
  child.stderr!.on("data", (chunk: Buffer) => { stderr += String(chunk); });
  try {
    const end = Date.now() + 8_000;
    while (Date.now() < end && child.exitCode === null) {
      const events = await readJournal(auditPath, true);
      const discovery = events.find(row => row.stage === "market_discovery");
      if (discovery) {
        assert.deepEqual((discovery.detail as { chains?: string[] })?.chains, ["solana"]);
        return;
      }
      await sleep(40);
    }
    assert.fail("No paper discovery event: " + stderr);
  } finally {
    if (child.exitCode === null) child.kill();
    await closed;
  }
});
