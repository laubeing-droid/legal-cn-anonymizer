// Face asset resolution (ticket 17, ledger A4): the three YuNet ONNX files
// from the OpenCV Zoo official channel are hash-locked repo assets
// (models/manifest.json "face" section, pins recorded at intake and
// re-verified against the repo Git-LFS pointer OIDs). Same rules as the OCR
// assets: master-copy resolution only with SHA256 re-verification — a missing
// or mismatched file fails closed with a named error, never a download (repo
// rule 3: no network at runtime) and never a silent pass.
//
// Slots:
//   dynamic  — face_detection_yunet_2026may.onnx (production; dynamic H/W,
//              native-resolution inference after bottom/right /32 padding);
//   fixed640 — face_detection_yunet_2023mar.onnx (fixed 640x640 export,
//              letterboxed; byte-identical to the vendor-packaged
//              face_yunet.onnx, SHA256 cross-checked at intake);
//   int8bq   — face_detection_yunet_2023mar_int8bq.onnx (block-quantized
//              variant, block_size=64; NOT executable under onnxruntime CPU
//              EP — verified on 1.23.2 and 1.31.1 — selection fails closed).

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type FaceModelVariant = "dynamic" | "fixed640" | "int8bq";

export interface FaceModelFiles {
  dynamic: string;
  fixed640: string;
  int8bq: string;
}

export interface FaceModelSource {
  dir: string;
  /** Where the verified asset copy came from (master repo tree for now; the
   *  release/vault distribution face stays the same rules — pin + verify). */
  origin: "master";
  files: FaceModelFiles;
}

export class FaceModelUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FaceModelUnavailableError";
  }
}

export interface FaceManifestPin {
  path: string;
  sha256: string;
  repo_path: string;
}

interface FaceManifest {
  face?: {
    files?: FaceManifestPin[];
  };
}

const REQUIRED_REPO_PATHS: FaceModelFiles = {
  dynamic: "face_detection_yunet_2026may.onnx",
  fixed640: "face_detection_yunet_2023mar.onnx",
  int8bq: "face_detection_yunet_2023mar_int8bq.onnx",
};

/** manifest repo_path (filename) → slot. */
const REPO_PATH_SLOTS: Record<string, keyof FaceModelFiles> = {
  "face_detection_yunet_2026may.onnx": "dynamic",
  "face_detection_yunet_2023mar.onnx": "fixed640",
  "face_detection_yunet_2023mar_int8bq.onnx": "int8bq",
};

export function sha256File(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

// Walk up from a starting directory looking for the repo master model copy
// (models/manifest.json). Works for both the source tree
// (packages/engine/src/face) and compiled dist (packages/engine/dist/face)
// without hard-coding a depth.
export function findMasterFaceDir(fromDir: string): string | null {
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

function verifyFaceFiles(dir: string, pins: readonly FaceManifestPin[]): FaceModelFiles {
  const paths = new Map<keyof FaceModelFiles, string>();
  for (const pin of pins) {
    const slot = REPO_PATH_SLOTS[pin.repo_path];
    if (slot === undefined) continue; // not a face-pipeline asset
    const path = join(dir, pin.repo_path);
    if (!existsSync(path)) {
      throw new FaceModelUnavailableError(`face_model_unavailable:${pin.repo_path}`);
    }
    const actual = sha256File(path);
    if (actual !== pin.sha256) {
      throw new FaceModelUnavailableError(`face_model_mismatch:${pin.repo_path}`);
    }
    paths.set(slot, path);
  }
  for (const key of Object.keys(REQUIRED_REPO_PATHS) as (keyof FaceModelFiles)[]) {
    if (!paths.has(key)) {
      throw new FaceModelUnavailableError(`face_model_unavailable:${REQUIRED_REPO_PATHS[key]}`);
    }
  }
  return {
    dynamic: paths.get("dynamic")!,
    fixed640: paths.get("fixed640")!,
    int8bq: paths.get("int8bq")!,
  };
}

export async function resolveFaceModels(
  options: { modelsDir?: string } = {},
): Promise<FaceModelSource> {
  const dir =
    options.modelsDir ??
    findMasterFaceDir(dirname(fileURLToPath(import.meta.url)));
  if (dir === null || !existsSync(join(dir, "manifest.json"))) {
    throw new FaceModelUnavailableError("face_model_unavailable:no master model copy");
  }
  const manifest = JSON.parse(
    readFileSync(join(dir, "manifest.json"), "utf8"),
  ) as FaceManifest;
  const pins = manifest.face?.files ?? [];
  const files = verifyFaceFiles(dir, pins);
  return { dir, origin: "master", files };
}
