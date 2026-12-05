import { configuredDelegates, engineOwnerActor } from "../control/delegates.js";
import { configuredOwnerGrant, ownerActor } from "../control/owner-grant.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createControl } from "../control/service.js";
import { createMcpHttp } from "./http.js";
import { createMcp } from "./tools.js";
import { secretText } from "../config/secrets.js";

import { dashboardAuthMode } from "../dashboard-api/jwt.js";

const env = process.env;
const authMode = dashboardAuthMode(env.DASHBOARD_AUTH_MODE);
const grant = env.MCP_PROFILE === "hermes-owner" ? configuredOwnerGrant(env) : undefined;
const full = env.MCP_PROFILE === "engine-owner";
const delegates = full ? configuredDelegates(env) : undefined;
const control = createControl({
  ownerGrant:grant ?? delegates,
  workerView:true,
  auditPath:env.AUDIT_PATH ?? "data/audit.jsonl",
  riskPath:env.RISK_CONFIG_PATH ?? "data/risk-config.jsonl",
  inboxPath:env.CONTROL_INBOX_PATH,
});
const actor = env.DASHBOARD_OPERATOR || "operator";
const owner = env.MCP_PROFILE === "hermes-owner";
const harness = env.MCP_PROFILE === "harness";
if (process.argv.includes("--http")) {
  if (harness) throw new Error("The harness profile requires local stdio");
  const port = Number(env.MCP_PORT ?? 8788);
  const host = env.MCP_HOST ?? "127.0.0.1";
  if ((owner || full) && !["127.0.0.1", "::1"].includes(host)) throw new Error("Owner MCP requires a loopback listener");
  const hosts = env.MCP_ALLOWED_HOSTS?.split(",").map(host => host.trim()) ?? [(host === "::1" ? "[::1]" : host) + ":" + port];
  if (full) {
    const token = await secretText(env,"ENGINE_OWNER_TOKEN") ?? "";
    const dashboard = await secretText(env,"DASHBOARD_API_TOKEN");
    if (!/^[!-~]{32,256}$/.test(token) || token===dashboard) throw new Error("Dedicated ENGINE_OWNER_TOKEN required");
    createMcpHttp(control,token,engineOwnerActor,hosts,false,true,undefined,{token,delegates}).listen(port,host);
  } else if (owner) {
    const token = await secretText(env,"HERMES_OWNER_MCP_TOKEN") ?? "";
    const legacyToken = await secretText(env,"DASHBOARD_API_TOKEN");
    if (token === legacyToken) throw new Error("hermes-owner requires a dedicated credential");
    if (!grant) throw new Error("HERMES_OWNER_GRANT_CONFIGURATION_REQUIRED");
    createMcpHttp(control,token,ownerActor,hosts,false,true,grant).listen(port,host);
  } else createMcpHttp(control,authMode === "auth0" ? "" : await secretText(env,"DASHBOARD_API_TOKEN") ?? "",actor,hosts,authMode !== "legacy").listen(port,host);
} else {
  if (owner || full) throw new Error("Owner profiles require authenticated HTTP");
  process.env.MCP_STDIO_LOGS = "true";
  const profile = harness ? { grants: await control.harnessGrants.read(actor) } : undefined;
  await createMcp(control,actor,authMode !== "legacy",profile).connect(new StdioServerTransport());
}
