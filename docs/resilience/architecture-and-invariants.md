# Architecture and financial invariants

The current runtime is a TypeScript worker with in-process workflow coordination and a file journal. REST and MCP project state or submit commands through the control plane. Wallet adapters and reasoning adapters are composed at startup. This pass keeps existing ownership, worker/deployment topology, the pipeline and prompt contracts. Evidence comes from [the composition root](../../src/index.ts), [the pipeline](../../src/orchestrator/pipeline.ts), [the control service](../../src/control/service.ts), [the MCP listener](../../src/mcp/server.ts) and [the architecture audit](../architecture-audit.md).

```mermaid
flowchart TD
  External["Public market and chain providers"] --> Recon["Recon A, B, C"]
  Recon --> Join["Merge and Cache"]
  Join --> Scanner["Scanner and strategies"]
  Scanner --> Rug["Rug Check"]
  Rug --> Sizer["Sizer and deterministic controls"]
  Sizer --> Execute["Executor and signer boundary"]
  Execute --> Journal["Logger and durable journal"]
  Journal --> Equity["Equity Curve and positions"]
  Control["REST and MCP control plane"] --> Worker["Worker latches and command inbox"]
  Worker --> Sizer
  Worker --> Execute
  Journal --> Control
  Intelligence["Optional provider or runtime"] --> Scanner
```

The diagram represents logical dependencies. Individual deterministic routes can stop early and therefore omit downstream invocations in a run. Recon and market data adapters return observations. The worker owns command application, risk checks and reconciliation. AI participation in ranking or decisions is outside signature authority. Existing phase-three and configured Jev behavior remain subject to their current repository contracts. [Mode runtime](../../src/mode/runtime.ts) · [Wallet signer](../../src/wallet/signer.ts) · [Execution and settlement](../../src/wallet/live.ts)

## Transaction certainty

```mermaid
sequenceDiagram
    participant W as Worker
    participant J as Audit journal
    participant A as Chain adapter
    W->>W: Validate intent and authorization
    W->>J: Record intent before any submit
    W->>A: Submit through signer boundary
    alt Acknowledgment lost
      W->>J: Retain pending identity and exposure
      W->>A: Reconcile saved transaction identity
    else Confirmed result
      A-->>W: Return chain outcome
    end
    W->>J: Record confirmed settlement
    W->>W: Update portfolio once
```

The sequence summarizes the application invariant tested with a fake adapter. The complete signer also simulates, signs, records transaction identity, and checks changing authorization at separate steps. A lost acknowledgment leaves the entry blocked until reconciliation. Replaying confirmed settlement does not credit twice in the exercised fixture. An unavailable exit route leaves the actual simulated position open. Durable intent write failure stops the test submission before adapter send. [Signer](../../src/wallet/signer.ts) · [Transaction journal](../../src/logging/logger.ts) · [Campaign cases](../../tests/integration/resilience-campaign.test.ts)

## Durable and ephemeral controls

```mermaid
stateDiagram-v2
    [*] --> EntryUnarmed
    EntryUnarmed --> SessionArmed: Current-session operator command
    SessionArmed --> EntryUnarmed: Process restart or disable
    EntryUnarmed --> ReduceOnly: Emergency stop or flatten
    SessionArmed --> ReduceOnly: Emergency stop or flatten
    ReduceOnly --> Disarmed: Disarm signer
    SessionArmed --> Disarmed: Disarm signer
    EntryUnarmed --> Disarmed: Disarm signer
```

The diagram shows authority precedence for the tested control paths. The existing persisted signer states are `normal`, `reduce_only` and `disarmed`. Entry arming is separate from those states. The startup marker and durable command receipt retain session identity for audit. Completed entry-arm commands stay historical, pending commands bound to another session are rejected, and current REST status follows the latest session. Independent reduce-only policy and its adapter validation remain in force. The worker's exclusive live lock protects a shared audit path, which does not prove cross-host fencing under arbitrary storage failure. Recovery validation, strategy quarantine and paper probation are procedures in this report, with no new automated state machine implementing them. [Safety latch](../../src/control/safety.ts) · [Worker controls](../../src/control/worker.ts) · [Control reader](../../src/control/service.ts) · [Startup](../../src/index.ts)

New session metadata in durable arm records is readable by the current parser. Older workers with the previous strict command schema may reject those records and previously restored armed state on restart. Preserve original journals and keep live execution disarmed if rolling back. Rehearse any recovery from those records in an isolated copy. The native one-shot path now cannot reuse a previous approval. A sustained approval window for that path remains unverified.
