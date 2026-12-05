/** The journal's existing chain labels. Order is retained for public schemas. */
export const marketNetworks = ["ethereum", "bsc", "base", "solana", "polygon", "arbitrum", "optimism"] as const;
type MarketNetwork = typeof marketNetworks[number];

type EvmDefinition = {
  chainId: number;
  gasAsset: string;
  minimumConfirmations: number;
  feeModel: "execution" | "op-stack";
};

/** Network identity shared by wallet RPC reads and signer composition. */
export const evmNetworks = {
  ethereum: { chainId: 1, gasAsset: "ETH", minimumConfirmations: 2, feeModel: "execution" },
  base: { chainId: 8453, gasAsset: "ETH", minimumConfirmations: 1, feeModel: "op-stack" },
  optimism: { chainId: 10, gasAsset: "ETH", minimumConfirmations: 1, feeModel: "op-stack" },
  arbitrum: { chainId: 42161, gasAsset: "ETH", minimumConfirmations: 1, feeModel: "execution" },
  bsc: { chainId: 56, gasAsset: "BNB", minimumConfirmations: 1, feeModel: "execution" },
  polygon: { chainId: 137, gasAsset: "POL", minimumConfirmations: 1, feeModel: "execution" },
} as const satisfies Record<Exclude<MarketNetwork, "solana">, EvmDefinition>;

export type EvmNetwork = keyof typeof evmNetworks;

export function isEvmNetwork(chain: string): chain is EvmNetwork {
  return Object.hasOwn(evmNetworks, chain);
}
