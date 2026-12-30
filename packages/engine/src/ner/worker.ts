// ner-worker: the dedicated inference thread (worker_threads) of the
// main + ner-worker layout. Heavy ONNX session work lives here so the main
// thread stays responsive; the main side talks to it only through the
// request/response protocol below.
//
// Ticket 3 wires the real model in: the ner-cn-v3 slot resolves through the
// 0c vault mechanism (vault install first, repo master copy as development
// fallback), every pinned file is re-verified before the session is created,
// and inference runs the full ticket-3 pipeline (sentence split, batch 16
// dynamic padding, purity gate, second pass, continuation/page-seam stitch).
// Failure is fail-closed with a named code — never a silent pass.

import { join } from "node:path";
import { parentPort } from "node:worker_threads";
import { BertWordPieceTokenizer } from "./tokenizer.ts";
import {
  RuntimeDependencyError,
  createNerSession,
} from "./inference.ts";
import {
  ModelUnavailableError,
  resolveNerModelSource,
} from "./model-source.ts";
import { runNerPipeline, type NerContext, type NerPipelineOptions } from "./pipeline.ts";
import type { NerSpan } from "./continuation.ts";

export interface WorkerModelOptions {
  /** Explicit model directory override (bypasses vault/master resolution). */
  modelDir?: string;
  /** A visual review shares the two-core budget with image processing. */
  shareCpu?: boolean;
  /** Vault root override (tests use temp vaults). */
  vaultRoot?: string;
}

export type WorkerRequest =
  | { id: number; type: "ping" }
  | { id: number; type: "init"; modelDir?: string; vaultRoot?: string; shareCpu?: boolean }
  | {
      id: number;
      type: "infer";
      text: string;
      seams?: number[];
      secondPass?: boolean;
      shareCpu?: boolean;
      reuseBatches?: boolean;
      /** Starting a new document on a warm desktop session. */
      verifySource?: boolean;
      regions?: { start: number; end: number }[];
      modelDir?: string;
      vaultRoot?: string;
    };

export type WorkerFailureCode =
  | "model_unavailable"
  | "runtime_dependency_absent"
  | "ner_inference_failed";

export type WorkerResponse =
  | { id: number; ok: true; type: "pong" }
  | {
      id: number;
      ok: true;
      type: "ready";
      modelSource: "vault" | "master";
      modelReleaseTag: string;
    }
  | {
      id: number;
      ok: true;
      type: "spans";
      /** Document-offset spans; surfaces never cross this boundary. */
      spans: NerSpan[];
      meta: {
        modelSource: "vault" | "master";
        modelReleaseTag: string;
        modelSha256?: string;
        pass1: { segments: number; batches: number; spans: number; inferMs: number };
        pass2: { windows: number; batches: number; spans: number; inferMs: number } | null;
        reusedBatches?: number;
        purityRejected: number;
        continuationMerged: number;
        totalMs: number;
      };
    }
  | { id: number; ok: false; code: WorkerFailureCode; message: string };

// Concurrent first calls must share both verification and native session
// construction. A failed load is retriable, never a cached success.
let loading: Promise<NerContext> | null = null;
let activeSource: string | undefined;
let verifiedFiles: string | undefined;
function ensureContext(options: WorkerModelOptions): Promise<NerContext> {
  const requestedSource = JSON.stringify([options.modelDir, options.vaultRoot]);
  if (loading && activeSource !== requestedSource) {
    // A warmed worker belongs to its selected source. A subsequent explicit
    // model choice cannot silently reuse an unrelated cached session.
    throw new ModelUnavailableError("model_unavailable: NER worker source changed");
  }
  activeSource = requestedSource;
  return loading ??= loadContext(options).catch(error => {
    loading = null;
    activeSource = undefined;
    throw error;
  });
}

async function loadContext(modelOptions: WorkerModelOptions): Promise<NerContext> {
  const source = await resolveNerModelSource({
    vaultRoot: modelOptions.vaultRoot,
    masterDir: modelOptions.modelDir,
  });
  const { manifest } = source;
  const tokenizer = new BertWordPieceTokenizer(join(source.dir, "vocab.txt"), {
    doLowerCase: true,
    tokenizeChineseChars: true,
  });
  const session = await createNerSession(source.dir, modelOptions.shareCpu);
  verifiedFiles = JSON.stringify(source);
  return {
    session,
    tokenizer,
    id2label: manifest.labels.id2label,
    modelSource: source.origin,
    modelReleaseTag: source.modelReleaseTag,
    modelSha256: manifest.files["model_int8pc.onnx"].sha256,
  };
}

const port = parentPort;
if (!port) {
  throw new Error("ner worker entry must run inside a worker_threads Worker");
}

port.on("message", (request: WorkerRequest) => {
  void (async () => {
    try {
      if (request.type === "ping") {
        const pong: WorkerResponse = { id: request.id, ok: true, type: "pong" };
        port.postMessage(pong);
        return;
      }
      if (request.type === "init") {
        const ctx = await ensureContext(request);
        const ready: WorkerResponse = {
          id: request.id,
          ok: true,
          type: "ready",
          modelSource: ctx.modelSource,
          modelReleaseTag: ctx.modelReleaseTag,
        };
        port.postMessage(ready);
        return;
      }
      const verifyAgain = request.verifySource && loading !== null;
      const ctx = await ensureContext(request);
      if (verifyAgain) {
        // A warm session must not conceal a damaged or replaced installation.
        const source = await resolveNerModelSource({ masterDir: request.modelDir, vaultRoot: request.vaultRoot });
        if (JSON.stringify(source) !== verifiedFiles)
          throw new ModelUnavailableError("model_unavailable: NER release changed");
      }
      const options: NerPipelineOptions = {
        seams: request.seams,
        secondPass: request.secondPass,
        reuseBatches: request.reuseBatches,
        ...(request.regions !== undefined ? { regions: request.regions } : {}),
      };
      const result = await runNerPipeline(request.text, ctx, options);
      const response: WorkerResponse = {
        id: request.id,
        ok: true,
        type: "spans",
        spans: result.spans,
        meta: { ...result.meta },
      };
      port.postMessage(response);
    } catch (error) {
      const code: WorkerFailureCode =
        error instanceof ModelUnavailableError
          ? "model_unavailable"
          : error instanceof RuntimeDependencyError
            ? "runtime_dependency_absent"
            : "ner_inference_failed";
      const failure: WorkerResponse = {
        id: "id" in request ? request.id : -1,
        ok: false,
        code,
        message: error instanceof Error ? error.message : String(error),
      };
      port.postMessage(failure);
    }
  })();
});
