// OCR asset resolution (ticket 16): the three PP-OCRv6 ONNX models + the
// CTC charset dict are hash-locked repo assets (models/manifest.json "ocr"
// section, pins recorded at intake from the public Apache upstream). Runtime
// resolution is master-copy only with SHA256 re-verification — a missing or
// mismatched file fails closed with a named error, never a download (repo
// rule 3: no network at runtime) and never a silent pass.

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface OcrModelFiles {
  det: string;
  cls: string;
  rec: string;
  dict: string;
}

export interface OcrModelSource {
  dir: string;
  /** Where the verified asset copy came from (master repo tree for now; the
   *  release/vault distribution face stays the same rules — pin + verify). */
  origin: "master";
  files: OcrModelFiles;
}

export class OcrModelUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OcrModelUnavailableError";
  }
}

export interface OcrManifestPin {
  path: string;
  sha256: string;
  repo_path: string;
}

interface OcrManifest {
  ocr?: {
    files?: OcrManifestPin[];
  };
}

const REQUIRED_REPO_PATHS: OcrModelFiles = {
  det: "PP-OCRv6_det_small.onnx",
  cls: "ch_ppocr_mobile_v2.0_cls_mobile.onnx",
  rec: "PP-OCRv6_rec_small.onnx",
  dict: "ppocrv6_dict.txt",
};

/** manifest repo_path (filename) → pipeline role. */
const REPO_PATH_ROLES: Record<string, keyof OcrModelFiles> = {
  "PP-OCRv6_det_small.onnx": "det",
  "ch_ppocr_mobile_v2.0_cls_mobile.onnx": "cls",
  "PP-OCRv6_rec_small.onnx": "rec",
  "ppocrv6_dict.txt": "dict",
};

export function sha256File(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

// Walk up from a starting directory looking for the repo master model copy
// (models/manifest.json with an ocr section + the four pinned files). Works
// for both the source tree (packages/engine/src/ocr) and compiled dist
// (packages/engine/dist/ocr) without hard-coding a depth.
export function findMasterOcrDir(fromDir: string): string | null {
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

function verifyOcrFiles(dir: string, pins: readonly OcrManifestPin[]): OcrModelFiles {
  const paths = new Map<keyof OcrModelFiles, string>();
  for (const pin of pins) {
    const role = REPO_PATH_ROLES[pin.repo_path];
    if (role === undefined) continue; // not an OCR-pipeline asset
    const path = join(dir, pin.repo_path);
    if (!existsSync(path)) {
      throw new OcrModelUnavailableError(`ocr_model_unavailable:${pin.repo_path}`);
    }
    const actual = sha256File(path);
    if (actual !== pin.sha256) {
      throw new OcrModelUnavailableError(
        `ocr_model_mismatch:${pin.repo_path}`,
      );
    }
    paths.set(role, path);
  }
  for (const key of Object.keys(REQUIRED_REPO_PATHS) as (keyof OcrModelFiles)[]) {
    if (!paths.has(key)) {
      throw new OcrModelUnavailableError(`ocr_model_unavailable:${REQUIRED_REPO_PATHS[key]}`);
    }
  }
  return {
    det: paths.get("det")!,
    cls: paths.get("cls")!,
    rec: paths.get("rec")!,
    dict: paths.get("dict")!,
  };
}

export async function resolveOcrModels(
  options: { modelsDir?: string } = {},
): Promise<OcrModelSource> {
  const dir =
    options.modelsDir ??
    findMasterOcrDir(dirname(fileURLToPath(import.meta.url)));
  if (dir === null || !existsSync(join(dir, "manifest.json"))) {
    throw new OcrModelUnavailableError("ocr_model_unavailable:no master model copy");
  }
  const manifest = JSON.parse(
    readFileSync(join(dir, "manifest.json"), "utf8"),
  ) as OcrManifest;
  const pins = manifest.ocr?.files ?? [];
  const files = verifyOcrFiles(dir, pins);
  return { dir, origin: "master", files };
}
