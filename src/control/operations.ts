import { delegateCreate, delegateToggle, engineOwnerActor, type DelegateRegistry } from "./delegates.js";
import { randomUUID } from "node:crypto";
import type { GrantBinding } from "../control/owner-grant.js";
import { z, type ZodObject } from "zod";
import { empty, ControlConflict, receiptInput } from "../control/commands.js";
import { auditQuery, controlInputs, journalQuery, type ControlService } from "../control/service.js";
import { entityRoutes, tradeQuery } from "../control/entity-reads.js";
import { changes, input, phase3Writes, type Change } from "../control/phase3.js";
import { reflectionCatalog } from "../introspection/catalog.generated.js";
import { reflect, reflectionInput, reflectionToolName } from "../introspection/reflection.js";
import { ownerInputs, type OwnerCommandName } from "../control/owner-contract.js";
import { disarmInput, safetyActions, safetyInput } from "../control/safety.js";
import { checkGrants, discoverCapabilities, grantInput } from "../harness/policy.js";
import { liveViews } from "../live/publisher.js";

export type Operation = {
  name:string; description:string; inputSchema:ZodObject; readOnly:boolean; path:string;
  invoke:(input:unknown)=>Promise<Record<string,unknown>>;
};

export function controlOperations(control:ControlService, actor:string, owner:boolean, grant?:GrantBinding, delegates?:DelegateRegistry) {
  const operations:Operation[] = [];
  const matrix = () => operations.map(row=>({tool:row.name,access:row.readOnly?"read":"write",path:row.path}));
  const tool = (name:string,description:string,inputSchema:ZodObject,readOnly:boolean,
    call:Operation["invoke"],path="journal projection") => {
    operations.push({name,description,inputSchema,readOnly,path,invoke:async input=>call(inputSchema.parse(input))});
  };
  for (const entry of reflectionCatalog) {
    if (entry.mcp_allowed || (owner)) {
      tool(reflectionToolName(entry), "Read-only file metadata and redacted audit tail.", reflectionInput, true,
        raw => reflect(entry, reflectionInput.parse(raw), control.readEvents), entry.route);
    }
  }
  for (const { tool: name, method, schema, description, path } of entityRoutes) {
    tool(name, description, schema, true, async raw => {
      const result = await control[method](raw);
      if (result === null) throw new ControlConflict("Unknown or ambiguous run ID");
      return result;
    }, path);
  }
  tool("get_receipts_request_id", "Read your queued, applied or rejected worker command by its original request ID.", receiptInput, true,
    async raw => {
      const result = await control.receipt(raw, actor);
      if (!result) throw new ControlConflict("Receipt not found");
      return result;
    }, "/api/v1/receipts/:request_id");
  tool("get_status","Read the paper worker, breaker and entry pause state.",empty,true,control.status,"/api/v1/status");
  tool("get_worker_overview","Read the bounded worker-published overview.",empty,true,control.overview,"/api/v1/overview");
  tool("list_positions","Read open paper positions and their latest recorded marks.",empty,true,control.positions,"/api/v1/positions");
  tool("get_equity","Read published paper equity, drawdown and recent history.",empty,true,control.equity,"/api/v1/equity");
  tool("get_recent_audit","Read paginated paper audit events.",auditQuery,true,control.audit,"/api/v1/audit");
  tool("get_candidates","Read the last scan and watched targets.",empty,true,control.candidates,"/api/v1/candidates");
  tool("get_risk","Read the current risk configuration.",empty,true,control.risk,"/api/v1/risk, /risk-config");
  const controls = [
    ["set_live_execution","live-execution","Queue a switch for new live entries on a configured live worker. Protective exits and reconciliation remain eligible."],
    ["pause_entries","pause","Queue a pause of new paper entries. Exits continue."],
    ["resume_entries","resume","Queue resumed paper entries subject to the usual risk and rug checks."],
    ["queue_controls_exits_pause", "exits/pause", "Pause discretionary strategy exits. Policy-driven and manual exits remain eligible."],
    ["queue_controls_exits_resume", "exits/resume", "Resume discretionary strategy exits under the existing policy."],
    ["update_risk","risk","Queue a validated, attributed revision that affects future paper entries."],
    ["request_exit","exit","Prioritize a paper position for exit evaluation under its existing policy."],
    ["reject_token","reject","Queue a permanent block on new paper entries for a token and chain."],
  ] as const;
  for (const [name, type, description] of controls) {
    tool(name, description, controlInputs[type], false, input => control.submit(type,input,actor,grant), "/api/v1/controls/" + type + (type === "risk" ? ", /risk-config" : ""));
  }
  const reads = [
    ["get_providers","providers"],["list_strategies","strategies"],["get_mode","mode"],
    ["get_chain_routing","chain"],["get_budget","budget"],["get_recent_signals","signals"],
  ] as const;
  for (const [name,resource] of reads) {
    tool(name,"Read "+resource+" from the worker journal.",empty,true,()=>control.phase3.read(resource), "/api/v1/"+resource);
  }
  for (const [name,resource] of [["get_provider","providers"],["get_strategy","strategies"]] as const) {
    tool(name,"Read a single "+resource.slice(0,-1)+" by ID.",input.id,true,async raw=>{
      const {id}=input.id.parse(raw);
      const result=await control.phase3.read(resource,id);
      const items="items" in result ? result.items : [];
      if (!Array.isArray(items) || !items.length) throw new ControlConflict("Unknown "+resource.slice(0,-1));
      return items[0]!;
    }, "/api/v1/"+resource+"/:id");
  }
  for (const name of Object.keys(changes) as Change[]) {
    // The worker applies these on the next cycle. Approvals cannot directly submit a trade.
    tool(name,"Queue "+name.replaceAll("_"," ")+" for the next worker cycle.",changes[name].schema,false,
      raw=>control.phase3.mutate(name,raw,actor,grant), phase3Writes.filter(([, change])=>change===name).map(([path])=>"/api/v1"+path).join(", "));
  }
  if (owner) {
    const descriptions: Record<OwnerCommandName, string> = {
      configure_jev: "Revise Jev trading or paper review policy, or toggle a provisioned shadow profile. Changes apply after worker reload.",
      manage_lifecycle: "Apply or reverse a delegated engine stop after the worker checks its safety state.",
      apply_execution_profile: "Apply an owner-provisioned profile and limits revision with a controlled worker restart.",
      partial_exit: "Close a fraction of a supported tracked live position in integer basis points.",
      cancel_intent: "Cancel a queued or provably unbroadcast request under this grant.",
      request_quote: "Request an entry or exit quote. Paper marks are indicative. Poll get_execution_status for the result.",
      submit_entry_swap: "Submit an exact USD-cent spot entry size through the worker. No strategy signal required.",
      submit_exit_swap: "Request a full spot exit from a tracked position. Poll status for settlement.",
      close_position: "Close a tracked position in the configured execution mode. Poll status for settlement.",
      reconcile_transactions: "Reconcile all outstanding live intents from the worker journal without broadcasting.",
      set_watch_target: "Persist an exact chain, token and pool target for the worker to watch.",
      remove_watch_target: "Remove a watched target. An open position can still require market monitoring.",
    };
    for (const name of Object.keys(ownerInputs) as OwnerCommandName[]) {
      tool(name, descriptions[name], ownerInputs[name], false, raw => control.submitOwner(name, raw, actor,grant),
        "owner inbox → worker");
    }
    for (const action of safetyActions) {
      const schema = action === "disarm-signer" ? disarmInput : safetyInput;
      tool(action.replaceAll("-", "_"), "Activate " + action + " on the shared worker safety gate.", schema, false,
        raw => control.submitOwner("manage_lifecycle", {
          request_id:schema.parse(raw).request_id ?? randomUUID(),action:action.replaceAll("-","_"),
        },actor,grant), "/api/v1/controls/" + action);
    }
    tool("get_execution_status", "Read the durable result and transaction status for an owner request.", receiptInput, true,
      async raw => {
        const result = await control.ownerExecution(raw, actor);
        if (!result) throw new ControlConflict("Execution request not found");
        return result;
      }, "owner journal");
    tool("get_journal", "Read worker journal entries filtered by run and date.", journalQuery, true, control.journal, "/journal");
    tool("get_equity_summary", "Read equity and committed and realized cents from the worker journal.", empty, true, control.equitySummary, "/equity");
    tool("list_legacy_trades", "Read the time- and token-filtered closed trade projection.", tradeQuery, true, control.legacyTrades, "/trades");
    tool("get_watchlist", "Read configured watch targets and journaled token rejections.", empty, true, control.watchlist, "worker configuration");
    const liveViewInput = z.strictObject({token:z.string().optional()});
    tool("get_live_view", "Read the current trade and market views projected from the audit journal.", liveViewInput, true,
      async raw => {
        const {token} = liveViewInput.parse(raw);
        return {items:liveViews(await control.readEvents()).filter(view=>!token || view.token === token)};
      }, "/live-view");
    tool("get_wallets", "Read public wallet addresses and configured balance observations.", empty, true, control.wallets, "/api/v1/wallets");
    tool("get_health", "Read worker health and mode.", empty, true, control.health, "/api/v1/health, /health");
    tool("get_system_health", "Read worker lifecycle, cycle latencies and journal health.", empty, true, control.systemHealth, "/api/v1/system/health");
    tool("get_harness_capabilities", "Read the authenticated actor's harness tool policy.", empty, true,
      async () => ({tools:discoverCapabilities(await control.harnessGrants.read(actor))}), "/harness/capabilities");
    tool("set_harness_permissions", "Set the authenticated actor's harness grants.", grantInput, false, async raw => {
      const parsed = grantInput.parse(raw);
      const error = checkGrants(parsed.grants);
      if (error) throw new ControlConflict(error);
      await control.harnessGrants.replace(actor, parsed.grants);
      return parsed;
    }, "/permissions");
    tool("get_jev_status","Read the effective Jev configuration and recent worker decision history.",empty,true,async()=>{
      const journal = await control.readEvents();
      const configuration = journal.findLast(row=>row.stage==="worker_jev_configuration");
      return {configuration:configuration?.detail ?? null,gaps:configuration?.gaps ?? [],
        decisions:journal.filter(row=>["jev_trade_review","paper_entry_review"].includes(row.stage)).slice(-25).reverse()};
    },"worker decision journal");
    tool("get_owner_runtime", "Read loaded execution profile, effective limits and runtime state.", empty, true, () => control.ownerRuntime(), "worker profile journal");
    tool("get_owner_parity", "Locate the outcome matrix and list registered routes for this profile.", empty, true,
      async () => ({outcome_matrix:"docs/hermes-owner-outcomes.md",items:matrix()}), "MCP registration");
  }
  if (owner && actor === engineOwnerActor && !grant && delegates) {
    tool("list_delegates","Read delegate names and access state.",empty,true,async()=>({items:delegates.list()}),"owner access registry");
    tool("create_delegate","Register a delegate credential digest with access initially off.",delegateCreate,false,
      raw=>delegates.create(raw),"owner access registry");
    tool("set_delegate_access","Enable or revoke this delegate's engine access.",delegateToggle,false,
      raw=>delegates.toggle(raw),"owner access registry");
  }
  return operations;
}

export function operationCatalog(operations:readonly Operation[]) {
  return operations.map(({name,description,readOnly,inputSchema})=>({
    name,description,readOnly,inputSchema:z.toJSONSchema(inputSchema,{io:"input",unrepresentable:"any"}),
  }));
}
