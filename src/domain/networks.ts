/** The journal's existing chain labels. Order is retained for public schemas. */
export const marketNetworks = ["ethereum", "bsc", "base", "solana", "polygon", "arbitrum", "optimism"] as const;
type MarketNetwork = typeof marketNetworks[number];

type EvmDefinition = {
  chainId: number;
  gasAsset: string;
  minimumConfirmations: number;
  feeModel: "execution" | "op-stack";
  ownerSpot: boolean;
};

/** Network identity shared by wallet RPC reads and signer composition. */
export const evmNetworks = {
  ethereum: { chainId: 1, gasAsset: "ETH", minimumConfirmations: 2, feeModel: "execution", ownerSpot: true },
  base: { chainId: 8453, gasAsset: "ETH", minimumConfirmations: 1, feeModel: "op-stack", ownerSpot: false },
  optimism: { chainId: 10, gasAsset: "ETH", minimumConfirmations: 1, feeModel: "op-stack", ownerSpot: false },
  arbitrum: { chainId: 42161, gasAsset: "ETH", minimumConfirmations: 1, feeModel: "execution", ownerSpot: false },
  bsc: { chainId: 56, gasAsset: "BNB", minimumConfirmations: 1, feeModel: "execution", ownerSpot: false },
  polygon: { chainId: 137, gasAsset: "POL", minimumConfirmations: 1, feeModel: "execution", ownerSpot: true },
} as const satisfies Record<Exclude<MarketNetwork, "solana">, EvmDefinition>;

export type EvmNetwork = keyof typeof evmNetworks;

export function isEvmNetwork(chain: string): chain is EvmNetwork {
  return Object.hasOwn(evmNetworks, chain);
}
