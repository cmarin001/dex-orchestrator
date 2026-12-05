import { timingSafeEqual } from "node:crypto";
import { engineOwnerActor, type DelegateRegistry } from "./delegates.js";
import type { GrantBinding } from "./owner-grant.js";

export type EnginePrincipal = { actor:string; grant?:GrantBinding };
export type EngineAccess = { token:string; delegates?:DelegateRegistry };

export function enginePrincipal(access:EngineAccess, authorization?:string):EnginePrincipal|undefined {
  if (!authorization?.startsWith("Bearer ") || authorization.length>263) return;
  const token = authorization.slice(7);
  const owner = Buffer.from(access.token);
  const supplied = Buffer.from(token);
  if (owner.length>=32 && owner.length===supplied.length && timingSafeEqual(owner,supplied)) return {actor:engineOwnerActor};
  return access.delegates?.bind(token);
}

export function engineAccessActive(access:EngineAccess, principal:EnginePrincipal) {
  return principal.grant ? access.delegates?.permits(principal.grant)===true : principal.actor===engineOwnerActor;
}
