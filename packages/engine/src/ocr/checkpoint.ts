// OCR checkpoint/resume (ticket 16, the memory-container vendor's 断点续传 with the .tmm
// progress container transcribed as a mechanism: OCR results + progress live
// in a matter-side container so a long OCR task can pause and resume). Our
// container is a JSON matter record in the given directory (vault side, same
// boundary as the correction chain and the ledger): per-item results are
// appended as they complete (atomic tmp+rename), a resumed run skips the
// completed keys, and finishing the task removes the checkpoint.
//
// Fail-closed: a corrupt checkpoint (bad JSON / wrong schema / task
// mismatch / total mismatch) throws the named error; the caller decides
// whether to restart from scratch (restart = explicit, never silent).

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const CHECKPOINT_SCHEMA = "ocr-checkpoint-v1";
export const CHECKPOINT_FILENAME = "ocr-checkpoint.json";

export interface OcrCheckpointEntry<T> {
  key: string;
  result: T;
}

interface CheckpointFile<T> {
  schemaVersion: typeof CHECKPOINT_SCHEMA;
  taskId: string;
  total: number;
  completed: OcrCheckpointEntry<T>[];
  updatedAt: string;
}

export class OcrCheckpointError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OcrCheckpointError";
  }
}

export class OcrCheckpointStore<T> {
  private readonly filePath: string;
  private readonly data: CheckpointFile<T>;

  private constructor(filePath: string, data: CheckpointFile<T>) {
    this.filePath = filePath;
    this.data = data;
  }

  static open<T>(
    dir: string,
    taskId: string,
    total: number,
  ): OcrCheckpointStore<T> {
    const filePath = join(dir, CHECKPOINT_FILENAME);
    if (!existsSync(filePath)) {
      return new OcrCheckpointStore<T>(filePath, {
        schemaVersion: CHECKPOINT_SCHEMA,
        taskId,
        total,
        completed: [],
        updatedAt: new Date().toISOString(),
      });
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(filePath, "utf8"));
    } catch {
      throw new OcrCheckpointError("ocr_checkpoint_corrupt:unreadable");
    }
    const file = parsed as CheckpointFile<T>;
    if (file.schemaVersion !== CHECKPOINT_SCHEMA) {
      throw new OcrCheckpointError(`ocr_checkpoint_corrupt:schema=${String(file.schemaVersion)}`);
    }
    if (file.taskId !== taskId) {
      throw new OcrCheckpointError(`ocr_checkpoint_corrupt:task=${file.taskId}`);
    }
    if (file.total !== total) {
      throw new OcrCheckpointError(`ocr_checkpoint_corrupt:total=${file.total}`);
    }
    if (!Array.isArray(file.completed)) {
      throw new OcrCheckpointError("ocr_checkpoint_corrupt:completed");
    }
    return new OcrCheckpointStore<T>(filePath, file);
  }

  /** Open with an explicit restart policy: "fail" (default) keeps the
   *  fail-closed error, "restart" deletes the corrupt checkpoint and starts
   *  from scratch — the deletion is the caller's explicit decision. */
  static openOrRestart<T>(
    dir: string,
    taskId: string,
    total: number,
  ): OcrCheckpointStore<T> {
    try {
      return OcrCheckpointStore.open<T>(dir, taskId, total);
    } catch {
      rmSync(join(dir, CHECKPOINT_FILENAME), { force: true });
      return OcrCheckpointStore.open<T>(dir, taskId, total);
    }
  }

  get path(): string {
    return this.filePath;
  }

  completedCount(): number {
    return this.data.completed.length;
  }

  completedKeys(): Set<string> {
    return new Set(this.data.completed.map((entry) => entry.key));
  }

  resultFor(key: string): T | undefined {
    return this.data.completed.find((entry) => entry.key === key)?.result;
  }

  has(key: string): boolean {
    return this.data.completed.some((entry) => entry.key === key);
  }

  /** Append one completed item and persist (atomic tmp+rename — a crash
   *  between items loses nothing that was persisted). */
  markComplete(key: string, result: T): void {
    if (this.has(key)) return;
    this.data.completed.push({ key, result });
    this.data.updatedAt = new Date().toISOString();
    mkdirSync(dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data), "utf8");
    renameSync(tmp, this.filePath);
  }

  /** Task finished: remove the checkpoint (progress is no longer progress). */
  markFinished(): void {
    rmSync(this.filePath, { force: true });
  }
}

export interface CheckpointRunReport<T> {
  results: Map<string, T>;
  /** Items reused from the checkpoint (no OCR ran for them). */
  resumed: number;
  /** Items actually run in this invocation. */
  ran: number;
}

/** Run (or resume) a batched OCR task: items already in the checkpoint are
 *  reused untouched; each new item is persisted the moment it completes. */
export async function runWithCheckpoint<T>(
  store: OcrCheckpointStore<T>,
  items: readonly { key: string; input: Uint8Array }[],
  runItem: (input: Uint8Array) => Promise<T>,
): Promise<CheckpointRunReport<T>> {
  const results = new Map<string, T>();
  let resumed = 0;
  let ran = 0;
  for (const item of items) {
    const cached = store.resultFor(item.key);
    if (cached !== undefined) {
      results.set(item.key, cached);
      resumed += 1;
      continue;
    }
    const result = await runItem(item.input);
    store.markComplete(item.key, result);
    results.set(item.key, result);
    ran += 1;
  }
  if (results.size === store.completedCount()) {
    // Every item of the task is done — the checkpoint has served its purpose.
    store.markFinished();
  }
  return { results, resumed, ran };
}
