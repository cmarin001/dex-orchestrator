import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const [baselineDirectory, patchedDirectory, output] = process.argv.slice(2);
if (!baselineDirectory || !patchedDirectory || !output) {
  throw new Error("Usage: node scripts/capture-phase-ii-forward.mjs baseline-directory patched-directory output-directory");
}
const records = async path => (await readFile(path, "utf8")).trimEnd().split("\n").filter(Boolean).map(line => JSON.parse(line));
const counts = values => values.reduce((result, value) => {
  result[value] = (result[value] ?? 0) + 1;
  return result;
}, {});
const runs = [];
const candidates = [];
const paper = [];
for (const [mode, directory] of [["baseline", baselineDirectory], ["patched", patchedDirectory]]) {
  const journal = await records(join(directory, "audit.jsonl"));
  const logs = await records(join(directory, "worker.log"));
  const start = journal.find(row => row.stage === "worker_lifecycle");
  const stop = journal.findLast(row => row.stage === "worker_lifecycle" && row.detail === "stopped");
  const decisions = journal.filter(row => row.identity?.chain === "solana" &&
    ["recon", "merge", "pipeline", "rug-check"].includes(row.stage));
  for (const row of decisions) candidates.push({
    mode, at: row.at, stage: row.stage, identity: row.identity, status: row.status, gaps: row.gaps,
    detail: row.detail ?? null,
  });
  const trades = journal.filter(row => ["paper_fill", "paper_close"].includes(row.status));
  for (const row of trades) paper.push({ mode, at: row.at, status: row.status,
    costCents: row.position?.cost_cents ?? null, proceedsCents: row.close?.proceeds_cents ?? null });
  const pipeline = decisions.filter(row => row.stage === "pipeline");
  const recon = decisions.filter(row => row.stage === "recon");
  runs.push({ mode, startedAt: start?.at ?? null, lastAuditedAt: journal.at(-1)?.at ?? null,
    stoppedAt: stop?.at ?? logs.findLast(row => row.event === "worker.stopped")?.at ?? null,
    durationLowerBoundMs: start ? Date.parse(journal.at(-1).at) - Date.parse(start.at) : null,
    discovery: journal.filter(row => row.stage === "market_discovery").map(row => row.detail),
    candidateEvaluations: pipeline.length, distinctPoolsEvaluated: new Set(pipeline.map(row => row.identity.pair)).size,
    pipelineGaps: counts(pipeline.flatMap(row => row.gaps)),
    reconReasons: counts(recon.flatMap(row => row.detail?.reasons ?? [])),
    reconTimingSamplesMs: logs.filter(row => row.event === "recon.completed" && row.chain === "solana").map(row => row.duration_ms),
    rugChecks: decisions.filter(row => row.stage === "rug-check").length,
    fills: trades.filter(row => row.status === "paper_fill").length,
    closes: trades.filter(row => row.status === "paper_close").length });
}
await mkdir(output, { recursive: true });
const write = (path, content) => writeFile(join(output, path), content);
const lines = rows => rows.length ? rows.map(row => JSON.stringify(row)).join("\n") + "\n" : "";
await Promise.all([
  write("forward-summary.json", JSON.stringify({ runs, latencyPercentiles: null,
    latencyNote: "Small and provider-dependent sample. Funnel counts contain repeat evaluations." }, null, 2) + "\n"),
  write("candidate-evaluations.jsonl", lines(candidates)),
  write("paper-trades.jsonl", lines(paper)),
  write("equity-curve.csv", "at,equity_cents,source\n"),
]);
