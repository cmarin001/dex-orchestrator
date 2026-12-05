import type { Chain } from "viem";
import { arbitrum, base, bsc, mainnet, optimism, polygon } from "viem/chains";
import { evmNetworks, type EvmNetwork } from "../../domain/networks.js";

export const networks = { ethereum: mainnet, arbitrum, base, bsc, optimism, polygon } satisfies Record<EvmNetwork, Chain>;

export function evmNetwork(name: EvmNetwork) {
  const definition = evmNetworks[name];
  const chain = networks[name];
  if (definition.chainId !== chain.id || definition.gasAsset !== chain.nativeCurrency.symbol) {
    throw new Error("EVM_NETWORK_REGISTRY_MISMATCH");
  }
  return { ...definition, chain };
}
