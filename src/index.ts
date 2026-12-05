import { publishWorkerView, type WorkerOverview, type WorkerView } from "./state/worker-view.js";
import { strategyEnabledByDefault } from "./strategies/strategy.js";
import { commandSchema } from "./control/commands.js";
import type { PaperEntryReview } from "./decisions/paper-entry.js";
import { jevReviewSettings, jevTradingConfig, jevRevisionScope } from "../schemas/jev-control.js";
import { configuredDelegates } from "./control/delegates.js";
import { executionProfiles, loadExecutionProfile, publicProfile, selectedExecution, effectiveLimits } from "./wallet/profiles.js";
import { configuredOwnerGrant } from "./control/owner-grant.js";
import { ownerWorker } from "./control/owner-worker.js";
import { collectorMarks } from "./market-data/collector-client.js";
import { JevExitRequests } from "./decisions/exit-requests.js";
import { earlyMomentumId } from "../schemas/early-momentum.js";
import { managedPolicy, MomentumPositions } from "./strategies/early-momentum/monitor.js";
import { dexScreenerMarks } from "./market-data/dexscreener.js";
import { configuredEntryGate, configuredShadow, configuredJevPaperEntry, configuredJevTrading } from "./decisions/composition.js";
import { paperCostsSchema } from "../schemas/paper-costs.js";
import { isFill, isClose, type JournalEvent } from "./logging/types.js";
import { chartPointSchema } from "../schemas/live-view.js";
import { normalizeAddress, targetSchema } from "../schemas/common.js";
import { readFile, mkdir, open, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { targetKey } from "./cache/merge.js";
import { fileAudit, readJournal } from "./logging/logger.js";
import { failureKind, log } from "./logging/operational.js";
import { ReconCache } from "./cache/recon-cache.js";
import { refreshRecon } from "./orchestrator/recon-refresh.js";
import { deploymentGate } from "./orchestrator/deployment.js";
import { runLoop } from "./orchestrator/loop.js";
import { Equity } from "./state/equity.js";
import { Positions } from "./state/positions.js";
import { watchPositions } from "./exits/watcher.js";

import { riskSnapshot } from "./state/risk-config.js";
import { rugCheckSchema } from "../schemas/rug-check.js";
import { scopeSchema } from "./tools/discovery.js";
import { Inbox } from "./control/commands.js";
import { WorkerControls } from "./control/worker.js";
import { configuredWallet } from "./wallet/config.js";
import { Budget } from "./providers/budget.js";
import { reasoningProviders } from "./providers/composition.js";
import { Router } from "./providers/router.js";
import { providerAgent } from "./providers/agent.js";
import { initialSettings } from "./mode/config.js";
import { ModeRuntime } from "./mode/runtime.js";
import { ControlPlane } from "./control/plane.js";
import { ConfigJournals } from "./control/config-journals.js";
import { secretText } from "./config/secrets.js";
import { tradeKey } from "../schemas/common.js";
import { Registry } from "./strategies/registry.js";
import { StrategyEvidence } from "./strategies/evidence.js";
import { createSigner } from "./wallet/signer.js";
import { createLiveExecution } from "./wallet/live.js";
import { transactionIntentSchema } from "../schemas/transaction-intent.js";

const integer = z.coerce.number().int().positive();
const config = z.object({
  WATCHLIST: z.string().default("[]"),
  LOOP_INTERVAL_MS: integer.max(2_147_483_647).default(90_000),
  BREAKER_FAILURES: integer.default(3),
  BREAKER_COOLDOWN_MS: integer.max(2_147_483_647).default(180_000),
  INITIAL_EQUITY_CENTS: integer.default(100_000),
  MAX_POSITION_BPS: integer.max(10_000).default(100),
  MAX_OPEN_POSITIONS: integer.default(5),
  AUDIT_PATH: z.string().min(1).default("data/audit.jsonl"),
  ENABLE_DISCOVERY: z.enum(["true", "false"]).default("false"),
  MARK_REFRESH_MS: integer.max(2_147_483_647).default(5000),
  PAPER_EXIT_MODE: z.enum(["profit_only", "stop_loss"]).default("profit_only"),
  RISK_CONFIG_PATH: z.string().default("data/risk-config.jsonl"),
  CONTROL_INBOX_PATH: z.string().min(1).optional(),
  REQUIRE_RISK_CONFIG: z.enum(["true", "false"]).default("false"),
  MAX_EQUITY_AGE_SEC: integer.default(120),
  MAX_RISK_CONFIG_AGE_SEC: integer.default(3600),
  GOPLUS_ACCESS_TOKEN: z.string().optional(),
});

function restoreTradingState(journal: readonly JournalEvent[], positions: Positions, equity: Equity, cache: ReconCache): void {
  for (const event of journal) {
    const { position, close, identity } = event;
    if (event.stage === "rug-check" && identity &&
        rugCheckSchema.safeParse(event.detail).data?.verdict === "FAIL") {
      cache.reject(identity);
    } else if (isFill(event.status) && position) {
      positions.record(position);
      const reference=z.object({reference_price_usd:z.number().positive(),reference_at:z.number().int()}).safeParse(event.detail);
      const momentumPolicy=managedPolicy(position.exit_policy);
      if (momentumPolicy) equity.markValue(position,momentumPolicy.initialProceedsCents,position.exit_policy!.entry_at);
      else if (position.paper_costs && reference.success) equity.mark(position,reference.data.reference_price_usd,reference.data.reference_at);
      else equity.mark(position, position.entry_price_usd, Date.parse(event.at));
    } else if (isClose(event.status) && position && close) {
      positions.close(position);
      equity.close(position, close.proceeds_cents, close.exit_at);
      if (event.remaining_position) {
        positions.record(event.remaining_position);
        equity.mark(event.remaining_position,close.exit_price,close.exit_at);
      }
    } else if (event.stage === "early_momentum_monitor" && identity) {
      const open=positions.get(identity);
      const mark=z.object({lastProceedsCents:z.number().int().nonnegative(),lastQuoteAt:z.number().int()}).parse(event.detail);
      if (open?.run_id===identity.run_id && managedPolicy(open.exit_policy) && mark.lastQuoteAt>=0) {
        equity.markValue(open,mark.lastProceedsCents,mark.lastQuoteAt);
      }
    } else if (event.stage === "position_mark" && identity) {
      const open = positions.get(identity);
      const point = chartPointSchema.safeParse(event.detail);
      if (open && !managedPolicy(open.exit_policy) && open.run_id === identity.run_id && point.success) equity.mark(open, point.data.price, point.data.t);
    }
  }
}

async function main(): Promise<void> {
  log("info", "worker.starting");
  const env = config.parse(process.env);
  const mode = z.enum(["paper","live"]).default("paper").parse(process.env.EXECUTION_MODE);
  if (mode === "live" && env.AUDIT_PATH === "data/audit.jsonl") throw new Error("LIVE_AUDIT_PATH_REQUIRED");
  if (mode === "paper") { while (await run(env,mode)) { /* Apply worker configuration revision. */ } return; }
  await mkdir(dirname(env.AUDIT_PATH), { recursive:true,mode:0o700 });
  const path = env.AUDIT_PATH + ".worker.lock";
  const lease = await open(path,"wx",0o600).catch(() => { throw new Error("LIVE_WORKER_LOCKED"); });
  try {
    await lease.writeFile(String(process.pid));
    while (await run(env,mode)) { /* Keep the exclusive live journal lease across worker restart. */ }
  } finally {
    await lease.close();
    await unlink(path);
  }
}

async function run(env:z.infer<typeof config>,mode:"paper"|"live"):Promise<boolean> {
  const collectorMarkPilot = process.env.RECON_MARK_PILOT === "true";
  if (collectorMarkPilot && mode !== "paper") throw new Error("RECON_MARK_PILOT_REQUIRES_PAPER");
  if (mode==="live" && process.env.PAPER_COSTS) throw new Error("PAPER_COSTS_REQUIRES_PAPER_MODE");
  const paperCosts=process.env.PAPER_COSTS ? paperCostsSchema.parse(JSON.parse(process.env.PAPER_COSTS)) : undefined;

  const sessionId = randomUUID();
  let overview: (() => Promise<WorkerOverview>) | undefined;
  const view: WorkerView = {
    version: 1, revision: process.env.BUILD_VERSION ?? "dev", session: sessionId, mode,
    state: "starting", replayReady: false, journalOffset: 0, generatedAt: new Date().toISOString(),
    lastCycleAt: null, intervalMs: env.LOOP_INTERVAL_MS,
    heartbeatTimeoutMs: Math.max(180_000, env.LOOP_INTERVAL_MS * 3, env.BREAKER_COOLDOWN_MS * 2),
    overview: null, audit: [],
  };
  // Invalidate a previous session's heartbeat before replay.
  await mkdir(dirname(env.AUDIT_PATH), { recursive:true });
  await publishWorkerView(env.AUDIT_PATH, view);
  const journal = await readJournal(env.AUDIT_PATH);
  const audit = fileAudit(env.AUDIT_PATH, async (event, offset) => {
    if (["worker_lifecycle", "worker_cycle", "control", "live_settled", "executor"].includes(event.stage)) {
      view.audit = [{at:event.at,stage:event.stage,status:event.status}, ...view.audit].slice(0, 8);
    }
    if (event.stage === "worker_lifecycle" && (event.detail === "running" || event.detail === "stopped")) {
      view.state = event.detail;
      view.replayReady = true;
    } else if (event.stage === "worker_cycle") {
      view.lastCycleAt = event.at;
    } else return;
    view.generatedAt = event.at;
    view.journalOffset = await offset();
    view.overview = view.state === "running" ? await overview?.().catch(() => null) ?? null : null;
    await publishWorkerView(env.AUDIT_PATH, view);
  });
  const appliedJev = journal.flatMap(event=>{
    if (event.stage!=="control" || event.status!=="ok") return [];
    const {id,action} = commandSchema.parse(event.detail);
    return action.type==="owner" && action.command.name==="configure_jev"
      ? [{id,config:action.command.input.config}] : [];
  });
  const tradingRevision = appliedJev.findLast(row=>jevRevisionScope(row.config)==="trading");
  const paperRevision = appliedJev.findLast(row=>jevRevisionScope(row.config)==="paper");
  const shadowRevision = appliedJev.findLast(row=>jevRevisionScope(row.config)==="shadow");
  const effectiveJev = tradingRevision ? jevTradingConfig.nullable().parse(tradingRevision.config) :
    process.env.JEV_TRADING ? jevTradingConfig.parse(JSON.parse(process.env.JEV_TRADING)) : null;
  const paperConfig = paperRevision?.config;
  const effectivePaper = paperConfig && "paperReview" in paperConfig ? paperConfig.paperReview :
    process.env.JEV_PAPER_ENTRY ? jevReviewSettings.parse(JSON.parse(process.env.JEV_PAPER_ENTRY)) : null;
  const shadowConfig = shadowRevision?.config;
  const effectiveShadow = !shadowConfig || !("shadowEnabled" in shadowConfig) || shadowConfig.shadowEnabled
    ? process.env.DECISION_SHADOW : undefined;
  const jevEnv = {...process.env,JEV_TRADING:effectiveJev ? JSON.stringify(effectiveJev) : undefined,
    JEV_PAPER_ENTRY:effectivePaper ? JSON.stringify(effectivePaper) : undefined,DECISION_SHADOW:effectiveShadow};
  const jevErrors = new Set<string>();
  const trading = await configuredJevTrading(jevEnv,mode,env.AUDIT_PATH,audit).catch(error=>{
    jevErrors.add("trading");
    log("warn","worker.jev_configuration_unavailable",{failure_kind:failureKind(error)});
    return undefined;
  });
  const review = await configuredJevPaperEntry(jevEnv,mode,env.AUDIT_PATH,audit).catch(error=>{
    jevErrors.add("paper");
    log("warn","worker.jev_paper_configuration_unavailable",{failure_kind:failureKind(error)});
    return undefined;
  });
  const entryDecision=mode==="paper" ? configuredEntryGate(process.env,audit) : undefined;
  const profiles = mode === "live" ? await executionProfiles(process.env) : {};
  const selection = mode === "live" ? selectedExecution(journal) : undefined;
  const selected = selection && Object.hasOwn(profiles,selection.profile_id) ? profiles[selection.profile_id] : undefined;
  if (selection && !selected) throw new Error("SELECTED_EXECUTION_PROFILE_UNAVAILABLE");
  const wallet = mode === "live" ? selected ? await loadExecutionProfile(selected,process.env,selection?.limits)
    : await configuredWallet(process.env) : undefined;
  const address = await wallet?.adapter.address();
  const previousMode = journal.find(event => event.stage === "execution_mode");
  const execution = {mode,chain:wallet?.config.chain ?? null,address:address ?? null};
  if ((previousMode && JSON.stringify(previousMode.detail) !== JSON.stringify(execution)) ||
      (mode === "live" && !previousMode && journal.length)) throw new Error("EXECUTION_JOURNAL_MISMATCH");
  if (!previousMode) await audit({stage:"execution_mode",status:"ok",gaps:[],detail:execution});
  const positions = new Positions();
  const registry=new Registry();
  await registry.reload();
  const settings=await initialSettings(process.env);
  const budgetPath=process.env.BUDGET_PATH || join(dirname(env.AUDIT_PATH),"budget.jsonl");
  const budget=new Budget(budgetPath);
  const revisions=new ConfigJournals(dirname(env.AUDIT_PATH),budgetPath);
  const legacyGrant = configuredOwnerGrant(process.env);
  const delegates = configuredDelegates(process.env);
  const ownerGrant = legacyGrant || delegates
    ? {permits:(grant:import("./control/owner-grant.js").GrantBinding|undefined)=>
      legacyGrant?.permits(grant) === true || delegates?.permits(grant) === true}
    : undefined;
  const plane=new ControlPlane(settings,registry,budget,audit,Date.now,wallet?.config.chain,grant=>ownerGrant?.permits(grant)===true);
  for (const event of journal) plane.replay(event);
  const cache = new ReconCache();
  const controls = new WorkerControls(new Inbox(env.CONTROL_INBOX_PATH ?? env.AUDIT_PATH + ".controls"),
    env.RISK_CONFIG_PATH, cache, audit, mode === "live", plane, revisions, sessionId, ownerGrant);
  for (const event of journal) controls.replay(event);
  if (wallet) await audit({stage:"worker_profile_loaded",status:"ok",gaps:[],detail:{
    selected:selection?.profile_id ?? null, request_id:selection?.request_id ?? null,
    chain:wallet.config.chain, settlement_mint:wallet.stable ?? null,
    signer_profile:selected?.signer_profile ?? wallet.config.mode, rpc_provider:selected?.rpc_provider ?? "deployment-configured",
    quote_provider:wallet.stable ? wallet.config.chain==="solana" ? "jupiter" : "0x" : null,
    configured_limits:selection?.limits ?? selected?.limits ?? effectiveLimits(wallet.config),
    effective_limits:effectiveLimits(wallet.config),
    available_profiles:Object.entries(profiles).map(([id,profile])=>publicProfile(id,profile)),
  }});
  await audit({stage:"worker_session_started",status:"ok",gaps:[],detail:{session_id:sessionId}});
  await controls.publishState();
  const enabled = () => controls.liveExecutionEnabled;
  const deployment = deploymentGate(env.AUDIT_PATH);
  const signer = wallet && createSigner(wallet.adapter,wallet.config,audit,journal,undefined,intent => intent.reduce_only ? controls.liveExitEnabled : enabled(), () => controls.signerState);
  if (wallet?.native && signer) {
    const native = wallet.native;
    const intent = transactionIntentSchema.parse({run_id:native.run_id,chain:"bitcoin",token_in:native.address,
      token_out:native.recipient,amount_in:native.satoshis,min_amount_out:native.satoshis,
      size_cents:native.size_cents,deadline_sec:native.deadline_sec,max_fee_native:wallet.config.max_fee_native,route:"native",reduce_only:false});
    await controls.drain(positions);
    const receipt = enabled() && !controls.paused && !deployment.paused() ? await signer.signAndSend(intent, () => !deployment.paused()) : await signer.reconcile(intent);
    log("info","bitcoin.transfer_reconciled",{run_id:intent.run_id,outcome:receipt?.status ?? "not_submitted"});
    if (receipt?.status !== "confirmed") process.exitCode = 1;
    return false;
  }
  const discovery = !collectorMarkPilot && env.ENABLE_DISCOVERY === "true" ? scopeSchema.parse(
    JSON.parse(await readFile(new URL("../config/default.json", import.meta.url), "utf8")).discovery_scope,
  ) : undefined;
  const targets = z.array(targetSchema).parse(JSON.parse(env.WATCHLIST) as unknown)
    .map(({ chain, token, pair }) => ({ chain, token: normalizeAddress(chain, token), pair: normalizeAddress(chain, pair) }));
  if (!controls.watched(targets).length && !targets.length && !discovery && !collectorMarkPilot) throw new Error("Configure a watchlist or enable discovery");
  const uniqueTargets = [...new Map(targets.map((target) => [targetKey(target), target])).values()];
  const equity = new Equity(env.INITIAL_EQUITY_CENTS);

  restoreTradingState(journal, positions, equity, cache);
  await audit({stage:"worker_replay",status:"ok",gaps:[],detail:{position_keys:positions.list().map(tradeKey).sort()}});
  const live = wallet && wallet.stable && signer
    ? createLiveExecution({...wallet, signer, audit, journal, positions, equity, enabled,entryAllowed: () => !deployment.paused(),exitAllowed: () => controls.liveExitEnabled,ownerAllowed: request=>controls.ownerExitAllowed(request),onClose:(chain,pnl)=>plane.noteClose(chain,pnl)}) : undefined;
  const abort = new AbortController();
  let shuttingDown = false;
  const shutdown = () => { shuttingDown = true; abort.abort(); };
  process.once("SIGINT",shutdown);
  process.once("SIGTERM",shutdown);
  log("info", "worker.started", { count: uniqueTargets.length });
  const options = {
    targets: uniqueTargets, watched: () => controls.watched(uniqueTargets), discovery, collectorMarkPilot,
    marks:collectorMarkPilot ? collectorMarks(process.env.RECON_FEED_URL ?? "http://127.0.0.1:8876") : dexScreenerMarks,
    intervalMs: env.LOOP_INTERVAL_MS,
    breakerFailures: env.BREAKER_FAILURES, breakerCooldownMs: env.BREAKER_COOLDOWN_MS,
    goPlusAccessToken: await secretText(process.env,"GOPLUS_ACCESS_TOKEN"),
    etherscanApiKey: await secretText(process.env,"ETHERSCAN_API_KEY"),
    social:{x:await secretText(process.env,"X_BEARER_TOKEN"),reddit:await secretText(process.env,"REDDIT_ACCESS_TOKEN"),
      subreddit:process.env.REDDIT_SUBREDDIT},
  };
  const providers=await reasoningProviders(settings,process.env);
  const router=new Router(providers,budget,Date.now,async detail=>{
    await audit({stage:"model_provider",status:detail.ok?"ok":"failed",gaps:[],detail});
  });
  const runtime=new ModeRuntime(plane,providerAgent(router,()=>settings,abort.signal),new StrategyEvidence(collectorMarkPilot ? undefined : process.env.STRATEGY_EVIDENCE_PATH || undefined));
  const shadow=mode==="paper" ? await configuredShadow(jevEnv,env.AUDIT_PATH,abort.signal).catch(error=>{
    jevErrors.add("shadow");
    log("warn","worker.jev_shadow_configuration_unavailable",{failure_kind:failureKind(error)});
    return undefined;
  }) : undefined;
  for (const revision of [...(tradingRevision || paperRevision || shadowRevision ? [] : [{id:null,config:null}]),
    ...[tradingRevision,paperRevision,shadowRevision].filter(row=>row!==undefined)]) {
    const failed = revision.id ? jevErrors.has(jevRevisionScope(revision.config)) : jevErrors.size>0;
    await audit({stage:"worker_jev_configuration",status:failed?"failed":"ok",
      gaps:failed?["jev_configuration_unavailable"]:[],
      detail:{request_id:revision.id,trading:effectiveJev,active:!!trading,paper_review:effectivePaper,
        paper_review_active:!!review,shadow:!!effectiveShadow,shadow_active:!!shadow,unavailable:[...jevErrors]}});
  }
  const momentumPositions=new MomentumPositions(journal,new StrategyEvidence(collectorMarkPilot ? undefined : process.env.STRATEGY_EVIDENCE_PATH || undefined));
  const readRiskSnapshot=()=>riskSnapshot(env.RISK_CONFIG_PATH,env.REQUIRE_RISK_CONFIG==="true",env.MAX_RISK_CONFIG_AGE_SEC*1000);
  const pipeline = {
    call: runtime.call, mode:runtime, audit, live, deployment, paperCosts, entryDecision, executionMode:mode, momentumPositions,
    jevBuy:trading?.buy ?? (effectiveJev ? async()=>undefined : undefined),
    paperEntryReview:effectivePaper ? ((entry,signal)=>
      runtime.usesTypedDecisions() ? review?.(entry,signal) ?? Promise.resolve(undefined) :
        Promise.resolve(undefined)) as PaperEntryReview : undefined,
    shadowCandidate:shadow ? (snapshot: Parameters<typeof shadow.observe>[0],outcome: Parameters<typeof shadow.observe>[1]) => {
      if (!runtime.usesTypedDecisions()) return;
      if (shadow.scope==="early_momentum") {
        if (!runtime.momentumConfig()) return;
        const position=positions.get(snapshot.identity);
        const selected=position?.run_id===snapshot.identity.run_id && position.strategy_id===earlyMomentumId;
        shadow.observe(snapshot,outcome==="filled" && !selected ? "skipped" : outcome,runtime.momentumEvidence(snapshot.identity));
      } else shadow.observe(snapshot,outcome);
    } : undefined,
    entriesBlocked: () => controls.paused,
    exitMode: env.PAPER_EXIT_MODE,
    equityMaxAgeMs: env.MAX_EQUITY_AGE_SEC * 1000,
    riskConfig:async()=> (await readRiskSnapshot()).config,
    riskSnapshot:live ? readRiskSnapshot : undefined,
    equity, positions, maxPositionBps: env.MAX_POSITION_BPS, maxOpenPositions: env.MAX_OPEN_POSITIONS,
  };
  const sellRequests=trading ? new JevExitRequests(trading.sell,
    ()=>runtime.allowsJevTrading() && !deployment.paused() && (!live || live.enabled())) : undefined;
  const runOwner = ownerWorker({pipeline, cache, marks:options.marks, controls, collectorMarkPilot, auditPath:env.AUDIT_PATH, signal:abort.signal,
    validateJev: async settings => {
      if (!settings) return null;
      if ("shadowEnabled" in settings) {
        if (settings.shadowEnabled && (mode!=="paper" || !process.env.DECISION_SHADOW)) return "jev_shadow_profile_unprovisioned";
        return null;
      }
      if ("paperReview" in settings) {
        if (!settings.paperReview) return null;
        if (mode!=="paper" || effectiveJev) return "jev_execution_profile_conflict";
      } else if (settings.executionMode!==mode || effectivePaper) return "jev_execution_profile_conflict";
      return await secretText(process.env,"AI_GATEWAY_API_KEY").catch(()=>undefined) ? null : "jev_credential_unprovisioned";
    },
    validateProfile: async change => {
      if (!wallet || wallet.config.chain !== "solana" || !Object.hasOwn(profiles,change.profile_id)) return "execution_profile_unavailable";
      try {
        const next = await loadExecutionProfile(profiles[change.profile_id]!,process.env,change.limits);
        if (next.config.chain !== wallet.config.chain || await next.adapter.address() !== address ||
            next.stable !== wallet.stable || next.stableDecimals !== wallet.stableDecimals || next.usdPerUnit !== wallet.usdPerUnit) {
          return "execution_profile_requires_separate_worker_ledger";
        }
        return null;
      } catch { return "execution_profile_invalid"; }
    }});
  overview = async () => {
    const risk = await pipeline.riskConfig();
    return {
      operatingMode: settings.mode.mode, chains: settings.chain.enabledChains,
      entriesPaused: controls.paused, liveArmed: controls.liveExecutionEnabled, signerState: controls.signerState,
      openPositions: positions.count, committedCents: positions.list().reduce((total, p) => total + p.cost_cents, 0),
      realizedCents: equity.availableCapital - equity.initialCents, equityCents: equity.markedCapitalCents,
      pendingReconciliation: live?.pendingCount?.() ?? 0, maxRiskPct: risk.max_risk_pct_per_trade,
      slippageBps: risk.max_slippage_bps, haltDrawdown: risk.halt_new_entries_dd,
      strategies: registry.list().filter(s => settings.strategies[s.id]?.enabled ?? strategyEnabledByDefault(s)).map(s => s.id),
      providersEnabled: Object.values(settings.providers).filter(Boolean).length,
    };
  };
  // Apply queued paper settings before Recon selects its first provider scope.
  if (mode === "paper") {
    await controls.drain(positions, runOwner);
    if (controls.restartRequested) abort.abort();
  }
  await audit({stage:"worker_lifecycle",status:"ok",gaps:[],detail:"running"});
  const watcher = watchPositions(positions, equity, audit, abort.signal, pipeline.call, env.MARK_REFRESH_MS, controls.exits, live, async () => (await pipeline.riskConfig()).max_slippage_bps, runtime, () => controls.safety.flattenRequested(), () => controls.exitsPaused,options.marks,momentumPositions,sellRequests,controls.ownerExits, request=>controls.ownerExitAllowed(request), () => controls.delegatedFlatten()).finally(() => abort.abort());
  const refresh = collectorMarkPilot ? Promise.resolve() : refreshRecon(options, pipeline, cache, abort.signal).finally(() => abort.abort());
  const loop = runLoop(options, pipeline, abort.signal, cache, controls, runOwner).finally(() => abort.abort());
  const results = await Promise.allSettled([loop, refresh, watcher]);
  process.off("SIGINT",shutdown);
  process.off("SIGTERM",shutdown);
  await shadow?.settled();
  await audit({stage:"worker_lifecycle",status:"ok",gaps:[],detail:"stopped"});
  for (const result of results) if (result.status === "rejected") throw result.reason;
  log("info", "worker.stopped");
  return controls.restartRequested && !shuttingDown;
}

await main().catch((error: unknown) => {
  log("error", "worker.failed", { failure_kind: failureKind(error) });
  process.exitCode = 1;
});
