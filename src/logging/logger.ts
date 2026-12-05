import { createReadStream } from "node:fs";
import { isFill, isClose } from "./types.js";
import { tradeKey } from "../../schemas/common.js";
import { mkdir, open, stat } from "node:fs/promises";
import { dirname } from "node:path";
import { SystemError } from "../orchestrator/errors.js";
import type { Position } from "../state/positions.js";
import { log, observe } from "./operational.js";
import { auditSchema } from "./types.js";
import type { AuditEvent, JournalEvent } from "./types.js";

export type Audit = (event: AuditEvent) => Promise<void>;

export function fileAudit(path: string, onCommit?: (event: JournalEvent, journalOffset: () => Promise<number>) => Promise<void>): Audit {
  let queue = Promise.resolve();
  return (event) => {
    queue = queue.then(() => observe("audit.append", { stage: event.stage, gap_count: event.gaps.length,
      run_id: event.identity?.run_id, chain: event.identity?.chain }, async () => {
      await mkdir(dirname(path), { recursive: true });
      const file = await open(path, "a", 0o600);
      try {
        const record = { ...event, at: new Date().toISOString() };
        await file.writeFile(JSON.stringify(record) + "\n");
        await file.sync();
        await onCommit?.(record, async () => (await stat(path)).size).catch(() => {
          log("warn", "worker.view_publish_failed", { stage: event.stage });
        });
      } finally {
        await file.close();
      }
    })).catch((cause: unknown) => { throw new SystemError("Audit append failed", { cause }); });
    return queue;
  };
}

export async function readJournal(path: string, allowPendingAppend = false) {
  return observe("audit.read", {}, () => loadJournal(path, allowPendingAppend));
}

async function loadJournal(path: string, allowPendingAppend: boolean) {
  const rows: JournalEvent[] = [];
  for await (const row of streamJournal(path, allowPendingAppend)) rows.push(row);
  return rows;
}

const maxRecordBytes = 16 * 1024 * 1024;

/** Forward-only recovery reader. Keep the incomplete last record out of replay. */
export async function* streamJournal(path: string, allowPendingAppend = false): AsyncGenerator<JournalEvent> {
  const input = createReadStream(path, {highWaterMark:64 * 1024});
  let pieces: Buffer[] = [];
  let size = 0;
  try {
    for await (const value of input) {
      const chunk: Buffer = value;
      let start = 0;
      while (start < chunk.length) {
        const newline = chunk.indexOf(10,start);
        const end = newline < 0 ? chunk.length : newline;
        if (end > start) {
          size += end - start;
          if (size > maxRecordBytes) throw new SystemError("Audit record exceeds reader limit");
          pieces.push(chunk.subarray(start,end));
        }
        if (newline < 0) break;
        if (size) yield auditSchema.parse(JSON.parse(Buffer.concat(pieces,size).toString("utf8")) as unknown);
        pieces = [];
        size = 0;
        start = end+1;
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return;
  } finally {
    input.destroy();
  }
  if (size && !allowPendingAppend) throw new SystemError("Incomplete audit record");
  if (size) log("debug", "audit.pending_append");
}

export async function replayPositions(path: string): Promise<Position[]> {
  const open = new Map<string, Position>();
  for await (const event of streamJournal(path)) {
    if (!isFill(event.status) && !isClose(event.status)) continue;
    if (!event.position) throw new SystemError("Missing paper position");
    if (isFill(event.status)) open.set(tradeKey(event.position), event.position);
    else if (event.remaining_position) open.set(tradeKey(event.position),event.remaining_position);
    else open.delete(tradeKey(event.position));
  }
  return [...open.values()];
}
