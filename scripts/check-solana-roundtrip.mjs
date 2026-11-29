const native = "So11111111111111111111111111111111111111112";
const usdc = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const amounts = [1000000,2500000,5000000,10000000,20000000,50000000];
async function quote(inputMint, outputMint, amount) {
  const at = new Date().toISOString();
  try {
    const response = await fetch("https://api.jup.ag/swap/v1/quote?" + new URLSearchParams({
      inputMint, outputMint, amount: String(amount), slippageBps: "50",
    }), { ...(process.env.JUPITER_API_KEY ? { headers: { "x-api-key": process.env.JUPITER_API_KEY } } : {}),
      signal: AbortSignal.timeout(8000), redirect: "error" });
    if (!response.ok) return { at, status: response.status, quote: null };
    const row = await response.json();
    const fields = [row.outAmount, row.otherAmountThreshold];
    if (row.inputMint !== inputMint || row.outputMint !== outputMint || row.inAmount !== String(amount) ||
        row.swapMode !== "ExactIn" || !Number.isSafeInteger(row.contextSlot) ||
        !fields.every(value => typeof value === "string" && /^[1-9]\d{0,19}$/.test(value)) ||
        BigInt(fields[1]) > BigInt(fields[0])) return { at, status: response.status, quote: null };
    return { at, status: response.status, quote: { contextSlot: row.contextSlot, expectedOut: row.outAmount,
      minimumOut: row.otherAmountThreshold, priceImpactPct: row.priceImpactPct ?? null } };
  } catch (error) {
    return { at, status: null, quote: null, error: error instanceof Error ? error.name : "unknown" };
  }
}
const rows = [];
for (const size of amounts) {
  const entry = await quote(native, usdc, size);
  const exit = entry.quote ? await quote(usdc, native, entry.quote.minimumOut) : null;
  const breakEven = (fees, proceeds) => {
    if (!proceeds) return null;
    const denominator = BigInt(proceeds);
    const deficit = BigInt(size + fees) - denominator;
    return deficit <= 0n ? 0 : Number((deficit * 10_000n + denominator - 1n) / denominator);
  };
  rows.push({ sizeLamports: size, affordability: null, entry, exit,
    modeledBreakEvenBps: [10000,20000,50000].map(fees => ({ additionalFeeLamports: fees,
      requiredImprovementBps: breakEven(fees, exit?.quote?.minimumOut) })) });
}
console.log(JSON.stringify({ basis: "Read-only sequential SOL/USDC reference quotes, reverse sized to entry minimum",
  status: "SENSITIVITY_ONLY", actualWalletAffordability: null, priorityFees: null, refundableRentReserve: null,
  failureCosts: null, operatingCost: null, method: "ceil(max(0,(input+unquoted fees)/reverse minimum - 1)*10000)",
  rows }, null, 2));
