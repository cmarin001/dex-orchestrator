import { z } from "zod";
import { positiveUnits } from "./transaction-intent.js";

export const executionLimits = z.strictObject({
  daily_limit_cents:z.number().int().positive().safe(),
  per_trade_limit_cents:z.number().int().positive().safe(),
  max_fee_native:positiveUnits,
}).refine(value=>value.per_trade_limit_cents<=value.daily_limit_cents,"Per-trade limit exceeds daily limit");
export type ExecutionLimits = z.infer<typeof executionLimits>;
export const profileId = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);

