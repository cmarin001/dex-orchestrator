import { z } from "zod";

const scale = 1_000_000n;
const units = z.string().regex(/^(0|[1-9][0-9]{0,17})$/).transform(BigInt);
const unitPrice = units.refine(p => p <= scale);
const positiveUnits = units.refine(amount => amount > 0n);
const tradePrice = unitPrice.refine(p => p > 0n && p < scale);
const time = z.number().int().nonnegative();
const id = z.string().min(1).max(256);
const outcome = z.enum(["up", "down"]);
const settlement = z.strictObject({
  up: unitPrice,
  down: unitPrice,
}).refine(p => p.up + p.down === scale);
const evidence = { at: time, source: id };

const spec = z.strictObject({
  version: z.literal(1),
  basis: z.enum(["archived_snapshots", "synthetic_stress"]),
  market: z.strictObject({
    venue: id, condition: id, up: id, down: id, rulesSource: id,
    closesAt: time,
    possiblePayouts: z.array(settlement).min(2).max(10),
  }),
  limits: z.strictObject({
    capital: positiveUnits, maxResidual: positiveUnits, feeReserve: units,
    latencyMs: time.min(1), maxBookAgeMs: time,
    feeRate: unitPrice, attemptCost: units, redemptionCost: units,
  }),
  asOf: time,
  events: z.array(z.discriminatedUnion("type", [
    z.strictObject({ type: z.literal("order"), ...evidence, id, outcome, quantity: positiveUnits, limit: tradePrice, expiresAt: time }),
    z.strictObject({ type: z.literal("book"), ...evidence, id, venue: id, condition: id, asset: id,
      observedAt: time, asks: z.array(z.strictObject({ price: tradePrice, quantity: positiveUnits })).max(100) }),
    z.strictObject({ type: z.literal("halt"), ...evidence }),
    z.strictObject({ type: z.literal("settlement"), ...evidence, payout: settlement }),
    z.strictObject({ type: z.literal("redemption"), ...evidence }),
  ])).max(10_000),
});

type Side = z.infer<typeof outcome>;
type Order = Extract<z.infer<typeof spec>["events"][number], { type: "order" }>;
const min = (a: bigint, b: bigint) => a < b ? a : b;
const abs = (amount: bigint) => amount < 0n ? -amount : amount;
const ceil = (numerator: bigint, denominator: bigint) => (numerator + denominator - 1n) / denominator;

function conservativeTradeCost(quantity: bigint, price: bigint, feeRate: bigint) {
  const notional = ceil(quantity * price, scale);
  const fee = ceil(quantity * feeRate * price * (scale - price), scale ** 3n);
  return { notional, fee };
}

export function replayPredictionPaper(input: unknown) {
  const { basis, market, limits, asOf, events } = spec.parse(input);
  if (market.up === market.down || limits.feeReserve >= limits.capital || limits.redemptionCost > limits.feeReserve ||
      !market.possiblePayouts.some(p => p.up === scale) || !market.possiblePayouts.some(p => p.down === scale)) {
    throw new RangeError("Invalid binary market or capital configuration");
  }
  const shares = { up: 0n, down: 0n };
  const acquisition = { up: 0n, down: 0n };
  const seenOrders = new Set<string>();
  const seenBooks = new Set<string>();
  const lastBookAt = new Map<string, number>();
  const orderResults: Array<{ id: string; filled: bigint; status: string; book?: string }> = [];
  let pending: Order | undefined;
  let reserved = 0n;
  let fees = 0n;
  let attemptCosts = 0n;
  let lastAt = -1;
  let halted = false;
  let resolved: { payout: z.infer<typeof settlement>; source: string; at: number } | undefined;
  let redemption: { gross: bigint; cost: bigint; at: number; source: string } | undefined;
  const spent = () => acquisition.up + acquisition.down + fees + attemptCosts;

  const cancel = (status: string) => {
    if (!pending) return;
    orderResults.push({ id: pending.id, filled: 0n, status });
    pending = undefined;
    reserved = 0n;
  };

  for (const event of events) {
    if (event.at < lastAt || event.at > asOf) throw new RangeError("Invalid paper event chronology");
    lastAt = event.at;
    if (pending && event.at >= pending.expiresAt) cancel("expired");
    switch (event.type) {
      case "order": {
        if (seenOrders.has(event.id)) throw new Error("Duplicate order");
        seenOrders.add(event.id);
        const side = event.outcome;
        const afterFull = shares[side] + event.quantity - shares[side === "up" ? "down" : "up"];
        // Upper bound includes rounding at every ask and the maximum of p(1-p).
        const bound = ceil(event.quantity * event.limit, scale) +
          ceil(event.quantity * limits.feeRate, 4n * scale) + 200n + limits.attemptCost;
        if (halted || resolved || event.expiresAt > market.closesAt || event.expiresAt - event.at <= limits.latencyMs ||
            pending || abs(afterFull) > limits.maxResidual || spent() + bound > limits.capital - limits.feeReserve) {
          orderResults.push({ id: event.id, filled: 0n, status: "rejected" });
          break;
        }
        pending = event;
        reserved = bound;
        break;
      }
      case "book": {
        if (event.venue !== market.venue || event.condition !== market.condition ||
            (event.asset !== market.up && event.asset !== market.down) || event.observedAt > event.at ||
            seenBooks.has(event.id) || event.observedAt <= (lastBookAt.get(event.asset) ?? -1) ||
            event.asks.some((level, i) => i > 0 && level.price <= event.asks[i - 1]!.price)) {
          throw new Error("Invalid or duplicate order-book snapshot");
        }
        seenBooks.add(event.id);
        lastBookAt.set(event.asset, event.observedAt);
        const order = pending;
        if (!order || market[order.outcome] !== event.asset ||
            event.observedAt - order.at < limits.latencyMs || event.at - event.observedAt > limits.maxBookAgeMs) break;
        let remaining = order.quantity;
        let notional = 0n;
        let fee = 0n;
        for (const level of event.asks) {
          if (level.price > order.limit || remaining === 0n) break;
          const quantity = min(level.quantity, remaining);
          const cost = conservativeTradeCost(quantity, level.price, limits.feeRate);
          notional += cost.notional;
          fee += cost.fee;
          remaining -= quantity;
        }
        const filled = order.quantity - remaining;
        if (notional + fee + limits.attemptCost > reserved) throw new Error("Modeled cost exceeded reserve");
        shares[order.outcome] += filled;
        acquisition[order.outcome] += notional;
        fees += fee;
        attemptCosts += limits.attemptCost;
        orderResults.push({ id: order.id, book: event.id, filled,
          status: filled === 0n ? "missed" : remaining === 0n ? "filled" : "partial" });
        pending = undefined;
        reserved = 0n;
        break;
      }
      case "halt":
        halted = true;
        cancel("halted");
        break;
      case "settlement":
        if (resolved || event.at < market.closesAt ||
            !market.possiblePayouts.some(p => p.up === event.payout.up && p.down === event.payout.down)) {
          throw new Error("Invalid settlement evidence");
        }
        resolved = { payout: event.payout, source: event.source, at: event.at };
        break;
      case "redemption":
        if (!resolved || redemption) throw new Error("Invalid redemption evidence");
        {
          const gross = (shares.up * resolved.payout.up + shares.down * resolved.payout.down) / scale;
          redemption = { gross, cost: gross === 0n ? 0n : limits.redemptionCost, at: event.at, source: event.source };
        }
        break;
    }
  }
  if (pending && asOf >= pending.expiresAt) cancel("expired");
  const matched = min(shares.up, shares.down);
  const residual = abs(shares.up - shares.down);
  return {
    version: 1, basis, asOf, venue: market.venue, condition: market.condition, rulesSource: market.rulesSource, halted,
    exposure: { shares, matched, residual, residualSide: residual === 0n ? null : shares.up > shares.down ? "up" : "down",
      conditionalMatchedPayout: matched,
      worstCaseGrossPayout: resolved ? (shares.up * resolved.payout.up + shares.down * resolved.payout.down) / scale : matched,
      openResidual: redemption ? 0n : residual, capitalTiedUp: redemption ? 0n : acquisition.up + acquisition.down,
      remainingMarketMs: Math.max(0, market.closesAt - asOf) },
    costs: { acquisition, fees, attemptCosts, spent: spent(),
      averageAcquisitionPrice: {
        up: shares.up ? ceil(acquisition.up * scale, shares.up) : null,
        down: shares.down ? ceil(acquisition.down * scale, shares.down) : null,
      },
    },
    pending: pending ? { id: pending.id, outcome: pending.outcome, quantity: pending.quantity, expiresAt: pending.expiresAt, reserved } : null,
    orderResults, resolved: resolved ?? null, redemption: redemption ?? null,
    modeledNet: redemption ? redemption.gross - redemption.cost - spent() : null,
  };
}
