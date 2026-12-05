import { z } from "zod";
import { tradeKey } from "../../schemas/common.js";
import { isClose, type JournalEvent } from "../logging/types.js";
import { executionAttribution, type ExecutionAttribution } from "./owner-contract.js";

const attributed = z.object({ coordinator: executionAttribution });
const walletAttempt = z.object({ event: z.enum(["signed", "withheld"]), run_id: z.string(), identifier: z.object({ id: z.string() }) });

export function ownerEvidence(events: readonly JournalEvent[], coordinator: ExecutionAttribution) {
  const matches = (value: ExecutionAttribution | undefined) =>
    value?.request_id === coordinator.request_id && value.actor === coordinator.actor;
  let intent: JournalEvent | undefined;
  let result: JournalEvent | undefined;
  let exit: JournalEvent | undefined;
  for (const event of events) {
    if (event.stage === "owner_exit_requested" && matches(executionAttribution.safeParse(event.detail).data)) exit = event;
    if (!matches(attributed.safeParse(event.detail).data?.coordinator)) continue;
    if (event.stage === "live_intent") intent = event;
    if (event.stage === "owner_quote" || event.stage === "owner_reconcile" || event.status === "paper_fill" || event.status === "paper_close") result = event;
  }
  const settled = intent && events.findLast(event => event.stage === "live_settled" &&
    event.identity?.run_id === intent.identity?.run_id);
  const tx = intent && events.findLast(event => event.stage === "wallet" &&
    walletAttempt.safeParse(event.detail).data?.run_id === intent.identity?.run_id);
  const attempt = walletAttempt.safeParse(tx?.detail).data;
  const closedElsewhere = exit?.position && events.some(event => event.position && isClose(event.status) && !event.remaining_position &&
    tradeKey(event.position) === tradeKey(exit.position!));
  return { intent, result, exit, settled, closedElsewhere, txHash: attempt?.event === "signed" ? attempt.identifier.id : null };
}
