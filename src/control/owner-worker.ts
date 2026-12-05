import { tradeKey, type Handoff } from "../../schemas/common.js";
import { evmNetworks, isEvmNetwork } from "../domain/networks.js";
import type { Rejections } from "./rejections.js";
import type { CandidateFeed } from "../market-data/candidate.js";
import { readJournal } from "../logging/logger.js";
import { marketMarkSchema, type MarketMarkProvider } from "../market-data/contract.js";
import { localAgent } from "../mode/local-agent.js";
import { CandidateError, SystemError } from "../orchestrator/errors.js";
import { runCandidate, type Pipeline } from "../orchestrator/pipeline.js";
import { managedPolicy } from "../strategies/early-momentum/monitor.js";
import { liquidationValue } from "../strategies/early-momentum/quotes.js";
import { ownerEvidence } from "./owner-status.js";
import type { RunOwnerCommand, WorkerControls } from "./worker.js";

export function ownerWorker(options: { pipeline: Pipeline; cache: Rejections; feed: Pick<CandidateFeed,"candidate">; marks: MarketMarkProvider;
  controls: WorkerControls; auditPath: string; signal: AbortSignal;
  validateJev?: (config:typeof import("./owner-contract.js").ownerInputs.configure_jev._output.config)=>Promise<string|null>;
  validateProfile?: (config: typeof import("./owner-contract.js").ownerInputs.apply_execution_profile._output.config) => Promise<string|null> }): RunOwnerCommand {
  const { pipeline, cache, marks, controls, auditPath, signal } = options;
  const { positions, audit } = pipeline;
  return async ({ id, actor, action, worker_session_id, grant }) => {
    const { live } = pipeline;
    const command = action.command;
    const coordinator = { request_id: id, actor, grant };
    const journal = await readJournal(auditPath, true);
    const existing = ownerEvidence(journal, coordinator);
    if (command.name === "manage_lifecycle") return controls.lifecycleGap(
      {id,actor,at:0,request:"",grant,action}, positions, () => live?.reconcile() ?? Promise.resolve(), () => live?.pendingCount?.() ?? 0);
    if (command.name === "cancel_intent") {
      const target = command.input.intent_request_id;
      const evidence = ownerEvidence(journal,{...coordinator,request_id:target});
      if ((evidence.intent && !(evidence.settled?.status === "failed" && !evidence.txHash)) || evidence.result) return "intent_already_executing_or_settled";
      return await controls.cancellable(target,coordinator,evidence.settled?.status === "failed" && !evidence.txHash) ? null : "intent_not_cancellable";
    }
    // A durable result can precede the control receipt at a crash boundary.
    if (existing.result || existing.intent || existing.exit) return null;
    if (command.name === "configure_jev") {
      if (!options.validateJev) return "jev_configuration_unavailable";
      if (controls.liveExecutionEnabled || live?.pendingCount?.()) return "disarm_and_reconcile_before_jev_reload";
      return options.validateJev(command.input.config);
    }
    if (command.name === "apply_execution_profile") {
      if (!options.validateProfile) return "execution_profiles_unconfigured";
      if (controls.liveExecutionEnabled || positions.count || live?.pendingCount?.()) return "profile_change_requires_disarmed_flat_settled_worker";
      return options.validateProfile(command.input.config);
    }
    if (command.name === "reconcile_transactions") {
      const pending_before = live?.pendingCount?.() ?? 0;
      await live?.reconcile();
      await audit({stage:"owner_reconcile",status:"ok",gaps:[],
        detail:{coordinator,pending_before,pending_after:live?.pendingCount?.() ?? 0}});
      return null;
    }
    if (command.name === "set_watch_target" || command.name === "remove_watch_target") return null;
    const liveMode = pipeline.executionMode === "live";
    if (liveMode && command.name !== "request_quote") {
      if (!live) return "owner_live_spot_not_configured";
      const chain = live.chain;
      if (chain !== "solana" && (!isEvmNetwork(chain) || !evmNetworks[chain].ownerSpot)) {
        return "owner_live_spot_unsupported_for_chain";
      }
    }
    try {
      if (command.name === "submit_entry_swap") {
        if (!controls.acceptsLiveSession(worker_session_id)) return "owner_entry_session_mismatch";
        const identity: Handoff = { ...command.input.target, run_id: "owner-" + id };
        if (cache.isRejected(identity)) return "cached_rug_fail";
        if (pipeline.mode && !pipeline.mode.chain.enabledChains.includes(identity.chain)) return "chain_disabled";
        const outcome = await runCandidate(await options.feed.candidate(identity,signal), {
          ...pipeline, call: localAgent, signal, entriesBlocked: () => controls.paused || !controls.ownerExitAllowed(coordinator), rejectRecon: target => cache.reject(target),
        }, undefined, { sizeCents: command.input.size_cents, coordinator });
        if (outcome !== "skipped" || live?.hasRequest?.(id)) return null;
        const skipped = (await readJournal(auditPath, true)).findLast(row =>
          row.stage === "pipeline" && row.identity && tradeKey(row.identity) === tradeKey(identity));
        return skipped?.gaps.at(-1) ?? "entry_rejected";
      }
      if (command.name === "request_quote") {
        const input = command.input;
        const position = input.side === "exit" ? findPosition(input.run_id!) : undefined;
        const target = input.side === "entry" ? input.target! : position!;
        const observed = Date.now();
        let quote: Record<string, unknown>;
        if (liveMode) {
          if (target.chain !== live?.chain || !live.quote) return "live_quote_unavailable";
          const risk = await pipeline.riskConfig?.();
          quote = { kind: "provider_quote", ...await live.quote(input.side === "entry"
            ? {token:input.target!.token,sizeCents:input.size_cents!} : {position:position!}, risk?.max_slippage_bps ?? 0) };
        } else if (position && managedPolicy(position.exit_policy)) {
          const preview = await pipeline.momentumPositions?.preview(position, observed);
          if (!preview || preview.expiresAt <= Date.now()) return "executable_sell_quote_unavailable";
          quote = { kind: "paper_liquidation_quote", quote:preview, proceeds_cents:liquidationValue(preview) };
        } else {
          const mark = marketMarkSchema.parse(await marks.mark(target, signal));
          if (Date.now() - observed >= 15_000) return "market_mark_stale";
          quote = { kind: "paper_indicative", ...mark, retrieved_at: observed };
        }
        await audit({ stage:"owner_quote", status:"ok", gaps:[], detail:{ coordinator, quote } });
        return null;
      }
      const position = findPosition(command.input.run_id);
      if (command.name === "partial_exit") {
        if (!live || !position.live_amount || position.chain !== live.chain) return "partial_exit_requires_live_position";
        const from = Date.now();
        const mark = marketMarkSchema.parse(await marks.mark(position,signal));
        const slip = (await pipeline.riskConfig?.())?.max_slippage_bps ?? 0;
        const closed = await live.exit(position,mark.price_usd,slip,"manual",
          () => !signal.aborted && Date.now()-from < 15000 && controls.ownerExitAllowed(coordinator),
          coordinator,command.input.amount_bps);
        return closed || live.hasRequest?.(id) ? null : "partial_exit_not_submitted";
      }
      const key = tradeKey(position);
      const existingExit = controls.ownerExits.get(key);
      if (existingExit && controls.ownerExitAllowed(existingExit)) return "position_close_already_requested";
      if (liveMode && (!position.live_amount || position.chain !== live?.chain)) return "live_position_required";
      await audit({ stage:"owner_exit_requested", status:"ok", gaps:[], position, detail:coordinator });
      if (positions.get(position)?.run_id === position.run_id) controls.ownerExits.set(key, coordinator);
      return null;
    } catch (error) {
      if (error instanceof SystemError && live?.hasRequest?.(id)) return null;
      if (error instanceof CandidateError) return error.message;
      // Provider/mark failures are not journal failures and must not stop the worker.
      if (command.name === "request_quote" && !(error instanceof SystemError)) return "quote_unavailable";
      throw error;
    }
  };
  function findPosition(id: string) {
    const matches = positions.list().filter(position => position.run_id === id);
    if (matches.length !== 1) throw new CandidateError("position_not_open_or_ambiguous");
    return matches[0]!;
  }
}
