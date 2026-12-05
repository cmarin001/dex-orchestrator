import { engineOwnerActor } from "./delegates.js";
import { ownerActor, type OwnerGrant, type GrantBinding } from "./owner-grant.js";
import { isClose } from "../logging/types.js";
import { z } from "zod";
import { executionAttribution, type ExecutionAttribution } from "./owner-contract.js";
import { reconKey, targetKey } from "../market-data/identity.js";
import { handoff, tradeKey, type Target } from "../../schemas/common.js";
import type { Rejections } from "./rejections.js";
import type { Audit } from "../logging/logger.js";
import type { JournalEvent } from "../logging/types.js";
import type { Positions } from "../state/positions.js";
import { appendRisk, readRisk } from "../state/risk-config.js";
import { commandSchema, type Command, Inbox } from "./commands.js";
import type { ControlPlane } from "./plane.js";
import { SafetyGate } from "./safety.js";
import { transition } from "../mode/switch.js";
import type { ConfigJournals } from "./config-journals.js";

function commandGap(action: Command["action"], positions: Positions, liveConfigured: boolean, plane?: ControlPlane) {
  if (action.type === "phase3") return plane ? plane.validate(action.command) : "control_plane_unconfigured";
  if (action.type === "exit") {
    const position = positions.get(action.position);
    if (!position?.exit_policy || tradeKey(position) !== tradeKey(action.position)) {
      return "position_closed_or_ineligible";
    }
  }
  if (action.type === "live-execution" && action.enabled && !liveConfigured) return "live_execution_not_configured";
  return null;
}

const releaseOf: Record<string,string> = {
  recover_emergency:"emergency_stop",recover_flatten:"flatten",rearm_signer:"disarm_signer",reset_breaker:"trip_breaker",
};
type OwnerCommand = Command & { action: Extract<Command["action"], { type: "owner" }> };
export type RunOwnerCommand = (command: OwnerCommand) => Promise<string | null>;

export class WorkerControls {
  readonly ownerExits = new Map<string, ExecutionAttribution>();
  private readonly watchChanges: { target: Target; watched: boolean }[] = [];
  watched(initial: readonly Target[]) {
    const list = new Map(initial.map(target => [reconKey(target), target]));
    for (const { target, watched } of this.watchChanges) {
      const key = reconKey(target);
      const current = list.get(key);
      if (watched) list.set(key, target);
      else if (current && targetKey(current) === targetKey(target)) list.delete(key);
    }
    return [...list.values()];
  }
  private readonly stops = new Map<string, ExecutionAttribution>();
  private readonly cancelled = new Set<string>();
  private readonly delegatedPauses = new Set<string>();
  private readonly delegatedExitPauses = new Set<string>();
  private armedGrant?: GrantBinding;
  restartRequested = false;
  private independentLiveLock = false;
  private entriesPaused = false;
  permits(grant: GrantBinding | undefined) { return this.ownerGrant?.permits(grant) === true; }
  ownerExitAllowed(request: ExecutionAttribution) { return (request.actor === engineOwnerActor && !request.grant || this.permits(request.grant)) &&
      !this.cancelled.has(request.request_id) && !this.inbox.cancellationRequested(request.request_id,request.grant,request.actor);
   }
  delegatedFlatten() {
    const request = this.stops.get("flatten");
    return request && this.ownerExitAllowed(request) && this.safety.state() !== "disarmed" &&
      !this.stops.has("disarm_signer") ? request : undefined;
  }
  get signerState() {
    if (this.safety.state() === "disarmed" || this.stops.has("disarm_signer")) return "disarmed";
    return this.safety.state() === "reduce_only" || this.stops.has("flatten") ||
      this.stops.has("emergency_stop") ? "reduce_only" : "normal";
  }
  get breakerTripped() { return this.stops.has("trip_breaker"); }
  get stopActions() { return [...this.stops.keys()]; }
  async lifecycleGap(command: OwnerCommand, positions: Positions, reconcile?: () => Promise<void>, pending?: () => number) {
    const value = command.action.command;
    if (value.name !== "manage_lifecycle") return null;
    const name = value.input.action;
    const stop = releaseOf[name];
    if (stop && command.actor !== engineOwnerActor && this.stops.get(stop)?.actor !== engineOwnerActor && this.stops.get(stop)?.grant?.environment !== command.grant?.environment) return "stop_not_owned_by_grant";
    if (stop || name === "reconcile_resume") {
      if (this.safety.state() !== "normal") return "independent_owner_lockout";
      await reconcile?.();
      if (command.actor !== engineOwnerActor && !this.permits(command.grant)) return "owner_grant_inactive";
      if (pending?.()) return "unsettled_live_intents";
      if (name === "recover_flatten" && positions.count) return "positions_still_open";
    }
    if (!stop && name !== "reconcile_resume" && this.stops.has(name) && command.actor !== engineOwnerActor && this.stops.get(name)?.actor !== engineOwnerActor &&
        this.stops.get(name)?.grant?.environment !== command.grant?.environment) return "stop_not_owned_by_grant";
    return null;
  }

  private discretionaryExitsPaused = false;
  acceptsLiveSession(id: string | undefined) {
    return !this.liveConfigured || (this.sessionId !== undefined && this.sessionId === id);
  }
  get exitsPaused() { return this.discretionaryExitsPaused || this.delegatedExitPauses.size > 0; }
  readonly safety: SafetyGate;
  get paused() { return this.entriesPaused || this.delegatedPauses.size > 0 || this.breakerTripped || this.signerState !== "normal"; }
  private liveEnabled = false;
  get liveExecutionEnabled() { return this.liveConfigured && this.liveEnabled && !this.independentLiveLock && !this.paused && (!this.armedGrant || this.permits(this.armedGrant)); }
  get liveExitEnabled() { return this.liveConfigured && this.signerState !== "disarmed"; }
  readonly exits = new Set<string>();
  private readonly completed = new Set<string>();
  constructor(private inbox: Inbox, private riskPath: string, private cache: Rejections, private audit: Audit,
    private readonly liveConfigured = false, private readonly plane?:ControlPlane, private readonly revisions?:ConfigJournals,
    private readonly sessionId?:string, private readonly ownerGrant?:Pick<OwnerGrant,"permits">) { this.safety = new SafetyGate(inbox.path); }
  private apply(command: Command) {
    const action = command.action;
    if (action.type === "owner") {
      const { command: owner } = action;
      if (owner.name === "apply_execution_profile" || owner.name === "configure_jev") this.restartRequested = true;
      if (owner.name === "cancel_intent") this.cancelled.add(owner.input.intent_request_id);
      if (owner.name === "manage_lifecycle") {
        const name = owner.input.action;
        const released = releaseOf[name];
        if (released) this.stops.delete(released);
        else if (name === "reconcile_resume") {
          if (command.grant) this.delegatedPauses.delete(command.grant.environment);
          else if (command.actor === engineOwnerActor) { this.entriesPaused = false; this.delegatedPauses.clear(); }
        }
        else this.stops.set(name,{request_id:command.id,actor:command.actor,grant:command.grant});
        // Clearing a full disarm still requires an explicit session arm command.
        if (name === "disarm_signer") this.liveEnabled = false;
      }
      if (owner.name === "set_watch_target" || owner.name === "remove_watch_target") {
        this.watchChanges.push({
          target: owner.input.target, watched: owner.name === "set_watch_target",
        });
      }
    }
    if (action.type === "phase3") this.plane?.apply(action.command, command.id, command.grant);
    if (action.type === "live-execution") {
      if (!command.grant) this.independentLiveLock = command.actor !== engineOwnerActor && !action.enabled;
      this.liveEnabled = action.enabled;
      this.armedGrant = command.grant;
    }
    if (action.type === "pause" || action.type === "resume") {
      if (command.grant) {
        if (action.type === "pause") this.delegatedPauses.add(command.grant.environment);
        else this.delegatedPauses.delete(command.grant.environment);
      } else this.entriesPaused = action.type === "pause";
    }
    if (action.type === "exits/pause" || action.type === "exits/resume") {
      if (command.grant) {
        if (action.type === "exits/pause") this.delegatedExitPauses.add(command.grant.environment);
        else this.delegatedExitPauses.delete(command.grant.environment);
      } else this.discretionaryExitsPaused = action.type === "exits/pause";
    }
    if (action.type === "reject") this.cache.reject(action.target);
    if (action.type === "exit") {
      if (command.grant) this.ownerExits.set(tradeKey(action.position),{request_id:command.id,actor:command.actor,grant:command.grant});
      else this.exits.add(tradeKey(action.position));
    }
  }
  replay(event: JournalEvent) {
    if (event.stage === "owner_exit_requested" && event.position) {
      this.ownerExits.set(tradeKey(event.position), executionAttribution.parse(event.detail));
    }
    if (isClose(event.status) && event.position) {
      this.exits.delete(tradeKey(event.position));
      this.ownerExits.delete(tradeKey(event.position));
    }
    if (event.stage === "live_intent") {
      const detail = z.object({ coordinator: executionAttribution, position: z.object(handoff) }).safeParse(event.detail);
      if (detail.success) {
        const key = tradeKey(detail.data.position);
        if (detail.data.coordinator.request_id === this.ownerExits.get(key)?.request_id) this.ownerExits.delete(key);
      }
    }
    if (event.stage !== "control") return;
    const command = commandSchema.parse(event.detail);
    this.completed.add(command.id);
    if (event.status === "ok" && command.action.type === "live-execution" && !command.grant) {
      this.independentLiveLock = command.actor !== engineOwnerActor && !command.action.enabled;
    }
    if (event.status === "ok" && command.action.type !== "phase3" && command.action.type !== "live-execution" &&
        !(command.action.type === "owner" && ["apply_execution_profile","configure_jev"].includes(command.action.command.name))) {
      this.apply(command);
    }
  }
  async publishState(request_id?:string, actor?:string) {
    if (!this.ownerGrant && actor!==engineOwnerActor) return;
    await this.audit({stage:"worker_control_state",status:"ok",gaps:[],
      detail:{request_id,session_id:this.sessionId,entries_paused:this.paused,
        exits_paused:this.exitsPaused,live_execution_enabled:this.liveExecutionEnabled,signer_state:this.signerState,
        breaker_tripped:this.breakerTripped,stops:this.stopActions}});
  }
  async cancellable(id: string, request: ExecutionAttribution, withheld = false) {
    const target = await this.inbox.find(id);
    if (!target || target.actor !== request.actor || target.grant?.id !== request.grant?.id ||
        target.action.type !== "owner" || !["submit_entry_swap","submit_exit_swap","close_position","partial_exit"].includes(target.action.command.name)) return false;
    return withheld || !this.completed.has(id) || [...this.ownerExits.values()].some(value=>value.request_id===id);
  }
  async drain(positions: Positions, runOwner?: RunOwnerCommand) {
    await this.plane?.expire();
    const pending = await this.inbox.pending();
    const cancellation = (command:Command) => command.action.type === "owner" && command.action.command.name === "cancel_intent";
    for (const cmd of [...pending.filter(cancellation), ...pending.filter(command => !cancellation(command))]) {
      if (!this.completed.has(cmd.id)) {
        const a = cmd.action;
        const staleArm = a.type === "live-execution" && a.enabled &&
          this.sessionId !== undefined && cmd.worker_session_id !== this.sessionId;
        const delegated = !!cmd.grant || cmd.actor === ownerActor || cmd.actor.startsWith("delegate:") || (a.type === "owner" && cmd.actor !== engineOwnerActor);
        let gap = delegated && !this.permits(cmd.grant) ? "owner_grant_inactive" :
          this.cancelled.has(cmd.id) ? "intent_cancelled" : commandGap(a, positions, this.liveConfigured, this.plane) ??
          (staleArm ? "live_arming_session_mismatch" : null);
        if (!gap && cmd.grant && a.type === "live-execution" && a.enabled &&
            (this.independentLiveLock || this.signerState !== "normal")) gap = "signer_or_owner_lockout";
        if (!gap && a.type === "owner" && a.command.name !== "set_watch_target" && a.command.name !== "remove_watch_target") {
          gap = runOwner ? await runOwner({ ...cmd, action: a }) : "owner_execution_unavailable";
        }
        if (!gap && a.type === "risk") {
          const revision = {config:a.config, actor:cmd.actor, as_of:cmd.at};
          const current = await readRisk(this.riskPath);
          if (!current || current.as_of !== cmd.at || current.actor !== cmd.actor ||
              JSON.stringify(current.config) !== JSON.stringify(a.config)) await appendRisk(this.riskPath,revision);
        }
        if (!gap && cmd.grant && !this.permits(cmd.grant)) gap = "owner_grant_inactive";
        if (!gap && a.type === "phase3" && this.plane) {
          if (a.command.type === "reload") await this.plane.registry.reload();
          const change = transition(this.plane.settings,a.command);
          await this.revisions?.record(cmd,change);
          if (change) await this.audit({stage:"mode_switch",status:"ok",gaps:[],detail:{...change,actor:cmd.actor,as_of:cmd.at}});
        }
        await this.audit({stage:"control",status:gap?"failed":"ok",detail:cmd,gaps:gap?[gap]:[]});
        if (!gap) {
          this.apply(cmd);
          await this.publishState(cmd.id,cmd.actor);
        }
        this.completed.add(cmd.id);
      }
      await this.inbox.finish(cmd.id);
      if (this.restartRequested) break;
    }
  }
}
