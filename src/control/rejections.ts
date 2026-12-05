import type { Target } from "../../schemas/common.js";
import { reconKey } from "../market-data/identity.js";

export interface Rejections {
  reject(target: Pick<Target,"chain"|"token">): void;
  isRejected(target: Target): boolean;
}

export class TradingRejections implements Rejections {
  private readonly keys = new Set<string>();
  reject(target: Pick<Target,"chain"|"token">) { this.keys.add(reconKey(target)); }
  isRejected(target: Target) { return this.keys.has(reconKey(target)); }
}
