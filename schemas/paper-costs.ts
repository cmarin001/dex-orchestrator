import { z } from "zod";
import type { PaperCosts } from "../src/domain/paper-costs.js";

const basisPoints=z.number().int().min(0).max(4999);
export const paperCostsSchema=z.strictObject({
  version:z.literal(1),
  feeBps:basisPoints,
  slippageBps:basisPoints,
  fixedCents:z.number().int().nonnegative(),
}) satisfies z.ZodType<PaperCosts>;
