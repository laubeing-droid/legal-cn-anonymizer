// Signature asset resolution (ticket 18, ledger A5 "视觉：手写签名"): the
// comparison-winner YOLOS-tiny ONNX is a hash-locked repo asset
// (models/manifest.json "signature" section; HF official channel, pinned
// revision, model-line ONNX export recorded in the manifest note). Same rules
// as the OCR/face assets: master-copy resolution only with SHA256
// re-verification — a missing or mismatched file fails closed with a named
// error, never a download (repo rule 3: no network at runtime) and never a
// silent pass.
//
// The runner-up asset (vendor-packaged RT-DETR export) is recorded in the
// comparison archive for provenance but is deliberately NOT installed: zero
// detections on the shared synthetic fixture set (see
// packages/engine/eval/results/signature-comparison.json).

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface SignatureModelSource {
  dir: string;
  /** Where the verified asset copy came from (master repo tree for now; the
   *  release/vault distribution face stays the same rules — pin + verify). */
  origin: "master";
  files: { model: string };
}

export class SignatureModelUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SignatureModelUnavailableError";
  }
}

export interface SignatureManifestPin {
  path: string;
  sha256: string;
  repo_path: string;
}

interface SignatureManifest {
  signature?: {
    files?: SignatureManifestPin[];
  };
}

/** manifest repo_path (filename) → the single model slot. */
const REPO_PATH_SLOT = "signature_detection_yolos_tiny.onnx";

export function sha256File(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

// Walk up from a starting directory looking for the repo master model copy
// (models/manifest.json). Works for both the source tree
// (packages/engine/src/signature) and compiled dist (packages/engine/dist/
// signature) without hard-coding a depth.
export function findMasterSignatureDir(fromDir: string): string | null {
  let dir = resolve(fromDir);
  for (let depth = 0; depth < 8; depth += 1) {
    const candidate = join(dir, "models");
    if (existsSync(join(candidate, "manifest.json"))) return candidate;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
  return null;
}

function verifySignatureFiles(modelsDir: string, pins: readonly SignatureManifestPin[], flat = false): { model: string } {
  // Pin "path" is repo-root relative (models/signature/…, mirroring the
  // ner-cn-v3 family layout); modelsDir points at the models/ directory.
  const root = dirname(modelsDir);
  let model: string | null = null;
  for (const pin of pins) {
    if (pin.repo_path !== REPO_PATH_SLOT) continue; // not a signature-pipeline asset
    const path = flat ? join(modelsDir,pin.repo_path) : join(root, pin.path);
    if (!existsSync(path)) {
      throw new SignatureModelUnavailableError(`signature_model_unavailable:${pin.repo_path}`);
    }
    const actual = sha256File(path);
    if (actual !== pin.sha256) {
      throw new SignatureModelUnavailableError(`signature_model_mismatch:${pin.repo_path}`);
    }
    model = path;
  }
  if (model === null) {
    throw new SignatureModelUnavailableError(`signature_model_unavailable:${REPO_PATH_SLOT}`);
  }
  return { model };
}

export async function resolveSignatureModel(
  options: { modelsDir?: string } = {},
): Promise<SignatureModelSource> {
  const dir =
    options.modelsDir ??
    findMasterSignatureDir(dirname(fileURLToPath(import.meta.url)));
  if (dir === null || !existsSync(join(dir, "manifest.json"))) {
    throw new SignatureModelUnavailableError("signature_model_unavailable:no master model copy");
  }
  const manifest = JSON.parse(
    readFileSync(join(dir, "manifest.json"), "utf8"),
  ) as SignatureManifest;
  const pins = manifest.signature?.files ?? [];
  const files = verifySignatureFiles(dir, pins, (manifest as SignatureManifest & {asset_id?:string}).asset_id==='visual-perception');
  return { dir, origin: "master", files };
}
