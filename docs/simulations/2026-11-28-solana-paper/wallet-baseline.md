# Wallet and deployment baseline

## Identity and provenance

The repository [address manifest](../../../deploy/cicd/addresses.json) contains a public Solana candidate address without a selected derivation path. The dashboard [wallet reader](../../../src/dashboard-api/wallets.ts#L99) requires a matching local provisioning record before showing a fundable address as verified. The live [wallet composer](../../../src/wallet/config.ts#L16) resolves the signer separately. The workspace had no deployed environment configuration or provisioning record. The hosted `/health`, `/api/v1/health`, and `/api/v1/wallets` all returned HTTP 503 from the request path used by the lab. That response establishes local inaccessibility, not whether the service is healthy from other networks. The isolated REST wallet endpoint returned a Solana row with `fundable: false` and balance unavailable.

Querying the repository candidate address is within the read-only experiment. Neither that query nor a nonzero balance verifies it as the active production signer. The current production chain, trade wallet, settlement asset, starting equity, fees, approvals, active provider credentials and risk overrides remain unverified. No signer construction or secret lookup was used to resolve the address.

| Evidence | Result |
| --- | --- |
| Finalized `getBalance` | Solana mainnet and PublicNode agreed at slot `475063559` around 14:01 COT. |
| Standard SPL accounts | Five accounts at slot `475063559`. Two had positive balances. |
| Token-2022 accounts | Eleven accounts at slot `475063960` at the same commitment or later. Five had positive balances. A separate later slot makes the portfolio a stitched snapshot. |
| Stable balances | No canonical Solana USDC balance in either captured program. The active settlement mint and buying power are unavailable. Other holdings were not classified as stable without verified metadata. |
| Liquidation requests | Six nonzero token mints returned quotes to canonical USDC. One returned `NO_ROUTES_FOUND`. Native SOL had an indicative full-reported-balance quote. The quotes include different observed slots and cannot be combined into an atomic withdrawal or a promised fill. |
| ATA rent and fees | The finalized RPC returned 1,488,440 lamports for 165 bytes. This is a refundable deposit when applicable. Extensions can require different sizes. Fee reserve policy and account-reuse plans were unavailable. Model network fees separately. |
| Deployment configuration | Active wallet ownership, funded settlement buying power, operational reserves, and provider expenses are unavailable. |

The public address, exact holdings and address-linked valuations were excluded from the repository run artifacts. Candidate aggregate figures were communicated separately. Read-only source endpoints were `api.mainnet-beta.solana.com`, `solana-rpc.publicnode.com` and Jupiter Swap v1 quote GET. The third RPC tested did not provide usable account data. The protocol describes finalized balance, account enumeration and rent queries. [Solana RPC documentation](https://solana.com/docs/rpc/http)

## Virtual ledger

All worker runs used a separate USD paper journal with the repository-default $1,000 virtual starting equity. It was not initialized from the manifest address because the deployment identity and settlement balance were unverified. No paper fills occurred, so the virtual ledger ended unchanged, with zero exposure and no trading fees. This says nothing about the user's actual wallet return. A model of wallet buying power would first subtract native operational reserves, then consider availability of the actual settlement mint and realistically liquidatable holdings. It must retain SOL inventory and USD reporting separately.
