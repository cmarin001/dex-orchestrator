import { isClose } from "../logging/types.js";
import { z } from "zod";
import { executionAttribution, type ExecutionAttribution } from "./owner-contract.js";
import { reconKey, targetKey } from "../cache/merge.js";
import { handoff, tradeKey, type Target } from "../../schemas/common.js";
import type { ReconStore } from "../cache/contract.js";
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
  private entriesPaused = false;
  private discretionaryExitsPaused = false;
  acceptsLiveSession(id: string | undefined) {
    return !this.liveConfigured || (this.sessionId !== undefined && this.sessionId === id);
  }
  get exitsPaused() { return this.discretionaryExitsPaused; }
  readonly safety: SafetyGate;
  get paused() { return this.entriesPaused || this.safety.state() !== "normal"; }
  private liveEnabled = false;
  get liveExecutionEnabled() { return this.liveConfigured && this.liveEnabled && this.safety.state() === "normal"; }
  get liveExitEnabled() { return this.liveConfigured && this.safety.state() !== "disarmed"; }
  readonly exits = new Set<string>();
  private readonly completed = new Set<string>();
  constructor(private inbox: Inbox, private riskPath: string, private cache: ReconStore, private audit: Audit,
    private readonly liveConfigured = false, private readonly plane?:ControlPlane, private readonly revisions?:ConfigJournals,
    private readonly sessionId?:string) { this.safety = new SafetyGate(inbox.path); }
  private apply(command: Command) {
    const action = command.action;
    if (action.type === "owner") {
      const { command: owner } = action;
      if (owner.name === "set_watch_target" || owner.name === "remove_watch_target") {
        this.watchChanges.push({
          target: owner.input.target, watched: owner.name === "set_watch_target",
        });
      }
    }
    if (action.type === "phase3") this.plane?.apply(action.command, command.id);
    if (action.type === "live-execution") this.liveEnabled = action.enabled;
    if (action.type === "pause" || action.type === "resume") this.entriesPaused = action.type === "pause";
    if (action.type === "exits/pause" || action.type === "exits/resume") this.discretionaryExitsPaused = action.type === "exits/pause";
    if (action.type === "reject") this.cache.reject(action.target);
    if (action.type === "exit") this.exits.add(tradeKey(action.position));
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
    if (event.status === "ok" && command.action.type !== "phase3" && command.action.type !== "live-execution") {
      this.apply(command);
    }
  }
  async drain(positions: Positions, runOwner?: RunOwnerCommand) {
    await this.plane?.expire();
    for (const cmd of await this.inbox.pending()) {
      if (!this.completed.has(cmd.id)) {
        const a = cmd.action;
        const staleArm = a.type === "live-execution" && a.enabled &&
          this.sessionId !== undefined && cmd.worker_session_id !== this.sessionId;
        let gap = commandGap(a, positions, this.liveConfigured, this.plane) ??
          (staleArm ? "live_arming_session_mismatch" : null);
        if (!gap && a.type === "owner" && a.command.name !== "set_watch_target" && a.command.name !== "remove_watch_target") {
          gap = runOwner ? await runOwner({ ...cmd, action: a }) : "owner_execution_unavailable";
        }
        if (a.type === "risk") {
          const revision = {config:a.config, actor:cmd.actor, as_of:cmd.at};
          const current = await readRisk(this.riskPath);
          if (!current || current.as_of !== cmd.at || current.actor !== cmd.actor ||
              JSON.stringify(current.config) !== JSON.stringify(a.config)) await appendRisk(this.riskPath,revision);
        }
        if (!gap && a.type === "phase3" && this.plane) {
          if (a.command.type === "reload") await this.plane.registry.reload();
          const change = transition(this.plane.settings,a.command);
          await this.revisions?.record(cmd,change);
          if (change) await this.audit({stage:"mode_switch",status:"ok",gaps:[],detail:{...change,actor:cmd.actor,as_of:cmd.at}});
        }
        await this.audit({stage:"control",status:gap?"failed":"ok",detail:cmd,gaps:gap?[gap]:[]});
        if (!gap) this.apply(cmd);
        this.completed.add(cmd.id);
      }
      await this.inbox.finish(cmd.id);
    }
  }
}
