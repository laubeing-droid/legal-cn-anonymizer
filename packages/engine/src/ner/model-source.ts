// Ticket 3 model resolution through the ticket-0c vault mechanism: the runtime
// copy lives in the user vault (~/.legal-cn-anonymizer/vault, the containment
// boundary); the repo master copy (models/ner-cn-v3, manifest + SHA256 pins)
// is the fallback for development machines before a release is installed.
// Both paths re-verify every pinned file before a session is created — a
// missing or mismatched model fails closed as model_unavailable, never as a
// silent pass.

import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  defaultVaultRoot,
  latestInstalledTag,
  readInstallRecord,
  releaseDir,
  verifyInstalledRelease,
} from "../dist/vault.ts";
import { assertFileSpecs } from "../dist/release.ts";
import { verifyModelFiles, type NerManifest } from "./inference.ts";

export const NER_ASSET_ID = "ner-cn-v3";

export class ModelUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ModelUnavailableError";
  }
}

export interface NerModelSource {
  dir: string;
  origin: "vault" | "master";
  modelReleaseTag: string;
  manifest: NerManifest;
}

// Walk up from a starting directory looking for the repo master model copy.
// Works for both the source tree (packages/engine/src/ner) and the compiled
// dist (packages/engine/dist/ner) without hard-coding a depth.
export function findMasterModelDir(fromDir: string): string | null {
  let dir = resolve(fromDir);
  for (let depth = 0; depth < 8; depth += 1) {
    const candidate = join(dir, "models", NER_ASSET_ID);
    if (existsSync(join(candidate, "manifest.json"))) return candidate;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
  return null;
}

export async function resolveNerModelSource(
  options: { vaultRoot?: string; masterDir?: string } = {},
): Promise<NerModelSource> {
  try {
    const vaultRoot = options.vaultRoot ?? defaultVaultRoot();
    // An explicit --model-dir must fail on its own merits. A cached install
    // must not silently substitute for a missing or corrupt test/release copy.
    const tag = options.masterDir === undefined ? latestInstalledTag(vaultRoot, NER_ASSET_ID) : null;
    const dir = tag !== null ? releaseDir(vaultRoot, NER_ASSET_ID, tag)
      : options.masterDir ?? findMasterModelDir(dirname(fileURLToPath(import.meta.url)));
    if (!dir) throw new ModelUnavailableError("model_unavailable: missing NER files");
    if (tag !== null) await verifyInstalledRelease(vaultRoot, NER_ASSET_ID, tag);
    const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as NerManifest;
    assertFileSpecs(manifest.files, "NER manifest");
    const model = manifest.files["model_int8pc.onnx"];
    const vocab = manifest.files["vocab.txt"];
    if (!model || !vocab || !manifest.labels?.id2label) throw new Error("ner_manifest_incomplete");
    if (manifest.modelReleaseTag === "26.11.28" &&
        (model.bytes !== 152835832 || model.sha256 !== "22182b3d3b7230ddd0a52eb4762a091466ca0493caa6e4547b465d43fde0546f")) {
      throw new Error("ner_model_identity_mismatch");
    }
    if (tag === null) {
      verifyModelFiles(dir, manifest);
    } else {
      // The install record, already checked against the bytes, must cover
      // everything we are about to use, including the manifest itself.
      const record = readInstallRecord(dir);
      if (!record.files["manifest.json"] || manifest.modelReleaseTag !== tag) throw new Error("ner_install_incomplete");
      for (const [name, spec] of Object.entries(manifest.files)) {
        if (record.files[name]?.sha256 !== spec.sha256 || record.files[name]?.bytes !== spec.bytes) {
          throw new Error("ner_install_identity_mismatch");
        }
      }
    }
    return { dir, origin: tag === null ? "master" : "vault", modelReleaseTag: manifest.modelReleaseTag ?? "unpinned", manifest };
  } catch (error) {
    // Existing but malformed metadata is a broken backend, distinct from
    // first-run absence. A native JSON error may echo file bytes, so surface
    // only a stable diagnosis to the worker and CLI.
    if (error instanceof SyntaxError) throw new Error("ner_manifest_malformed");
    if (error instanceof ModelUnavailableError) throw error;
    throw new ModelUnavailableError("model_unavailable: NER files absent or integrity check failed");
  }
}

/** Sync display tag for the identity triple (ticket 25): the vault install
 *  wins, else the repo master manifest tag, else an honest "not-installed"
 *  (the first-run pull has not happened yet — never a made-up number). */
export function currentModelReleaseTag(vaultRoot?: string): string {
  const tag = latestInstalledTag(vaultRoot ?? defaultVaultRoot(), NER_ASSET_ID);
  if (tag !== null) return tag;
  const masterDir = findMasterModelDir(dirname(fileURLToPath(import.meta.url)));
  if (masterDir !== null && existsSync(join(masterDir, "manifest.json"))) {
    try {
      const manifest = JSON.parse(readFileSync(join(masterDir, "manifest.json"), "utf8")) as {
        modelReleaseTag?: unknown;
      };
      return typeof manifest.modelReleaseTag === "string" && manifest.modelReleaseTag.length > 0
        ? manifest.modelReleaseTag
        : "unpinned";
    } catch {
      return "master-unreadable";
    }
  }
  return "not-installed";
}
