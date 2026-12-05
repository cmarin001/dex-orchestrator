import { readWorkerView, workerViewReady } from "../state/worker-view.js";
import { engineOwnerActor } from "./delegates.js";
import type { GrantBinding, OwnerGrant } from "./owner-grant.js";
import { isFill, isClose } from "../logging/types.js";
import { randomUUID } from "node:crypto";
import { access } from "node:fs/promises";
import { z } from "zod";
import { normalizeAddress, tradeKey, targetSchema } from "../../schemas/common.js";
import { defaultRisk } from "../../schemas/risk-config.js";
import { equityCurveSchema } from "../../schemas/equity-curve.js";
import { chartPointSchema } from "../../schemas/live-view.js";
import { projectTradeHistory } from "../logging/projections/trade-history.js";
import { modeConfigSchema } from "../../schemas/mode-config.js";
import { readJournal } from "../logging/logger.js";
import type { JournalEvent } from "../logging/types.js";
import type { Position } from "../state/positions.js";
import { readRisk } from "../state/risk-config.js";
import { commandReceipt, commandSchema, ControlConflict, exitInput, Inbox, receiptInput, rejectInput, riskInput, toggle, liveExecutionInput, workerSession } from "./commands.js";
import { createPhase3Api } from "./phase3.js";
import { HarnessGrants } from "../harness/policy.js";
import { SafetyGate } from "./safety.js";
import { AmbiguousRun, chainQuery, chains, deskTradeQuery, deskTrades, entityEvents, entityId, funnel, performance, rangeQuery, tradePage, tradeQuery } from "./entity-reads.js";
import { executionAttribution, ownerAction, type OwnerCommandName } from "./owner-contract.js";
import { ownerEvidence } from "./owner-status.js";
import { targetKey, reconKey } from "../market-data/identity.js";
import { walletOverview } from "../dashboard-api/wallets.js";
import { join, dirname } from "node:path";

export const auditQuery = z.strictObject({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  since: z.iso.datetime({ offset: true }).optional(),
  cursor: z.coerce.number().int().nonnegative().optional(),
});
export const journalQuery = tradeQuery.pick({from:true,to:true,run_id:true,limit:true}).extend({limit:tradeQuery.shape.limit.removeDefault().optional()});
export const controlInputs = { "live-execution": liveExecutionInput, pause: toggle, resume: toggle, "exits/pause": toggle, "exits/resume": toggle, risk: riskInput, exit: exitInput, reject: rejectInput };
type Control = keyof typeof controlInputs;

function openPositions(events: JournalEvent[]) {
  const positions = new Map<string, { position: Position; opened: number; mark: z.infer<typeof chartPointSchema> | null }>();
  for (const e of events) {
    if (e.position && isFill(e.status)) positions.set(tradeKey(e.position),
      { position: e.position, opened: Date.parse(e.at), mark: null });
    if (e.position && isClose(e.status)) {
      if (e.remaining_position) {
        const previous = positions.get(tradeKey(e.position));
        positions.set(tradeKey(e.position),{position:e.remaining_position,opened:previous?.opened ?? Date.parse(e.at),mark:previous?.mark ?? null});
      } else positions.delete(tradeKey(e.position));
    }
    if (e.stage === "position_mark" && e.identity && e.status === "ok") {
      const p = positions.get(tradeKey(e.identity));
      const mark = chartPointSchema.safeParse(e.detail);
      if (p && mark.success) p.mark = mark.data;
    }
  }
  return [...positions.values()];
}

function positionItems(journal: JournalEvent[], now = Date.now()) {
  return openPositions(journal).map(({ position, opened, mark }) => ({
    ...position, size_usd: position.cost_cents / 100,
    size_tokens: position.cost_cents / 100 / position.entry_price_usd,
    age_sec: Math.max(0, Math.floor((now - (position.exit_policy?.entry_at ?? opened)) / 1000)),
    mark, unrealized_pnl_usd: mark ? (position.cost_cents / 100) * (mark.price / position.entry_price_usd - 1) : null,
  }));
}

function publications(events: JournalEvent[]) {
  return events.filter(e => e.stage === "equity-curve" && e.status === "ok").flatMap(e => {
    const parsed = equityCurveSchema.safeParse(e.detail);
    return parsed.success ? [parsed.data] : [];
  }).slice(-50).reverse();
}

function executionMode(journal: JournalEvent[]) {
  const event = journal.findLast(row => row.stage === "execution_mode");
  return z.object({mode:z.enum(["paper","live"])}).safeParse(event?.detail).data?.mode ?? "paper";
}

const cycleData = z.object({
  breaker_until: z.number().nullable().optional(),
  loop_interval_sec: z.number().positive().optional(),
  duration_ms: z.number().nonnegative().optional(),
});

function workerState(journal: JournalEvent[]) {
  const lifecycle = journal.filter(e => e.stage === "worker_lifecycle" && e.status === "ok");
  const cycle = journal.findLast(e => e.stage === "worker_cycle" && e.status === "ok");
  const last = lifecycle.at(-1);
  return { lifecycle, cycle, state: last?.detail === "running" || last?.detail === "stopped" ? last.detail : "unknown" };
}

function latencySummary(samples: number[]) {
  const sorted = samples.sort((a, b) => a - b);
  const percentile = (p: number) => sorted[Math.ceil(sorted.length * p) - 1] ?? null;
  return { p50: percentile(.5), p95: percentile(.95), p99: percentile(.99) };
}

export function createControl(options: { ownerGrant?: Pick<OwnerGrant,"permits">; auditPath: string; riskPath: string; inboxPath?: string;
  events?: () => Promise<JournalEvent[]>; workerView?: boolean; budgetPath?:string; deployHealth?: { version: string; intervalMs: number } }) {
  const events = options.events ?? (() => readJournal(options.auditPath, true));
  const inbox = new Inbox(options.inboxPath ?? options.auditPath + ".controls");
  const wallets = walletOverview(options.auditPath);
  const harnessGrants = new HarnessGrants(join(inbox.path, "harness-grants"));
  const safety = new SafetyGate(inbox.path);
  const risk = async () => (await readRisk(options.riskPath)) ?? { config: defaultRisk, as_of: null, actor: null };
  const phase3=createPhase3Api(events,inbox,options.budgetPath ?? process.env.BUDGET_PATH ?? join(dirname(options.auditPath),"budget.jsonl"));
  async function readableJournal() {
    if (!options.events) await access(options.auditPath);
    return events();
  }
  async function submit(type: Control, raw: unknown, actor: string, grant?: GrantBinding) {
    const { request_id = randomUUID(), ...body } = controlInputs[type].parse(raw);
    const session = type === "live-execution" && liveExecutionInput.parse(raw).enabled
      ? workerSession(await events()).id : undefined;
    const { command, created } = await inbox.submit(request_id, actor, JSON.stringify({type, body}), async () => {
      switch (type) {
        case "live-execution": return {type, enabled:liveExecutionInput.parse(raw).enabled};
        case "pause": return {type};
        case "resume":
        case "exits/pause":
        case "exits/resume": return {type};
        case "risk": return {type, config:riskInput.parse(raw).config};
        case "reject": {
          const {chain,token} = rejectInput.parse(raw);
          return {type, target:{chain,token}};
        }
        case "exit": {
          const id = exitInput.parse(raw);
          const matches = openPositions(await events()).filter(({position: p}) => id.run_id
            ? p.run_id === id.run_id
            : p.chain === id.chain && normalizeAddress(p.chain,p.token) === normalizeAddress(p.chain,id.token!));
          if (matches.length !== 1) throw new ControlConflict("Expected exactly one open position");
          const p = matches[0]!.position;
          if (!p.exit_policy) throw new ControlConflict("Position has no exit policy");
          const {run_id,chain,token,pair} = p;
          return {type, position:{run_id,chain,token,pair}};
        }
      }
    }, session, grant);
    return { receipt: await commandReceipt(command, events, created), created };
  }
  return {
    phase3,
    async ownerRuntime() {
      const journal = await events();
      const profile = journal.findLast(event=>event.stage==="worker_profile_loaded" && event.status==="ok");
      return {execution_mode:executionMode(journal), profile:profile?.detail ?? null, status:await this.status()};
    },
    wallets,
    async watchlist() {
      const journal = await events();
      const baseline = journal.findLastIndex(event => event.stage === "worker_cycle" && event.status === "ok" &&
        z.object({configured_watchlist:z.array(targetSchema)}).safeParse(event.detail).success);
      const recorded = z.object({configured_watchlist:z.array(targetSchema)}).safeParse(journal[baseline]?.detail);
      const defaultTargets = recorded.data?.configured_watchlist ??
        z.array(targetSchema).parse(JSON.parse(process.env.WATCHLIST ?? "[]"));
      const targets = new Map(defaultTargets.map(target => [reconKey(target), target]));
      const rejected = new Map<string, {chain:string;token:string}>();
      for (const [index, event] of journal.entries()) {
        if (event.stage !== "control" || event.status !== "ok") continue;
        const { action } = commandSchema.parse(event.detail);
        if (action.type === "reject") rejected.set(reconKey(action.target), action.target);
        if (action.type !== "owner" || index <= baseline) continue;
        const owner = action.command;
        if (owner.name === "set_watch_target") targets.set(reconKey(owner.input.target), owner.input.target);
        if (owner.name === "remove_watch_target") {
          const key = reconKey(owner.input.target);
          const current = targets.get(key);
          if (current && targetKey(current) === targetKey(owner.input.target)) targets.delete(key);
        }
      }
      return { items: [...targets.values()], rejected: [...rejected.values()] };
    },
    async submitOwner(name: OwnerCommandName, raw: unknown, actor: string, grant?: GrantBinding) {
      const owner = ownerAction.parse({ name, input: raw });
      const journal = await events();
      const session = owner.name === "submit_entry_swap" ? workerSession(journal).id : undefined;
      const { command, created } = await inbox.submit(owner.input.request_id, actor, JSON.stringify(owner),
        async () => ({type:"owner",command:owner}), session, grant);
      return commandReceipt(command, events, created);
    },
    async ownerExecution(raw: unknown, actor: string) {
      const { request_id } = receiptInput.parse(raw);
      const command = await inbox.find(request_id);
      if (!command || (command.actor !== actor && actor!==engineOwnerActor) || command.action.type !== "owner") return null;
      const journal = await events();
      const receipt = await commandReceipt(command, async () => journal);
      const evidence = ownerEvidence(journal, { request_id, actor:command.actor });
      const { result, intent, settled, exit, closedElsewhere, txHash } = evidence;
      if (command.action.command.name === "configure_jev" && receipt.state === "applied") {
        const applied = journal.findLast(event=>event.stage==="worker_jev_configuration" &&
          z.object({request_id:z.string()}).safeParse(event.detail).data?.request_id===request_id);
        return {request_id,actor,state:applied?.status==="ok" ? "applied" : applied ? "rejected" : "restart_pending",
          gaps:applied?.gaps ?? [],result:applied?.detail ?? null};
      }
      if (command.action.command.name === "apply_execution_profile" && receipt.state === "applied") {
        const loaded = journal.findLast(event=>event.stage==="worker_profile_loaded" &&
          z.object({request_id:z.string()}).safeParse(event.detail).data?.request_id===request_id);
        return {request_id,actor,state:loaded ? "profile_loaded" : "restart_pending",result:loaded?.detail ?? null,gaps:[]};
      }
      if (command.action.command.name === "manage_lifecycle") {
        const controlState = journal.findLast(event=>event.stage==="worker_control_state" &&
          z.object({request_id:z.string()}).safeParse(event.detail).data?.request_id===request_id);
        const children = journal.flatMap(event => {
          if (event.stage !== "live_intent") return [];
          const attribution = z.object({coordinator:executionAttribution}).safeParse(event.detail).data?.coordinator;
          if (!attribution || attribution.parent_request_id!==request_id) return [];
          const child = ownerEvidence(journal,attribution);
          return [{request_id:attribution.request_id,tx_hash:child.txHash,state:child.settled?.status ?? "pending_reconciliation"}];
        });
        return { ...receipt,result:controlState?.detail ?? null,children };
      }
      const state = settled?.remaining_position ? "partial_close" : settled?.status ?? (result?.stage === "owner_quote" ? "quoted" : result?.stage === "owner_reconcile" ? "reconciled" : result?.status) ??
        (intent ? "pending_reconciliation" : exit ? closedElsewhere ? "closed_elsewhere" : "awaiting_exit" : receipt.state);
      const broadcast = intent && txHash && journal.findLast(event=>event.stage==="wallet_broadcast" &&
        z.object({run_id:z.string(),tx_hash:z.string()}).safeParse(event.detail).data?.tx_hash===txHash);
      const outcome = ["live_fill","live_close","partial_close","paper_fill","paper_close","closed_elsewhere"].includes(state) ? "settled" :
        (settled?.gaps ?? receipt.gaps).includes("intent_cancelled") ? "canceled" :
        state === "pending_reconciliation" ? broadcast ? broadcast.status==="ok" ? "submitted" : "reconciliation_required" :
          txHash ? "reconciliation_required" : "queued" : state === "failed" ? "rejected" : state;
      return { request_id, actor:command.actor, command: command.action.command.name, state, outcome, tx_hash: txHash,
        gaps: settled?.gaps ?? result?.gaps ?? receipt.gaps,
        remaining_position: settled?.remaining_position ?? null,
        result: result?.detail ?? settled?.detail ?? null,
        position_run_id: result?.position?.run_id ?? settled?.position?.run_id ?? exit?.position?.run_id ?? null };
    },
    harnessGrants,
    safety,
    readEvents: events,
    async overview() {
      const view = await readWorkerView(options.auditPath);
      if (!workerViewReady(view) || !view.overview) throw new Error("WORKER_VIEW_UNAVAILABLE");
      return view;
    },
    async health() {
      if (options.workerView) {
        const view = await readWorkerView(options.auditPath);
        if (!workerViewReady(view)) throw new Error("WORKER_VIEW_UNAVAILABLE");
        return { status: "ok", ok: true, mode: view.mode, journal_readable: true,
          version: options.deployHealth?.version ?? view.revision, last_cycle_at: view.lastCycleAt,
          loop_interval_sec: view.intervalMs / 1000 };
      }
      const journal = await readableJournal();
      return { status: "ok", ok: true, mode: executionMode(journal), journal_readable: true,
        version: options.deployHealth?.version ?? null, last_cycle_at: workerState(journal).cycle?.at ?? null,
        loop_interval_sec: options.deployHealth ? options.deployHealth.intervalMs / 1000 : null };
    },
    async systemHealth() {
      const journal = await readableJournal();
      const { lifecycle, cycle, state } = workerState(journal);
      const now = Date.now();
      const starts = lifecycle.filter(e => e.detail === "running");
      const durations = journal.filter(e => e.stage === "worker_cycle" && e.status === "ok").slice(-50)
        .flatMap(e => {
          const duration = cycleData.safeParse(e.detail).data?.duration_ms;
          return duration === undefined ? [] : [duration];
        });
      return {
        as_of: new Date(now).toISOString(),
        worker: { state, last_cycle_at: cycle?.at ?? null,
          uptime_sec: state === "running" && starts.length ? Math.max(0, Math.floor((now - Date.parse(starts.at(-1)!.at)) / 1000)) : null,
          restarts: starts.length ? starts.length - 1 : null },
        cycle_latency_ms: latencySummary(durations),
        agent_latency: [],
        cache: { recon_hit_pct: null, response_hit_pct: null, dedup_count: null },
        journal: { readable: true, events_last_minute: journal.filter(e => {
          const at = Date.parse(e.at);
          return at >= now - 60_000 && at <= now;
        }).length },
        capabilities: [
          { method: "GET", path: "/api/v1/health", available: true, reason: null },
          { method: "GET", path: "/api/v1/status", available: true, reason: null },
          { method: "GET", path: "/api/v1/system/health", available: true, reason: null },
        ],
      };
    },
    async status() {
      const journal = await events();
      const { lifecycle, cycle, state } = workerState(journal);
      const marker = journal.findLast(e => e.stage === "control" && e.status === "ok" &&
        ["pause", "resume"].includes(commandSchema.parse(e.detail).action.type));
      const exitMarker = journal.findLast(event => {
        if (event.stage !== "control" || event.status !== "ok") return false;
        const { action } = commandSchema.parse(event.detail);
        return action.type === "exits/pause" || action.type === "exits/resume";
      });
      const mode = executionMode(journal);
      const session = workerSession(journal);
      const liveCommand = journal.findLast((e, index) => index > session.index && e.stage === "control" && e.status === "ok" &&
        commandSchema.parse(e.detail).action.type === "live-execution");
      const liveControl = liveCommand ? commandSchema.parse(liveCommand.detail) : undefined;
      const liveAction = liveControl?.action;
      const armApplies = (session.index < 0 || (session.id !== undefined && liveControl?.worker_session_id === session.id)) &&
        (!liveControl?.grant || options.ownerGrant?.permits(liveControl.grant) === true);
      const equity = publications(journal)[0];
      const worker = lifecycle.at(-1);
      const detail = worker && cycle && worker.at > cycle.at ? undefined : cycleData.safeParse(cycle?.detail).data;
      const positions = openPositions(journal);
      const day = new Date().toISOString().slice(0, 10);
      const dailyPnl = projectTradeHistory(journal)
        .filter(row => new Date(row.exit_at).toISOString().slice(0, 10) === day)
        .reduce((cents, row) => cents + Math.round(row.pnl_usd * 100), 0);
      const lastMode = journal.findLast(row => {
        if (row.stage !== "control" || row.status !== "ok") return false;
        const action = commandSchema.parse(row.detail).action;
        return action.type === "phase3" && action.command.type === "mode";
      });
      const modeAction = lastMode ? commandSchema.parse(lastMode.detail).action : undefined;
      const operatingMode = modeAction?.type === "phase3" && modeAction.command.type === "mode"
        ? modeAction.command.config.mode : modeConfigSchema.parse({mode: process.env.OPERATING_MODE || undefined}).mode;
      const runtimeSchema = z.object({session_id:z.string(),signer_state:z.enum(["normal","reduce_only","disarmed"]),
        entries_paused:z.boolean(),exits_paused:z.boolean(),live_execution_enabled:z.boolean(),breaker_tripped:z.boolean(),
        stops:z.array(z.string())});
      const runtime = runtimeSchema.safeParse(journal.findLast((row,index)=>index>session.index &&
        (row.stage==="worker_control_state" || row.stage==="worker_lifecycle"))?.detail).data;
      const independentSafety = safety.state();
      const signer_state = independentSafety === "disarmed" || runtime?.signer_state === "disarmed" ? "disarmed" :
        independentSafety === "reduce_only" || runtime?.signer_state === "reduce_only" ? "reduce_only" : "normal";
      return { signer_state, loop_state: state, last_cycle_at: cycle?.at ?? null,
        exits_paused: runtime?.exits_paused ?? (!!exitMarker && commandSchema.parse(exitMarker.detail).action.type === "exits/pause"),
        operating_mode: operatingMode, cycle_duration_ms: detail?.duration_ms ?? null,
        loop_interval_sec: detail?.loop_interval_sec ?? (options.deployHealth ? options.deployHealth.intervalMs / 1000 : null),
        exposure_usd: positions.reduce((sum, row) => sum + row.position.cost_cents, 0) / 100,
        daily_pnl_usd: dailyPnl / 100,
        breaker_open: runtime?.breaker_tripped === true || (detail?.breaker_until ?? 0) > Date.now(),
        delegated_stops: runtime?.stops ?? [],
        breaker_until: detail?.breaker_until ?? null,
        entries_paused: signer_state !== "normal" || (runtime?.entries_paused ?? (!!marker && commandSchema.parse(marker.detail).action.type === "pause")),
        execution_mode: mode,
        live_execution_enabled: signer_state === "normal" && mode === "live" && armApplies && (runtime?.live_execution_enabled ?? (liveAction?.type === "live-execution" && liveAction.enabled === true)),
        open_positions: positions.length, current_equity: equity?.equity_usd ?? null,
        drawdown_pct: equity?.drawdown_pct ?? null };
    },
    async positions() {
      return { items: positionItems(await events()) };
    },
    async position(raw: unknown) {
      const { id } = entityId.parse(raw);
      const journal = await events();
      const matches = positionItems(journal).filter(row => row.run_id === id);
      if (matches.length > 1) throw new AmbiguousRun("Run ID matches multiple entities");
      if (matches.length === 0) return null;
      const position = matches[0]!;
      return { ...position, exit_policy: position.exit_policy ?? null, events: entityEvents(journal, position) };
    },
    async journal(raw: unknown) {
      const {run_id,from,to,limit} = journalQuery.parse(raw);
      const items = (await events()).filter(event => (!run_id || event.identity?.run_id === run_id) &&
        (!from || event.at.slice(0,10) >= from) && (!to || event.at.slice(0,10) <= to));
      return {items:(run_id && limit === undefined ? items : items.slice(-(limit ?? 50))).reverse()};
    },
    async equitySummary() {
      const journal = await events();
      const event = journal.findLast(row=>row.stage === "equity-curve" && row.status === "ok");
      const last = equityCurveSchema.safeParse(event?.detail).data;
      const open = openPositions(journal);
      return {
        current_equity:last ? Math.round(last.equity_usd * 100) : null,
        realized_cents:projectTradeHistory(journal).reduce((sum,row)=>sum + Math.round(row.pnl_usd * 100),0),
        open_positions:open.length,
        committed_cents:open.reduce((sum,row)=>sum + row.position.cost_cents,0),
      };
    },
    async legacyTrades(raw: unknown) {
      return tradePage(projectTradeHistory(await events()), tradeQuery.parse(raw));
    },
    async trades(raw: unknown) {
      const query = deskTradeQuery.parse(raw);
      const rows = deskTrades(await events()).filter(row =>
        (!query.run_id || row.run_id === query.run_id) && (!query.strategy_id || row.strategy_id === query.strategy_id));
      return tradePage(rows, query, row => Buffer.from(JSON.stringify([row.exit_at, tradeKey(row)])).toString("base64url"));
    },
    async trade(raw: unknown) {
      const { id } = entityId.parse(raw);
      const journal = await events();
      const matches = deskTrades(journal).filter(row => row.run_id === id);
      if (matches.length > 1) throw new AmbiguousRun("Run ID matches multiple entities");
      if (matches.length === 0) return null;
      const trade = matches[0]!;
      return { ...trade, events: entityEvents(journal, trade) };
    },
    async performance(raw: unknown) {
      const query = rangeQuery.parse(raw);
      const journal = await events();
      return performance(journal, positionItems(journal), query);
    },
    async funnel(raw: unknown) {
      const query = rangeQuery.parse(raw);
      return funnel(await events(), query);
    },
    async chains(raw: unknown) {
      const query = chainQuery.parse(raw);
      const journal = await events();
      return chains(journal, positionItems(journal), await phase3.chainConfig(journal), query);
    },
    async equity() {
      const history = publications(await events());
      return { latest: history[0] ?? null, history };
    },
    async audit(input: unknown) {
      const {limit, since, cursor} = auditQuery.parse(input);
      const journal = await events();
      const items = [];
      let index = Math.min(cursor ?? journal.length, journal.length) - 1;
      for (; index >= 0 && items.length < limit; index--) {
        const e = journal[index]!;
        if (!since || Date.parse(e.at) >= Date.parse(since)) items.push(e);
      }
      return { items, next_cursor: index >= 0 ? index + 1 : null };
    },
    async candidates() {
      const journal = await events();
      const scan = journal.findLast(e => e.stage === "scanner_batch");
      const cycle = journal.findLast(e => e.stage === "worker_cycle");
      return { scanner: scan?.detail ?? null, watched: (cycle?.detail as { watched?: unknown })?.watched ?? [] };
    },
    risk,
    submitCommand: submit,
    async submit(type: Control, raw: unknown, actor: string, grant?: GrantBinding) {
      return (await submit(type, raw, actor, grant)).receipt;
    },
    async receipt(raw: unknown, actor: string) {
      const { request_id } = receiptInput.parse(raw);
      const command = await inbox.find(request_id);
      return command && (command.actor === actor || actor===engineOwnerActor) ? commandReceipt(command, events) : null;
    },
  };
}
export type ControlService = ReturnType<typeof createControl>;
