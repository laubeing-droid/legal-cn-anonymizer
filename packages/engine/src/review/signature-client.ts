// ORT runs native inference synchronously inside setImmediate. A single
// document-owned thread keeps that long call off the panel's event loop
// without creating a session per page or changing thresholds/inputs.
import { Worker } from "node:worker_threads";
import type { SignatureDetectResult, SignatureSession } from "../signature/detect.ts";

export type SignatureReader = Pick<SignatureSession, "modelOrigin" | "dispose"> & {
  detect(image: Uint8Array): Promise<SignatureDetectResult>;
};
type Reply = { id: number; result?: SignatureDetectResult; origin?: string; failed?: boolean };

export async function openSignatureWorker(options: { modelsDir?: string }): Promise<SignatureReader> {
  const path = import.meta.url.endsWith(".ts") ? "./signature-worker.ts" : "./signature-worker.js";
  const worker = new Worker(new URL(path, import.meta.url), { workerData: options });
  const ready = Promise.withResolvers<Reply>();
  const pending = new Map([[0, ready]]);
  let next = 1, stopped = false;
  const fail = () => {
    stopped = true;
    for (const { reject } of pending.values()) reject(Error("visual_signature_worker_failed"));
    pending.clear();
  };
  worker.on("error", fail);
  worker.on("exit", fail);
  worker.on("messageerror", fail);
  worker.on("message", (reply: Reply) => {
    const item = pending.get(reply.id);
    if (!item) return fail();
    pending.delete(reply.id);
    if (reply.failed) item.reject(Error("visual_signature_detection_failed"));
    else item.resolve(reply);
  });
  function call(image?: Uint8Array) {
    if (stopped) throw Error("visual_signature_worker_closed");
    const id = next++;
    // Copy only the PNG payload. The main thread still needs the original
    // bytes for OCR, preview, explicit decisions and final verification.
    worker.postMessage({ id, image });
    const item = Promise.withResolvers<Reply>();
    pending.set(id, item);
    return item.promise;
  }
  try {
    const { origin } = await ready.promise;
    if (origin !== "master") throw Error("visual_signature_worker_start_failed");
    return {
      modelOrigin: origin,
      async detect(image) {
        const { result } = await call(image);
        if (!result) throw Error("visual_signature_detection_failed");
        return result;
      },
      async dispose() {
        try { if (!stopped) await call(); }
        finally { await worker.terminate(); }
      },
    };
  } catch (error) {
    await worker.terminate();
    throw error;
  }
}
