import { engineAccessActive, enginePrincipal, type EngineAccess } from "../control/principal.js";
import { createServer } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isJSONRPCResultResponse } from "@modelcontextprotocol/sdk/types.js";
import { isAuthorized } from "../dashboard-api/auth.js";
import type { ControlService } from "../control/service.js";
import { failureKind, log } from "../logging/operational.js";
import type { OwnerGrant } from "../control/owner-grant.js";
import { createMcp } from "./tools.js";

export function createMcpHttp(control: ControlService, token: string, actor: string, allowedHosts: string[], readOnly = false, owner = false, ownerGrant?: OwnerGrant, engineAccess?:EngineAccess) {
  if (owner && (readOnly || !/^[!-~]{32,256}$/.test(token))) throw new Error("HERMES_OWNER_MCP_TOKEN is required");
  if (!token.trim() && !readOnly) throw new Error("DASHBOARD_API_TOKEN is required");
  return createServer(async (req, res) => {
    res.setHeader("Cache-Control","no-store");
    if (req.url !== "/mcp") { res.writeHead(404).end(); return; }
    if (!allowedHosts.includes(req.headers.host ?? "") || req.headers.origin !== undefined) {
      res.writeHead(403).end(); return;
    }
    const identity = engineAccess ? enginePrincipal(engineAccess,req.headers.authorization) : undefined;
    if (engineAccess ? !identity : !token.trim() || !isAuthorized(req.headers.authorization,token)) {
      res.writeHead(401,{"WWW-Authenticate":"Bearer"}).end(); return;
    }
    if (req.method !== "POST") { res.writeHead(405,{Allow:"POST"}).end(); return; }
    const binding = engineAccess ? identity?.grant : owner ? ownerGrant?.bind(token) : undefined;
    if (owner && !engineAccess && !binding) { res.writeHead(403).end(); return; }
    const allowed = () => engineAccess && identity ? engineAccessActive(engineAccess,identity) :
      !owner || ownerGrant?.permits(binding) === true;
    const server = createMcp(control,identity?.actor ?? actor,readOnly,undefined,owner,binding,allowed,engineAccess?.delegates);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator:undefined, enableJsonResponse:true });
    if (owner) {
      const send = transport.send.bind(transport);
      transport.send = (message, options) => send(!allowed() && isJSONRPCResultResponse(message)
        ? {jsonrpc:"2.0",id:message.id,error:{code:-32001,message:"Hermes access is disabled"}} : message,options);
    }
    res.once("close", () => { void server.close(); });
    try {
      await server.connect(transport);
      await transport.handleRequest(req,res);
    } catch (error) {
      log("error","mcp.request_failed",{failure_kind:failureKind(error)});
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  });
}
