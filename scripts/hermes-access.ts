import { secretText } from "../src/config/secrets.js";
import { configuredOwnerGrant } from "../src/control/owner-grant.js";

const [action,...rest] = process.argv.slice(2);
try {
  if (rest.length || (action !== "on" && action !== "off" && action !== "status")) {
    throw new Error("Usage: npm run hermes:access -- on|off|status");
  }
  const switchFile = configuredOwnerGrant(process.env);
  if (!switchFile) throw new Error("HERMES_OWNER_GRANT_FILE and HERMES_OWNER_ENVIRONMENT are required");
  const token = action === "on" ? await secretText(process.env,"HERMES_OWNER_MCP_TOKEN") : undefined;
  const status = action === "status" ? switchFile.status() : await switchFile.set(action === "on",token);
  console.log(status.enabled ? "Hermes access ON" : "Hermes access OFF");
} catch (error) {
  console.error(error instanceof Error ? error.message : "Hermes access switch failed");
  process.exitCode = 1;
}
