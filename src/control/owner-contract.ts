import { PublicKey } from "@solana/web3.js";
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
export const ownerInputs = {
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
  z.strictObject({ name: z.literal("request_quote"), input: ownerInputs.request_quote }),
  z.strictObject({ name: z.literal("submit_entry_swap"), input: ownerInputs.submit_entry_swap }),
  z.strictObject({ name: z.literal("submit_exit_swap"), input: ownerInputs.submit_exit_swap }),
  z.strictObject({ name: z.literal("close_position"), input: ownerInputs.close_position }),
  z.strictObject({ name: z.literal("reconcile_transactions"), input: ownerInputs.reconcile_transactions }),
  z.strictObject({ name: z.literal("set_watch_target"), input: ownerInputs.set_watch_target }),
  z.strictObject({ name: z.literal("remove_watch_target"), input: ownerInputs.remove_watch_target }),
]);
export const executionAttribution = z.strictObject({ request_id: ownerRequestId, actor: z.string().min(1) });
export type ExecutionAttribution = z.infer<typeof executionAttribution>;
