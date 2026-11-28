# Incident response and financial recovery

Technical restoration means replay and current authority agree with verified transactions and inventory. Recovered capital means later net equity reaches a chosen prior baseline. Either can happen without the other.

```mermaid
flowchart TD
  Detect["Detect fault and scope"] --> Hold["Halt entries and retain reservations"]
  Hold --> Match["Reconcile exact intent and asset identity"]
  Match --> Certain{"Outcome and inventory certain?"}
  Certain -->|No| Escalate["Keep exposure visible and alert"]
  Certain -->|Yes| Exit{"Authorized reduce-only route?"}
  Exit -->|No| Escalate
  Exit -->|Yes| Settle["Validate quote, simulate, reconcile"]
  Settle --> Evaluate["Review root cause and reconcile costs"]
  Evaluate --> Paper["Independent review and paper probation"]
```

| Condition | Immediate decision | Recovery gate |
| --- | --- | --- |
| Send timed out or acknowledgment missing | Keep the original transaction identity and reserve. Reconcile before considering any replacement | Chain evidence or explicit expiry with chain-specific policy. The mock run proves preservation for one pending flow |
| Crash with an existing latch | Restore journal and latch before accepting commands. Check signer and inventory independently | A restart or queued resume does not clear the exercised protective latch |
| Exit route missing | Keep the position open, record the failed quote and remaining exposure, and escalate | A new route must bind the actual inventory, asset and intent. Validity, cost, liquidity, impact and minimum output must pass |
| Protective stop, target or trailing condition | Treat the trigger as an exit request. Recheck quote, inventory and independent authorization | Only observed confirmation changes settlement. No assumed stop-price fill |
| Operator-authorized partial exit | Confirm amount, slippage, fee budget and residual size are permitted. Reconcile before another leg | Each leg must settle once and preserve verified residual exposure. Venue-level availability is unverified |
| Audit write fails | Halt affected submissions. Retain original logs and report unresolved state | Writable durable state, replay verification and independent inventory consistency before resumption |
| Confirmed capital loss | Compute spendable equity after reserves, quarantine the strategy and record the cause | Versioned paper probation, independent review and evidence of robust after-cost expectancy. Future live operation requires a separate decision |

Measure confirmation delay, recovery time to verified inventory, unaccounted transactions, alert delivery, clock drift and audit durability separately. The TAP run records local case duration, which does not establish operational SLOs, RTO or RPO. Shared storage faults, host crashes and concurrent worker contention remain open.

The required gain to restore an equity high-water mark is `highWater / currentEquity - 1` for positive current equity. Compare any recovery proposal against remaining in cash after recurring costs. A safe exit may remain unavailable, losses can deepen, and permanent impairment is possible. The campaign has insufficient evidence for recovery-time or non-recovery probabilities. There is no automated return-to-live, session approval reuse, or automatic strategy promotion in this campaign.
