import type { DelegateRegistry } from "../control/delegates.js";
import type { GrantBinding } from "../control/owner-grant.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ZodObject } from "zod";
import { ControlConflict } from "../control/commands.js";
import type { ControlService } from "../control/service.js";
import { controlOperations } from "../control/operations.js";
import { modelReadAllowed, toolPolicy, type Grants } from "../harness/policy.js";
import { failureKind, log } from "../logging/operational.js";

export function createMcp(control: ControlService, actor: string, readOnly = false, harness?: { grants: Grants }, owner = false, grant?: GrantBinding, allowed = () => true, delegates?:DelegateRegistry) {
  const server = new McpServer({ name:"dex-orchestrator", version:"1.0.0" });
  const matrix: { tool: string; access: "read" | "write"; path: string }[] = [];
  function tool(name: string, description: string, inputSchema: ZodObject, readOnlyHint: boolean,
    call: (input: unknown) => Promise<Record<string, unknown>>, path = "journal projection") {
    const modelNames: Record<string, string> = { get_recent_audit: "get_audit", get_candidates: "list_candidates",
      get_risk: "get_risk_config", get_providers: "list_providers", get_chain_routing: "get_chain" };
    const exposed = harness ? modelNames[name] ?? name : name;
    if ((readOnly || harness) && !readOnlyHint) return;
    if (harness && !modelReadAllowed(exposed, harness.grants)) return;
    const label = harness ? toolPolicy(exposed)?.description ?? description : description;
    matrix.push({tool:exposed,access:readOnlyHint ? "read" : "write",path});
    server.registerTool(exposed, { description: label, inputSchema, annotations:{readOnlyHint} }, async input => {
      if (harness && !modelReadAllowed(exposed, await control.harnessGrants.read(actor))) {
        return { isError: true, content: [{ type: "text", text: "Tool unavailable for this profile" }] };
      }
      try {
        if (!allowed()) throw new ControlConflict("Hermes access is disabled");
        const result = await call(input);
        if (!allowed()) throw new ControlConflict("Hermes access is disabled");
        return { structuredContent:result, content:[{type:"text",text:JSON.stringify(result)}] };
      } catch (error) {
        const message = error instanceof ControlConflict ? error.message : "Control data unavailable";
        log("warn","mcp.tool_failed",{stage:name,failure_kind:failureKind(error)});
        return {isError:true,content:[{type:"text",text:message}]};
      }
    });
  }
  for (const op of controlOperations(control,actor,owner && !readOnly && !harness,grant,delegates)) {
    tool(op.name,op.description,op.inputSchema,op.readOnly,
      op.name==="get_owner_parity" ? async () => ({outcome_matrix:"docs/hermes-owner-outcomes.md",items:matrix}) : op.invoke,op.path);
  }
  if (!harness) server.registerResource("audit journal", "audit://journal", {mimeType:"application/json",description:"Read-only audit tail."},
    async uri => {
      if (!allowed()) throw new ControlConflict("Hermes access is disabled");
      const result = await control.audit({limit:50});
      if (!allowed()) throw new ControlConflict("Hermes access is disabled");
      return {contents:[{uri:uri.href,mimeType:"application/json",text:JSON.stringify(result)}]};
    });
  return server;
}
