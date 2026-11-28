# Reproducibility and methodology

## Code, configuration and safety

- Commit `7892f8a5ab6f12f73cfae1255e9fe289de158b57` on clean `main` before writing this documentation. Node v20.19.6 ran the repository tests and simulations. Node v24.22.3 ran the public-data capture and workers with its environment-proxy support.
- See [configuration.json](artifacts/configuration.json) for the normalized settings and SHA-256. The fingerprint covers only the isolated experiment's non-secret configuration. It does not identify production settings. Repository-default launch required an explicit discovery input or a watchlist. The Base experiment enabled discovery without changing default chain or policy. The Solana experiment asserted a separate chain command receipt and used a five-second loop.
- Repo defaults initialize USD virtual equity at 100,000 cents, cap one position at 100 basis points of equity and allow up to five open positions. The live fee/settlement policies were unavailable. Human, AI and hybrid comparisons were short paper boots with empty provider credentials. Nothing loaded production environment files.
- No randomized strategy analysis ran. The replay is ordered by timestamp. Incidental request IDs are random application identifiers. No statistical random seed applies.
- Only Solana RPC read methods, public market GETs and Jupiter quote GETs used external services. Quotes never carried a wallet payload. Worker paper env is explicitly allowlisted. Shell proxies may make provider responses unavailable. No secrets are required to inspect the stored evidence. Repository architecture and code are unchanged.

## Re-run recorded experiments

Run these from the repository root with dependencies installed. Use Node v24.22.3 for the online harness when it needs the executor's HTTP proxy support.

```bash
npx --yes --package=node@20.19.6 -c 'npm run build && npm run lint && npm test && npm run simulate'
run=docs/simulations/2026-11-28-solana-paper
node --import tsx "$run/replay.mjs" > /tmp/solana-historical-replay.json
diff -u "$run/artifacts/historical-replay.json" /tmp/solana-historical-replay.json
node --import tsx "$run/run-worker.mjs" solana 240
node --import tsx "$run/run-worker.mjs" base 240
```

The worker harness prints an isolated temporary directory containing its audit journal, logs and inbox. The live feeds can return different markets from those below. The historical replay output is deterministic given the archived bars and checked-out strategy versions. Quote and lab outputs are snapshots, never parameters for live trading.

Re-run the targeted diagnostic with public networks reachable. It uses the stored watchlist selection while acquiring new evidence, so differences reflect market changes and provider availability as well as code.

```bash
run=docs/simulations/2026-11-28-solana-paper
lab=$(mktemp -d)
node --input-type=module -e 'import {readFileSync,writeFileSync} from "node:fs"; const [src,dst]=process.argv.slice(1); writeFileSync(dst,JSON.stringify(JSON.parse(readFileSync(src)).watchlist));' "$run/artifacts/market-quotes.json" "$lab/watch.json"
node --import tsx "$run/targeted-recon.mjs" "$lab"
```

## Public capture and data limitations

| Input | Reproduction |
| --- | --- |
| GeckoTerminal market feeds | GET `api.geckoterminal.com/api/v2/networks/solana/new_pools?page=1`, `trending_pools?page=1`, and `dexes/{orca,raydium,meteora,pump-fun}/pools?page=1` on the same network. Each returned HTTP 200. |
| DexScreener established marks and pools | GET `api.dexscreener.com/token-pairs/v1/solana/{mint}`, using canonical wSOL for the established scan. Quotes are measured separately. |
| Historical inputs | GET GeckoTerminal network/pool `ohlcv/{day,hour,minute}`. Explicitly set USD currency and base token, use a capture timestamp, then retain only closed bars. The records include HTTP outcome, identity check, timestamp and interval. Zero returns no bars, never a price. |
| Jupiter | GET `https://api.jup.ag/swap/v1/quote` with input mint, output mint, integer amount and 50 requested slippage bps. Take the exact first expected output as reverse input. Do not request a transaction or pass a signer. |
| Wallet | Use `getBalance` and `getTokenAccountsByOwner` with finalized commitment for each token program. Those raw responses and wallet-address-linked queries are excluded. Supply a locally verified public deployment address before calling it the production wallet. |
| Security | GET the RugCheck full report for three selected public mints and use finalized Solana `getAccountInfo` with `jsonParsed` for mint and token extensions. Only selected metadata, authorities, and per-pool LP result shape are retained. |

Respect endpoint rate limits and record failed responses. Preserve both observation time and event/slot time. Do not use a current quote in a prior replay window. Production event tapes, actual settlement outcomes, and costs are not available in these public inputs. The release cannot be evaluated as profitable from this archive.

[Official RPC methods](https://solana.com/docs/rpc/http) · [GeckoTerminal pool and market API](https://api.geckoterminal.com/docs/index.html) · [DexScreener API reference](https://docs.dexscreener.com/api/reference) · [Jupiter Swap v1 quote documentation](https://dev.jup.ag/api-reference/swap/v1/quote)
