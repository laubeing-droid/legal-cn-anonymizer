// One in-flight text snapshot, just like the workbench processing queue.
// Waiting review panels only keep their own results and ledger. A different
// format, cancellation, model error, idle timeout or close releases ORT.
import type { ChildProcess } from "node:child_process";
import { NerWorkerClient, type InferResult } from "../ner/client.ts";
import { sha } from "./edition.ts";

export class StudioNer {
  private client?: NerWorkerClient;
  private idle?: NodeJS.Timeout;
  private active?: ChildProcess;
  private readonly root: string;

  constructor(root: string) { this.root = root; }

  release() {
    clearTimeout(this.idle);
    this.active = undefined;
    void this.client?.dispose();
    this.client = undefined;
  }

  start(child: ChildProcess, text: string) {
    clearTimeout(this.idle);
    if (this.active) this.release();
    this.active = child;
    const digest = sha(text);
    const client = this.client ??= new NerWorkerClient();
    const failure: InferResult = { ok: false, code: "ner_inference_failed", message: "studio_inference_failed" };
    // Overlap loading and inference with CLI startup. Use per-call batch
    // deduplication only, never the same-document cache across materials.
    const ready = client.call({ type: "infer", text, vaultRoot: this.root, verifySource: true })
      .then((r): InferResult => {
        if (!r.ok) return { ...failure, code: r.code };
        if (r.type !== "spans") return failure;
        return { ok: true, type: "spans", spans: r.spans, meta: r.meta };
      }).catch(() => failure);
    child.once("close", () => { if (this.active === child) this.release(); });
    child.once("message", async message => {
      if (message !== "studio-ner") {
        if (this.active === child) this.release();
        return;
      }
      const result = await ready;
      if (this.active !== child || !child.connected) return;
      this.active = undefined;
      if (result.ok) this.idle = setTimeout(() => this.release(), 30_000).unref();
      else this.release();
      child.send({ digest, result }, error => { if (error) child.kill(); });
    });
  }
}
