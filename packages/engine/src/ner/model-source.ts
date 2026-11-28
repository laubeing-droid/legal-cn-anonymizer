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
  releaseDir,
  verifyInstalledRelease,
} from "../dist/vault.ts";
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
  const vaultRoot = options.vaultRoot ?? defaultVaultRoot();
  const tag = latestInstalledTag(vaultRoot, NER_ASSET_ID);
  if (tag !== null) {
    // 0c doctor primitive: re-verify the installed release from the vault side
    // (fail-closed on any pin mismatch).
    await verifyInstalledRelease(vaultRoot, NER_ASSET_ID, tag);
    const dir = releaseDir(vaultRoot, NER_ASSET_ID, tag);
    return { dir, origin: "vault", modelReleaseTag: tag };
  }

  const masterDir =
    options.masterDir ??
    findMasterModelDir(dirname(fileURLToPath(import.meta.url)));
  if (masterDir !== null && existsSync(join(masterDir, "manifest.json"))) {
    const manifest = JSON.parse(
      readFileSync(join(masterDir, "manifest.json"), "utf8"),
    ) as NerManifest;
    verifyModelFiles(masterDir, manifest);
    return {
      dir: masterDir,
      origin: "master",
      modelReleaseTag: String(manifest.modelReleaseTag ?? "unpinned"),
    };
  }

  throw new ModelUnavailableError(
    `model_unavailable: no vault install and no master copy for ${NER_ASSET_ID}`,
  );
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
