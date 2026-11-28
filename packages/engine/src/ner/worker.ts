// ner-worker: the dedicated inference thread (worker_threads) of the
// main + ner-worker layout. Heavy ONNX session work lives here so the main
// thread stays responsive; the main side talks to it only through the
// request/response protocol below.
//
// Real inference wiring is ticket 3 — until then "infer" requests fail
// closed with ner_not_wired instead of pretending success.

import { parentPort } from "node:worker_threads";

export type WorkerRequest =
  | { id: number; type: "ping" }
  | { id: number; type: "infer"; text: string };

export type WorkerResponse =
  | { id: number; ok: true; type: "pong" }
  | { id: number; ok: false; code: "ner_not_wired"; message: string };

const port = parentPort;
if (!port) {
  throw new Error("ner worker entry must run inside a worker_threads Worker");
}

port.on("message", (request: WorkerRequest) => {
  if (request.type === "ping") {
    const pong: WorkerResponse = { id: request.id, ok: true, type: "pong" };
    port.postMessage(pong);
    return;
  }
  // Ticket 3 replaces this with tokenizer + session inference.
  const refusal: WorkerResponse = {
    id: request.id,
    ok: false,
    code: "ner_not_wired",
    message: "model inference is not wired into the worker yet",
  };
  port.postMessage(refusal);
});
