import { jevTradingConfig } from "../../schemas/jev-control.js";
import { executionLimits,profileId } from "../../schemas/execution-profile.js";
import { PublicKey } from "@solana/web3.js";
import { grantBinding } from "./owner-grant.js";
import { z } from "zod";
import { normalizeAddress, targetSchema } from "../../schemas/common.js";

export const ownerRequestId = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);
const target = targetSchema.refine(value => {
  if (value.chain !== "solana") return true;
  try {
    return [value.token, value.pair].every(address => new PublicKey(address).toBase58() === address);
  } catch { return false; }
}).transform(value => ({
  ...value, token: normalizeAddress(value.chain, value.token), pair: normalizeAddress(value.chain, value.pair),
}));
const fields = { request_id: ownerRequestId };
const entry = { target, size_cents: z.number().int().positive().safe() };
const position = { run_id: z.string().min(1).max(200) };
export const lifecycleAction = z.enum(["emergency_stop","recover_emergency","flatten","recover_flatten",
  "disarm_signer","rearm_signer","trip_breaker","reset_breaker","reconcile_resume"]);
export const ownerInputs = {
  configure_jev: z.strictObject({...fields,config:jevTradingConfig.nullable()}),
  manage_lifecycle: z.strictObject({...fields, action:lifecycleAction}),
  apply_execution_profile: z.strictObject({...fields,config:z.strictObject({profile_id:profileId,limits:executionLimits.optional()})}),
  partial_exit: z.strictObject({...fields,...position, amount_bps:z.number().int().min(1).max(9999)}),
  cancel_intent: z.strictObject({...fields, intent_request_id: ownerRequestId}),
  request_quote: z.strictObject({
    ...fields, side: z.enum(["entry", "exit"]), target: target.optional(),
    size_cents: entry.size_cents.optional(), run_id: position.run_id.optional(),
  }).refine(input => input.side === "entry" ? !!input.target && input.size_cents !== undefined && input.run_id === undefined
    : input.run_id !== undefined && input.target === undefined && input.size_cents === undefined, "Invalid quote direction or fields"),
  submit_entry_swap: z.strictObject({ ...fields, ...entry }),
  submit_exit_swap: z.strictObject({ ...fields, ...position }),
  close_position: z.strictObject({ ...fields, ...position }),
  reconcile_transactions: z.strictObject(fields),
  set_watch_target: z.strictObject({ ...fields, target }),
  remove_watch_target: z.strictObject({ ...fields, target }),
} as const;
export type OwnerCommandName = keyof typeof ownerInputs;
export const ownerAction = z.discriminatedUnion("name", [
  z.strictObject({name:z.literal("configure_jev"),input:ownerInputs.configure_jev}),
  z.strictObject({name:z.literal("manage_lifecycle"),input:ownerInputs.manage_lifecycle}),
  z.strictObject({name:z.literal("apply_execution_profile"),input:ownerInputs.apply_execution_profile}),
  z.strictObject({name:z.literal("partial_exit"),input:ownerInputs.partial_exit}),
  z.strictObject({name:z.literal("cancel_intent"),input:ownerInputs.cancel_intent}),
  z.strictObject({ name: z.literal("request_quote"), input: ownerInputs.request_quote }),
  z.strictObject({ name: z.literal("submit_entry_swap"), input: ownerInputs.submit_entry_swap }),
  z.strictObject({ name: z.literal("submit_exit_swap"), input: ownerInputs.submit_exit_swap }),
  z.strictObject({ name: z.literal("close_position"), input: ownerInputs.close_position }),
  z.strictObject({ name: z.literal("reconcile_transactions"), input: ownerInputs.reconcile_transactions }),
  z.strictObject({ name: z.literal("set_watch_target"), input: ownerInputs.set_watch_target }),
  z.strictObject({ name: z.literal("remove_watch_target"), input: ownerInputs.remove_watch_target }),
]);
export const executionAttribution = z.strictObject({ request_id: ownerRequestId, parent_request_id:ownerRequestId.optional(), actor: z.string().min(1), grant:grantBinding.optional() });
export type ExecutionAttribution = z.infer<typeof executionAttribution>;
