import { readFile } from "node:fs/promises";

const source = new URL("../deploy/cicd/addresses.json", import.meta.url);
const { solana } = JSON.parse(await readFile(source, "utf8"));
const programs = [
  ["legacy", "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"],
  ["token2022", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"],
];
async function rpc(method, params) {
  const at = new Date().toISOString();
  try {
    const response = await fetch("https://api.mainnet-beta.solana.com", {
      method: "POST", headers: { "Content-Type": "application/json" },
      redirect: "error", signal: AbortSignal.timeout(10000),
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    const data = response.ok ? (await response.json()).result : undefined;
    return { at, http: response.status, slot: data?.context?.slot ?? null, value: data?.value ?? null };
  } catch (error) {
    return { at, http: null, slot: null, value: null, error: error instanceof Error ? error.name : "unknown" };
  }
}
const config = { commitment: "finalized" };
const addresses = await Promise.all([
  rpc("getBalance", [solana.address, config]),
  ...programs.map(([, programId]) => rpc("getTokenAccountsByOwner", [solana.address, { programId },
    { ...config, encoding: "jsonParsed" }])),
]);
const [{ value: balance, ...native }, ...accounts] = addresses;
const canonicalUsdc = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const holdings = accounts.map(({ value, ...read }, index) => {
  const balances = Array.isArray(value) ? value.map(row => row.account?.data?.parsed?.info) : null;
  const complete = balances?.every(row => typeof row?.mint === "string" && /^\d+$/.test(row?.tokenAmount?.amount ?? ""));
  return { ...read, program: programs[index][0],
    nonzeroAccounts: complete ? balances.filter(row => BigInt(row.tokenAmount.amount) > 0n).length : null,
    usdcAtomic: complete ? String(balances.filter(row => row.mint === canonicalUsdc)
      .reduce((sum, row) => sum + BigInt(row.tokenAmount.amount), 0n)) : null };
});
console.log(JSON.stringify({ status: "BLOCKED", reason: "repository_candidate_has_no_verified_deployment_binding",
  source: "Solana public mainnet RPC, finalized", candidateNative: { ...native, lamports: balance },
  candidateHoldings: holdings, activeWalletAddress: null, spendableCapital: null,
  feeReserves: null, liquidatableValue: null, portfolioEquity: null }, null, 2));
