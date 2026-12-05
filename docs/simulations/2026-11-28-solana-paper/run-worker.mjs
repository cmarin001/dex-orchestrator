import { spawn } from "node:child_process";
import { once } from "node:events";
import { open, mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Inbox } from "../../../src/control/commands.ts";
import { chainRoutingSchema } from "../../../schemas/chain-routing.ts";
import { targetSchema } from "../../../schemas/common.ts";

const option = process.argv[2] ?? "solana";
const duration = Number(process.argv[3] ?? 240);
if (!["base", "solana"].includes(option) || !Number.isSafeInteger(duration) || duration < 10 || duration > 1200) {
  throw new Error("Usage: node --import tsx PATH/run-worker.mjs [base|solana] [10–1200 seconds]");
}
const configPath = new URL("./artifacts/configuration.json", import.meta.url);
const { config } = JSON.parse(await readFile(configPath, "utf8"));
const scope = option === "base" ? config.baseControl : config.solanaExperiment;
// The archived targets are reproducibility fixtures, not a reusable current watchlist.
const watchlist = process.env.PAPER_LAB_WATCHLIST_FILE
  ? JSON.parse(await readFile(process.env.PAPER_LAB_WATCHLIST_FILE, "utf8"))
  : scope.watchlist;
const discovery = process.env.PAPER_LAB_DISCOVERY ?? "true";
if (!Array.isArray(watchlist) || watchlist.length > 7 ||
    !["true", "false"].includes(discovery) || (discovery === "false" && !watchlist.length)) {
  throw new Error("Paper lab requires up to seven watchlist targets and a valid discovery setting.");
}
const targets = watchlist.map(raw => {
  const target = targetSchema.parse(raw);
  if (target.chain !== option) throw new Error("Watchlist chain does not match the paper lab chain.");
  return target;
});

const directory = await mkdtemp(join(tmpdir(), "dex-solana-paper-"));
const inboxPath = join(directory, "inbox");
if (option === "solana") {
  const chain = chainRoutingSchema.parse({ enabledChains: ["solana"], perChainCapitalPct: { solana: 1 },
    assetClasses: { solana: scope.assetClasses }, memecoinFilters: { solana: scope.filters } });
  await new Inbox(inboxPath).submit("lab-solana", "paper-lab", JSON.stringify(chain),
    async () => ({ type: "phase3", command: { type: "chain", config: chain } }));
}
const env = {
  ...Object.fromEntries(["PATH", "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "NODE_EXTRA_CA_CERTS"]
    .filter(key => process.env[key] !== undefined).map(key => [key, process.env[key]])),
  NODE_USE_ENV_PROXY: "1", EXECUTION_MODE: "paper", OPERATING_MODE: "strategies", MODEL_PROVIDERS: "",
  WATCHLIST: JSON.stringify(targets), ENABLE_DISCOVERY: discovery, LOOP_INTERVAL_MS: String(scope.loopMs),
  INITIAL_EQUITY_CENTS: String(config.startingVirtualCents), LOG_LEVEL: "info",
  AUDIT_PATH: join(directory, "audit.jsonl"), CONTROL_INBOX_PATH: inboxPath,
  RISK_CONFIG_PATH: join(directory, "risk.jsonl"), BUDGET_PATH: join(directory, "budget.jsonl"),
};
const log = await open(join(directory, "worker.log"), "w");
const worker = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], { env, stdio: ["ignore", log.fd, log.fd] });
const stop = () => { worker.kill("SIGTERM"); };
const timer = setTimeout(stop, duration * 1000);
const killTimer = setTimeout(() => { worker.kill("SIGKILL"); }, (duration + 20) * 1000);
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
process.stdout.write(directory + "\n");
try {
  const [code] = await once(worker, "close");
  process.exitCode = code ?? 1;
} finally {
  clearTimeout(timer);
  clearTimeout(killTimer);
  process.off("SIGINT", stop);
  process.off("SIGTERM", stop);
  await log.close();
}
