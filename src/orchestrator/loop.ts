import { scanner } from "../agents/scanner.js";
import { targetKey } from "../market-data/identity.js";
import type { ScannerRow } from "../../schemas/scanner.js";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { ProviderError } from "../providers/types.js";
import type { CandidateFeed, Merged } from "../market-data/candidate.js";
import type { Rejections } from "../control/rejections.js";
import { chainSchema, type Target } from "../../schemas/common.js";
import { elapsed, failureKind, log, startTimer, withLogContext } from "../logging/operational.js";
import { CandidateError, SystemError } from "./errors.js";
import { runCandidate, scannerLimits } from "./pipeline.js";
import type { Pipeline } from "./pipeline.js";
import type { RunOwnerCommand, WorkerControls } from "../control/worker.js";

export interface LoopOptions {
  targets: readonly Target[];
  watched?: () => readonly Target[];
  intervalMs: number;
  breakerFailures: number;
  breakerCooldownMs: number;
  discover?: boolean;
  feed: CandidateFeed;
}

export async function runLoop(
  options: LoopOptions,
  pipeline: Pipeline,
  signal: AbortSignal,
  cache: Rejections,
  controls?: WorkerControls,
  runOwner?: RunOwnerCommand,
): Promise<void> {
  const seen = new Map<string, number>();
  let failures = 0;
  log("info", "loop.started", { count: options.targets.length });
  while (!signal.aborted) {
    const cycleStarted = startTimer();
    const started = Date.now();
    let delay = options.intervalMs;
    let breakerUntil: number | null = null;
    await pipeline.deployment?.acknowledge();
    await controls?.drain(pipeline.positions, runOwner);
    if (controls?.restartRequested) return;
    await pipeline.mode?.beginCycle(started);
    await pipeline.live?.reconcile();
    const watched = options.watched?.() ?? options.targets;
    const chains = chainSchema.options.filter(chain => pipeline.mode ? pipeline.mode.chain.enabledChains.includes(chain) : watched.some(row=>row.chain===chain));
    const run_id = randomUUID();
    const batches = await Promise.all(chains.map(async chain=>{
      let discovered: readonly Target[] = [];
      if (options.discover) {
        try {
          discovered = await options.feed.discover(chain,signal);
          await pipeline.audit({stage:"collector_discovery",status:"ok",gaps:[],detail:{chain,count:discovered.length}});
        } catch (error) {
          if (!(error instanceof CandidateError)) throw error;
          await pipeline.audit({stage:"collector_ingest",status:"skipped",gaps:[error.message],detail:{chain}});
        }
      }
      const selected = new Map<string,Target>();
      for (const target of [...watched.filter(target=>target.chain===chain),...discovered]) selected.set(targetKey(target),target);
      const outcomes: Merged[] = [];
      // Keep independent chains concurrent and bound per-chain requests.
      for (const target of [...selected.values()].slice(0,24)) {
        if (signal.aborted) break;
        if (cache.isRejected(target)) continue;
        const identity = {...target,run_id};
        try {
          const snapshot = await options.feed.candidate(identity,signal);
          pipeline.mode?.observe(snapshot);
          outcomes.push(snapshot);
        } catch (error) {
          if (!(error instanceof CandidateError)) throw error;
          await pipeline.audit({identity,stage:"collector_ingest",status:"skipped",gaps:[error.message]});
        }
      }
      return outcomes;
    }));
    const snapshots = new Map(batches.flat().map(snapshot=>[targetKey(snapshot.identity),snapshot]));
    const targets = [...snapshots.values()].map(snapshot=>snapshot.identity);
    let ranking: Map<string, ScannerRow> | undefined;
    for (const [token, until] of seen) if (until <= started) seen.delete(token);
    const feed = [...snapshots.values()].flatMap((snapshot) => {
      if (
        !snapshot.feed_entry ||
        snapshot.stale ||
        cache.isRejected(snapshot.identity) ||
        pipeline.positions.get(snapshot.identity)
      )
        return [];
      const { as_of, social_score, ...item } = snapshot.feed_entry;
      return [item];
    });
    let rankingError: unknown;
    if (feed[0] && !pipeline.deployment?.paused()) {
      try {
        const rows = await scanner(
          pipeline.call,
          { ...feed[0], run_id },
          { run_id, feed, seen: [...seen.keys()], config: scannerLimits },
        );
        ranking = new Map(rows.map((row) => [targetKey(row), row]));
        pipeline.mode?.rankChains(rows);
        if (controls) await pipeline.audit({stage:"scanner_batch",status:"ok",gaps:[],detail:rows});
      } catch (error) {
        rankingError = error;
      }
    }
    const rank = (target: Target) => {
      const row = ranking?.get(targetKey(target));
      return row && !row.skipped ? row.rank_score : Infinity;
    };
    targets.sort((a, b) => rank(a) - rank(b));
    for (const target of targets) {
      if (signal.aborted) break;
      const identity = { ...target, run_id };
      const fields = { run_id: identity.run_id, chain: identity.chain };
      const candidateStarted = startTimer();
      const merged = snapshots.get(targetKey(identity));
      let baseline:"filled"|"skipped"|"unavailable"="unavailable";
      try {
        await withLogContext(fields, async () => {
          if (cache.isRejected(target)) {
            await pipeline.audit({ identity, stage: "pipeline", status: "skipped", gaps: ["cached_rug_fail"] });
            log("info", "pipeline.skipped", { reason: "cached_rug_fail" });
            baseline="skipped";
            return;
          }
          if (!merged) return;
          await pipeline.audit({
            identity,
            stage: "merge",
            status: merged.stale ? "skipped" : "ok",
            gaps: merged.gaps,
            detail: { expires_at: merged.expires_at, evidence_age: merged.evidence_age },
          });
          if (rankingError && !merged.stale) throw rankingError;
          const row = ranking?.get(targetKey(identity));
          if (controls?.paused || pipeline.deployment?.paused()) return;
          const outcome = await runCandidate(
            merged,
            { ...pipeline, signal, rejectRecon: (target) => cache.reject(target) },
            row,
          );
          baseline=outcome==="skipped"?"skipped":"filled";
          if (row && !row.skipped && (!pipeline.mode || outcome !== "skipped")) seen.set(target.token, Date.now() + scannerLimits.dedup_window_sec * 1000);
          log("info", "candidate.completed", { outcome, duration_ms: elapsed(candidateStarted) });
        });
        failures = 0;
      } catch (error) {
        if (signal.aborted && error instanceof ProviderError && error.kind==="cancelled") break;
        log(error instanceof CandidateError ? "warn" : "error", "candidate.failed", {
          ...fields,
          failure_kind: failureKind(error),
          duration_ms: elapsed(candidateStarted),
        });
        if (!(error instanceof CandidateError || error instanceof SystemError)) throw error;
        await pipeline.audit({
          identity,
          stage: "pipeline",
          status: "failed",
          gaps: [error instanceof CandidateError ? error.message : error.name],
          detail: error.message,
        });
        if (error instanceof CandidateError) continue;
        failures += 1;
        if (failures >= options.breakerFailures) {
          log("warn", "loop.breaker_open", { ...fields, count: failures, cooldown_ms: options.breakerCooldownMs });
          await pipeline.audit({
            stage: "breaker",
            status: "failed",
            gaps: ["breaker_open"],
            detail: { cooldown_ms: options.breakerCooldownMs, failures },
          });
          delay = Math.max(delay, Date.now() - started + options.breakerCooldownMs);
          breakerUntil = Date.now() + options.breakerCooldownMs;
          break;
        }
      } finally {
        if (merged) pipeline.shadowCandidate?.(merged,baseline);
      }
    }
    if (controls) await pipeline.audit({stage:"worker_cycle",status:"ok",gaps:[],
      detail:{signer_state:controls.signerState,delegated_stops:controls.stopActions,entries_paused:controls.paused,watched:targets,configured_watchlist:options.watched?.(),breaker_until:breakerUntil,loop_interval_sec:options.intervalMs / 1000,duration_ms:elapsed(cycleStarted)}});
    log("debug", "loop.cycle", { count: targets.length, duration_ms: elapsed(cycleStarted) });
    await sleep(Math.max(0, delay - (Date.now() - started)), undefined, { signal }).catch((error: unknown) => {
      if (!signal.aborted) throw error;
    });
  }
  log("info", "loop.stopped");
}
