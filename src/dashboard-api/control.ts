import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { ZodError } from "zod";
import { ControlConflict } from "../control/commands.js";
import { controlOperations, operationCatalog } from "../control/operations.js";
import { engineAccessActive, enginePrincipal, type EngineAccess } from "../control/principal.js";
import type { ControlService } from "../control/service.js";
import { failureKind, log } from "../logging/operational.js";

export function engineControlRoutes(control:ControlService, access:EngineAccess) {
  const app = new Hono();
  app.use("*", bodyLimit({maxSize:65_536}));
  app.on(["GET","POST"],["/operations","/operations/:operation"],async c=>{
    c.header("Cache-Control","no-store");
    const identity = enginePrincipal(access,c.req.header("Authorization"));
    if (!identity) {
      c.header("WWW-Authenticate","Bearer");
      return c.json({error:"unauthorized"},401);
    }
    const active = ()=>engineAccessActive(access,identity);
    const operations = controlOperations(control,identity.actor,true,identity.grant,access.delegates);
    const name = c.req.param("operation");
    if (!name && c.req.method==="GET") return c.json({version:1,operations:operationCatalog(operations)});
    if (!name || c.req.method!=="POST") return c.json({error:"method_not_allowed"},405);
    const operation = operations.find(row=>row.name===name);
    if (!operation) return c.json({error:"operation_not_available"},404);
    try {
      const raw:unknown = await c.req.json();
      if (!active()) return c.json({error:"access_revoked"},403);
      const result = await operation.invoke(raw);
      if (!active()) return c.json({error:"access_revoked"},403);
      return c.json(result,result.state==="queued" ? 202 : 200);
    } catch (error) {
      if (error instanceof ZodError || error instanceof SyntaxError) return c.json({error:"invalid_input"},400);
      if (error instanceof ControlConflict) return c.json({error:error.message},409);
      log("error","engine_control.failed",{stage:name,failure_kind:failureKind(error)});
      return c.json({error:"operation_unavailable"},503);
    }
  });
  return app;
}
