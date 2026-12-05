import { z } from "zod";

export const jevReviewSettings = z.strictObject({
  responseModels:z.array(z.string().min(1)).min(1),
  approvalThreshold:z.number().gt(.5).max(1),
  timeoutMs:z.number().int().min(50).max(4000).default(2000),
  dailyBudgetUsd:z.number().positive(),
  maxCostPerRequestUsd:z.number().positive(),
});
export const jevTradingConfig = jevReviewSettings.extend({
  executionMode:z.enum(["paper","live"]).default("paper"),
}).refine(config=>config.maxCostPerRequestUsd<=config.dailyBudgetUsd,"request_cost_exceeds_daily_budget");
