// Main-side handle for the ner-worker thread. Owns the thread lifetime
// (lazy start, request/response round-trip, dispose). The engine records NER
// availability honestly in the receipt — rules-only until the model join
// lands in the worker (ticket 3).
//
// The worker file is resolved with a runtime extension sniff so the same
// source runs under node type stripping (.ts) and from the compiled dist
// (.js); tsc only rewrites import specifiers, not string paths.

import { Worker } from "node:worker_threads";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { WorkerRequest, WorkerResponse } from "./worker.ts";

export class NerWorkerClient {
  private worker: Worker | null = null;
  private seq = 0;
  private pending = new Map<number, (response: WorkerResponse) => void>();

  private ensureWorker(): Worker {
    if (this.worker !== null) return this.worker;
    const here = dirname(fileURLToPath(import.meta.url));
    const workerFile = join(
      here,
      import.meta.url.endsWith(".ts") ? "worker.ts" : "worker.js",
    );
    const worker = new Worker(pathToFileURL(workerFile));
    worker.on("message", (response: WorkerResponse) => {
      const settle = this.pending.get(response.id);
      if (settle !== undefined) {
        this.pending.delete(response.id);
        settle(response);
      }
    });
    const failAll = (error: Error) => {
      for (const settle of this.pending.values()) {
        settle({
          id: -1,
          ok: false,
          code: "ner_not_wired",
          message: `worker thread failed: ${error.message}`,
        });
      }
      this.pending.clear();
    };
    worker.on("error", failAll);
    worker.on("exit", () => {
      this.worker = null;
    });
    this.worker = worker;
    return worker;
  }

  call(request: Omit<WorkerRequest, "id">): Promise<WorkerResponse> {
    const id = (this.seq += 1);
    return new Promise((resolve, reject) => {
      this.pending.set(id, resolve);
      try {
        this.ensureWorker().postMessage({ ...request, id });
      } catch (error) {
        this.pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  async ping(): Promise<void> {
    const response = await this.call({ type: "ping" });
    if (!(response.ok && response.type === "pong")) {
      throw new Error(`ner-worker ping failed: ${JSON.stringify(response)}`);
    }
  }

  async dispose(): Promise<void> {
    const worker = this.worker;
    this.worker = null;
    if (worker !== null) await worker.terminate();
  }
}
