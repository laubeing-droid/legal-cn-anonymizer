// Main-side handle for the ner-worker thread. Owns the thread lifetime
// (lazy start, request/response round-trip, dispose). Since ticket 3 the
// worker runs the real model; the engine records NER availability honestly in
// the receipt — a model-unavailable worker keeps the rules-only path with a
// named failure code, never a silent pass.
//
// The worker file is resolved with a runtime extension sniff so the same
// source runs under node type stripping (.ts) and from the compiled dist
// (.js); tsc only rewrites import specifiers, not string paths.

import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { Worker } from "node:worker_threads";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type {
  WorkerModelOptions,
  WorkerRequest,
  WorkerResponse,
} from "./worker.ts";
import type { NerSpan } from "./continuation.ts";

// Omit distributes over the request union so each call site checks against
// its own request member's keys.
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown
  ? Omit<T, K>
  : never;

export type WorkerRequestInput = DistributiveOmit<WorkerRequest, "id">;

export interface InferMeta {
  modelSource: "vault" | "master";
  modelReleaseTag: string;
  modelSha256?: string;
  pass1: { segments: number; batches: number; spans: number; inferMs: number };
  pass2: { windows: number; batches: number; spans: number; inferMs: number } | null;
  reusedBatches?: number;
  purityRejected: number;
  continuationMerged: number;
  totalMs: number;
}

export type InferSuccess = {
  ok: true;
  type: "spans";
  spans: NerSpan[];
  meta: InferMeta;
};

export type InferFailure = {
  ok: false;
  code:
    | "model_unavailable"
    | "runtime_dependency_absent"
    | "ner_inference_failed";
  message: string;
};

export type InferResult = InferSuccess | InferFailure;

// The workbench has already read the immutable snapshot. Only the digest
// and offset result travel over the review child's dedicated fork channel.
// Never send the text, rules, role ledger or approval to another review.
async function receiveStudioResult(text: string): Promise<InferResult> {
  const failure: InferFailure = { ok: false, code: "ner_inference_failed", message: "studio_inference_failed" };
  const digest = createHash("sha256").update(text).digest("hex");
  if (!process.connected || digest !== process.env.LCA_STUDIO_NER) return failure;
  delete process.env.LCA_STUDIO_NER;
  return new Promise(resolve => {
    process.channel?.ref();
    function finish(result: InferResult) {
      process.off("message", onMessage);
      process.channel?.unref();
      resolve(result);
    }
    function onMessage(reply: { digest?: string; result?: InferResult }) {
      finish(reply?.digest === digest && reply.result ? reply.result : failure);
    }
    process.once("message", onMessage);
    process.send!("studio-ner", error => { if (error) finish(failure); });
  });
}

export class NerWorkerClient {
  private worker: Worker | null = null;
  private seq = 0;
  private pending = new Map<number, (response: WorkerResponse) => void>();
  private modelOptions: WorkerModelOptions;

  constructor(modelOptions: WorkerModelOptions = {}) {
    this.modelOptions = modelOptions;
  }

  private ensureWorker(): Worker {
    if (this.worker !== null) return this.worker;
    const here = dirname(fileURLToPath(import.meta.url));
    const workerFile = join(
      here,
      import.meta.url.endsWith(".ts") ? "worker.ts" : "worker.js",
    );
    // Keep the native addon loaded for the lifetime of this process. On
    // Linux, unloading ORT with the first worker can leave the next worker
    // unable to register the addon. No session or model lives on this side.
    // The worker remains responsible for reporting missing optional ORT.
    if (process.platform === "linux") {
      try { createRequire(import.meta.url)("onnxruntime-node"); }
      catch { /* named runtime_dependency_absent is returned by the worker */ }
    }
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
          code: "ner_inference_failed",
          message: `worker thread failed: ${error.message}`,
        });
      }
      this.pending.clear();
    };
    worker.on("error", failAll);
    worker.on("exit", (code) => {
      if (this.worker !== worker) return;
      this.worker = null;
      failAll(new Error(`worker exited before response: ${code}`));
    });
    this.worker = worker;
    return worker;
  }

  call(request: WorkerRequestInput): Promise<WorkerResponse> {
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

  // Load the model eagerly (worker stays warm for the first infer call).
  async init(shareCpu = false): Promise<void> {
    const response = await this.call({ type: "init", ...(shareCpu ? { shareCpu } : {}), ...this.modelOptions });
    if (!response.ok) {
      throw new Error(`${response.code}: ${response.message}`);
    }
  }

  async infer(
    text: string,
    options: {
      seams?: readonly number[];
      secondPass?: boolean;
      shareCpu?: boolean;
      reuseBatches?: boolean;
      regions?: readonly { start: number; end: number }[];
    } = {},
  ): Promise<InferResult> {
    if (process.send && process.env.LCA_STUDIO_ORIGIN && process.env.LCA_STUDIO_NER &&
        !this.modelOptions.modelDir && !this.modelOptions.vaultRoot &&
        !options.regions && !options.seams && !options.shareCpu && options.secondPass === undefined)
      return receiveStudioResult(text);
    const response = await this.call({
      type: "infer",
      text,
      ...(options.shareCpu ? { shareCpu: true } : {}),
      ...(options.reuseBatches ? { reuseBatches: true } : {}),
      ...(options.seams !== undefined ? { seams: [...options.seams] } : {}),
      ...(options.secondPass !== undefined ? { secondPass: options.secondPass } : {}),
      ...(options.regions !== undefined
        ? { regions: options.regions.map(({ start, end }) => ({ start, end })) }
        : {}),
      ...this.modelOptions,
    });
    if (response.ok && response.type === "spans") {
      return { ok: true, type: "spans", spans: response.spans, meta: response.meta };
    }
    if (!response.ok) {
      return { ok: false, code: response.code, message: response.message };
    }
    return {
      ok: false,
      code: "ner_inference_failed",
      message: `unexpected worker response type: ${JSON.stringify(response.type)}`,
    };
  }

  async dispose(): Promise<void> {
    const worker = this.worker;
    if (worker !== null) await worker.terminate();
  }
}
