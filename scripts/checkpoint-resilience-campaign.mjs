import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

if (process.argv.length !== 3) throw new Error("Usage: node scripts/checkpoint-resilience-campaign.mjs output-directory");
const root = fileURLToPath(new URL("../", import.meta.url));
const output = resolve(process.argv[2]);
await mkdir(output, { recursive: true });
const git = (...args) => execFileSync("git", args, { cwd: root });
const commit = git("rev-parse", "HEAD").toString().trim();
const digest = createHash("sha256").update(commit).update(git("diff", "HEAD", "--", "src", "schemas", "tests"));
for (const path of ["docs/resilience/catalog/scenarios.jsonl", "tests/integration/resilience-campaign.test.ts",
  "tests/resilience-watch-fixture.ts", "scripts/run-resilience-campaign.mjs", "scripts/checkpoint-resilience-campaign.mjs"]) {
  digest.update(await readFile(join(root, path)));
}
const revisionKey = digest.digest("hex");
const evidence = join(output, "scoped", revisionKey);
const sourcePath = join(evidence, "summary.json");
let source;
try { source = JSON.parse(await readFile(sourcePath, "utf8")); }
catch (error) {
  if (error.code !== "ENOENT") throw error;
  const run = spawnSync(process.execPath, ["scripts/run-resilience-campaign.mjs", evidence], {
    cwd: root, timeout: 60000, stdio: "inherit",
  });
  if (run.error) throw run.error;
  process.exitCode = run.status ?? 1;
  source = JSON.parse(await readFile(sourcePath, "utf8"));
}
if (source.exitCode !== 0 || !source.oracleControlPassed) process.exitCode = 1;
const registry = (await readFile(join(evidence, "coverage.jsonl"), "utf8")).trimEnd().split("\n").map(line => JSON.parse(line));
const results = registry.flatMap(row => [
  ...Object.entries(row.runs), ["real-provider", row.realProvider],
].map(([mode, run]) => {
  const status = { PASS: "PARTIALLY_EXECUTED", FAIL: "FAILED", NOT_RUN: "NOT_RUN", BLOCKED: "BLOCKED" }[run.verdict];
  return { id: row.id, mode, status, commit, revisionKey, configurationFingerprint: source.configurationSha256,
    seed: run.detail?.seed ?? null, startedAt: run.detail ? source.startedAt : null, assertionCounts: null,
    initialPortfolio: run.detail?.before ?? null, finalPortfolio: run.detail?.after ?? null,
    financialDelta: null, containment: null, recovery: null, scopedDetails: run.detail ?? null,
    evidence: run.detail ? "scoped/" + revisionKey + "/tap.log" : null,
    reason: run.reason ?? row.unverifiedOracles ?? null };
}));
const byMode = {};
for (const row of results) {
  const totals = byMode[row.mode] ??= { NOT_RUN: 0, PARTIALLY_EXECUTED: 0, PASSED: 0, FAILED: 0, BLOCKED: 0, NOT_APPLICABLE: 0 };
  totals[row.status]++;
}
if (Object.values(byMode).some(row => row.FAILED > 0)) process.exitCode = 1;
const summary = { commit, revisionKey, byMode, catalogCases: registry.length,
  executionCoverage: (source.totals["ai-off"].PASS + source.totals["ai-mock"].PASS +
    source.totals["ai-off"].FAIL + source.totals["ai-mock"].FAIL) / (registry.length * 2),
  assertionCoverage: null, fullyPassedRate: 0,
  nextIncomplete: results.find(row => row.mode === "ai-off" && row.status !== "PASSED")?.id ?? null,
  checkpointScope: "Reuse completed scoped test batch only. Unimplemented catalog entries require additional executors." };
for (const [name, content] of Object.entries({
  "scenario-results.jsonl": results.map(row => JSON.stringify(row)).join("\n") + "\n",
  "scenario-coverage.json": JSON.stringify(summary, null, 2) + "\n",
})) {
  const path = join(output, name);
  const temp = path + "." + process.pid + ".tmp";
  await writeFile(temp, content);
  await rename(temp, path);
}
console.log(JSON.stringify(summary, null, 2));
