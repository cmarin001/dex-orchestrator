import { open, rename, unlink } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { z } from "zod";

const maxBytes = 64 * 1024;
const text = z.string().min(1).max(128);
const count = z.number().int().nonnegative().safe();
const time = z.iso.datetime();
const overview = z.strictObject({
  operatingMode: text,
  chains: z.array(text).max(32),
  entriesPaused: z.boolean(),
  liveArmed: z.boolean(),
  signerState: z.enum(["normal", "reduce_only", "disarmed"]),
  openPositions: count,
  committedCents: count,
  realizedCents: z.number().int().safe(),
  equityCents: count,
  pendingReconciliation: count,
  maxRiskPct: z.number(),
  slippageBps: count,
  haltDrawdown: z.number(),
  strategies: z.array(text).max(256),
  providersEnabled: count,
});

const viewSchema = z.strictObject({
  version: z.literal(1),
  revision: text,
  session: z.uuid(),
  mode: z.enum(["paper", "live"]),
  state: z.enum(["starting", "running", "stopped"]),
  replayReady: z.boolean(),
  journalOffset: count,
  generatedAt: time,
  lastCycleAt: time.nullable(),
  intervalMs: count,
  heartbeatTimeoutMs: count,
  overview: overview.nullable(),
  audit: z.array(z.strictObject({ at: time, stage: text, status: text })).max(8),
});

export type WorkerView = z.infer<typeof viewSchema>;
export type WorkerOverview = z.infer<typeof overview>;
const viewPath = (journal: string) => journal + ".worker-view-v1.json";

export async function publishWorkerView(journal: string, value: WorkerView) {
  const data = JSON.stringify(viewSchema.parse(value)) + "\n";
  if (Buffer.byteLength(data) > maxBytes) throw new Error("WORKER_VIEW_TOO_LARGE");
  const destination = viewPath(journal);
  const temporary = destination + "." + randomUUID();
  const file = await open(temporary, "wx", 0o600);
  try {
    try {
      await file.writeFile(data);
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(temporary, destination);
  } finally {
    await unlink(temporary).catch(() => undefined);
  }
}

export async function readWorkerView(journal: string) {
  const file = await open(viewPath(journal), "r");
  try {
    const buffer = Buffer.alloc(maxBytes + 1);
    let used = 0;
    while (used < buffer.length) {
      const { bytesRead } = await file.read(buffer, used, buffer.length - used, null);
      if (!bytesRead) break;
      used += bytesRead;
    }
    if (used > maxBytes) throw new Error("WORKER_VIEW_TOO_LARGE");
    return viewSchema.parse(JSON.parse(buffer.toString("utf8", 0, used)));
  } finally {
    await file.close();
  }
}

export function workerViewReady(view: WorkerView, now = Date.now()) {
  const age = now - Date.parse(view.generatedAt);
  return view.replayReady && view.state === "running" && age >= 0 && age <= view.heartbeatTimeoutMs;
}
