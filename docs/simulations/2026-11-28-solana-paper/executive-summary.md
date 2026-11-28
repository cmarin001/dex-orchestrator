# Executive summary

## Decision

The tested Solana market path is **not operationally ready for trading**. A 238-second paper worker run made zero fills. An isolated diagnostic got two genuine candidates through the scanner, then Rug Check rejected both. Solana currently has no positive sellability-evidence path through this adapter. Fixing watchlist lookup alone leaves that gate blocked. Keep live execution unarmed.

## Answers to the financial and operational questions

| Question | Evidence and answer |
| --- | --- |
| 1. Capital actually available | Production wallet and settlement mint could not be verified. Two finalized RPCs returned the same native SOL balance for the separate repository-listed candidate address. Public address identity, token coverage and the deployment blocker are described in [the wallet baseline](wallet-baseline.md). |
| 2. Sufficient economically? | Production buying power is unknown. An illustrative 1% per-position cap on the full quoted candidate liquidation value is barely above the modeled minimum only at base fees and the more favorable tested young-token route. Native SOL alone at that cap falls below that threshold. A fee increase or an ATA reserve can erase the margin. |
| 3. Opportunities discovered | Six Solana GeckoTerminal feeds returned 118 distinct pools. Five pool records passed the preliminary age, liquidity and volume thresholds. They overlap across venues and were independent research observations. The worker scanned 60 Orca rows across successful scans, with repeats possible. |
| 4. Survival by stage | Seven unique watched pools generated 245 repeated candidate attempts, all stopped by missing Recon evidence. A separate targeted test of three real pools produced two Scanner passes, two Rug Check failures, and zero downstream admissions. |
| 5. Trades | Zero natural paper fills or exits in market runs and zero strategy replay fills. The endpoint suite used seeded synthetic trades only. |
| 6–7. Gross and net P&L | Observed realized trading P&L and accrued trade fees were zero in the isolated ledgers. There was no unrealized exposure. All-in system P&L is unavailable because actual server, RPC, data and AI costs and deployment state are unknown. |
| 8–9. Best strategy and expected trade P&L | No valid ranking or expected value. Eighteen Solana-compatible standalone strategy implementations were replayed with point-in-time risk and liquidity unknown. Every trade remained blocked. |
| 10–11. Minimum size and break-even | At a 1% gross route-price improvement and the Artcoin quote ratio, modeled break-even starts at roughly 0.00323 SOL without priority or extra slippage. At 0.01 SOL, a price improvement of about 0.789% is needed with base fees, 0.990% with 10,000 lamports of priority per side, and 2.803% with 100,000. These are conditional arithmetic, not fill estimates. |
| 12. 24-hour, 7-day and 30-day outcomes | Withheld. No verified production capital, completed trades, representative cost series or adequately sampled strategy edge. One-hour and 90-day estimates are also withheld. |
| 13. Downside | The 50% price-fall model loses roughly 0.00504 SOL of a 0.01 SOL position on the reference route. A missing exit can leave the entire position unrecoverable, plus attributable fees. No probability or wallet-level loss forecast can be estimated. |
| 14. AI value | No measurable uplift. The market run had no paid provider or decision credentials, and none of the candidates cleared mandatory risk. AI fault behavior was exercised by existing integration tests. |
| 15–16. What prevents returns and what to fix first | Address Solana sellability/lock evidence and direct watchlist resolution. Then instrument two-sided quote and cost accounting and capture chronological risk/quote outcomes before optimizing strategies. |
| 17. Supported vs uncertain | Gate failures, pool IDs, quote responses, test behavior and posted ledger counts are measured. Future profitability, active deployment economics, realized slippage and strategy ranking are unknown. |
| 18–19. Next readiness gate | Continue paper-only work. Require verified wallet and production settings, separate live-equivalent risk fixtures, a prospective point-in-time record with settled paper exits and losses, and reconciled per-trade and operating cost series before considering a separately approved live pilot. |

Detailed numbers and assumptions are in [financial validation](financial-validation.md). Per-candidate and per-endpoint evidence is in [artifacts](artifacts/).
