// Seal asset resolution (ticket 19, ledger A6 "视觉：印章"): the seal-text
// detector is the official PaddleOCR PP-OCRv4_mobile_seal_det converted once
// on the model line (Paddle inference → ONNX via paddle2onnx) and hash-locked
// as a repo asset (models/manifest.json "seal" section). Same rules as the
// OCR/face/signature assets: master-copy resolution only with SHA256
// re-verification — a missing or mismatched file fails closed with a named
// error, never a download (repo rule 3: no network at runtime) and never a
// silent pass.

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface SealModelSource {
  dir: string;
  /** Where the verified asset copy came from (master repo tree for now; the
   *  release/vault distribution face stays the same rules — pin + verify). */
  origin: "master";
  files: { model: string };
}

export class SealModelUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SealModelUnavailableError";
  }
}

export interface SealManifestPin {
  path: string;
  sha256: string;
  repo_path: string;
}

interface SealManifest {
  seal?: {
    files?: SealManifestPin[];
  };
}

/** manifest repo_path (filename) → the single model slot. */
const REPO_PATH_SLOT = "seal_detection_ppocrv4_mobile.onnx";

export function sha256File(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

// Walk up from a starting directory looking for the repo master model copy
// (models/manifest.json). Works for both the source tree
// (packages/engine/src/seal) and compiled dist (packages/engine/dist/seal)
// without hard-coding a depth.
export function findMasterSealDir(fromDir: string): string | null {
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

function verifySealFiles(modelsDir: string, pins: readonly SealManifestPin[], flat = false): { model: string } {
  // Pin "path" is repo-root relative (models/seal/…, mirroring the
  // ner-cn-v3/signature family layout); modelsDir points at the models/
  // directory.
  const root = dirname(modelsDir);
  let model: string | null = null;
  for (const pin of pins) {
    if (pin.repo_path !== REPO_PATH_SLOT) continue; // not a seal-pipeline asset
    const path = flat ? join(modelsDir,pin.repo_path) : join(root, pin.path);
    if (!existsSync(path)) {
      throw new SealModelUnavailableError(`seal_model_unavailable:${pin.repo_path}`);
    }
    const actual = sha256File(path);
    if (actual !== pin.sha256) {
      throw new SealModelUnavailableError(`seal_model_mismatch:${pin.repo_path}`);
    }
    model = path;
  }
  if (model === null) {
    throw new SealModelUnavailableError(`seal_model_unavailable:${REPO_PATH_SLOT}`);
  }
  return { model };
}

export async function resolveSealModel(
  options: { modelsDir?: string } = {},
): Promise<SealModelSource> {
  const dir =
    options.modelsDir ??
    findMasterSealDir(dirname(fileURLToPath(import.meta.url)));
  if (dir === null || !existsSync(join(dir, "manifest.json"))) {
    throw new SealModelUnavailableError("seal_model_unavailable:no master model copy");
  }
  const manifest = JSON.parse(
    readFileSync(join(dir, "manifest.json"), "utf8"),
  ) as SealManifest;
  const pins = manifest.seal?.files ?? [];
  const files = verifySealFiles(dir, pins, (manifest as SealManifest & {asset_id?:string}).asset_id==='visual-perception');
  return { dir, origin: "master", files };
}
