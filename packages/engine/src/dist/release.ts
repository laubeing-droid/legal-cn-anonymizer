// Ticket 0c: model release distribution face — manifest, pins, tag compare.
// The model release is decoupled from the application version: one JSON
// manifest (modelReleaseTag + per-file SHA-256 pins) travels separately from
// the npm package, and the runtime copies land under the user vault directory
// (models are never shipped inside the package).
// Fail-closed: any missing or mismatched file throws naming the offender,
// never degrades to a silent pass.

import { createHash } from "node:crypto";
import { createReadStream, readFileSync } from "node:fs";
import { join } from "node:path";

export const RELEASE_MANIFEST_VERSION = "1.0";
export const RELEASE_MANIFEST_NAME = "release-manifest.json";

export interface FileSpec {
  sha256: string;
  bytes: number;
}

export interface ReleaseManifest {
  manifest_version: string;
  modelReleaseTag: string;
  assets: Record<string, { files: Record<string, FileSpec> }>;
}

export interface MasterManifest {
  manifest_version: string;
  modelReleaseTag: string;
  assetId: string;
  files: Record<string, FileSpec>;
}

// Shared result shape for both distribution paths (channel pull, offline
// bundle install). pulled=false means the vault already carries a tag at
// least as new as the offered one — nothing was copied.
export interface PullResult {
  pulled: boolean;
  assetId: string;
  modelReleaseTag: string;
  targetDir: string;
  files: number;
  bytes: number;
}

const SHA256_HEX = /^[0-9a-f]{64}$/;

export async function sha256File(path: string): Promise<FileSpec> {
  const hash = createHash("sha256");
  let bytes = 0;
  const stream = createReadStream(path);
  for await (const chunk of stream) {
    hash.update(chunk);
    bytes += chunk.length;
  }
  return { sha256: hash.digest("hex"), bytes };
}

// Fail-closed directory check against pinned specs: every listed file must
// exist and match both size and SHA-256, or this throws naming the offender.
export async function verifyDirAgainstSpecs(
  dir: string,
  files: Record<string, FileSpec>,
): Promise<void> {
  for (const [name, spec] of Object.entries(files)) {
    let got: FileSpec;
    try {
      got = await sha256File(join(dir, name));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        throw new Error(`release integrity check failed for ${name}: file missing under ${dir}`);
      }
      throw err;
    }
    if (got.bytes !== spec.bytes || got.sha256 !== spec.sha256) {
      throw new Error(
        `release integrity check failed for ${name}: expected ${spec.bytes}B/${spec.sha256}, got ${got.bytes}B/${got.sha256}`,
      );
    }
  }
}

export function assertFileSpecs(files: Record<string, FileSpec>, where: string): void {
  for (const [name, spec] of Object.entries(files)) {
    if (!/^[0-9A-Za-z][0-9A-Za-z._-]*$/.test(name)) throw new Error(`${where}: invalid file name`);
    if (typeof spec?.sha256 !== "string" || !SHA256_HEX.test(spec.sha256)) {
      throw new Error(`${where}: file ${name} has an invalid sha256 pin`);
    }
    if (typeof spec?.bytes !== "number" || !Number.isSafeInteger(spec.bytes) || spec.bytes <= 0) {
      throw new Error(`${where}: file ${name} has an invalid bytes pin`);
    }
  }
}

// Validate an untrusted release manifest (channel side or bundle side) before
// any file moves: malformed shape is rejected with a named error.
export function assertReleaseManifest(value: unknown): ReleaseManifest {
  if (typeof value !== "object" || value === null) {
    throw new Error("release manifest is not an object");
  }
  const manifest = value as ReleaseManifest;
  if (manifest.manifest_version !== RELEASE_MANIFEST_VERSION) {
    throw new Error(`unsupported release manifest_version: ${String(manifest.manifest_version)}`);
  }
  if (typeof manifest.modelReleaseTag !== "string" || manifest.modelReleaseTag.length === 0) {
    throw new Error("release manifest has no modelReleaseTag");
  }
  if (!/^[0-9A-Za-z][0-9A-Za-z._-]*$/.test(manifest.modelReleaseTag)) throw new Error("invalid modelReleaseTag");
  if (typeof manifest.assets !== "object" || manifest.assets === null) {
    throw new Error("release manifest has no assets map");
  }
  for (const [assetId, asset] of Object.entries(manifest.assets)) {
    if (!/^[0-9A-Za-z][0-9A-Za-z._-]*$/.test(assetId)) throw new Error("invalid assetId");
    if (typeof asset?.files !== "object" || asset.files === null) {
      throw new Error(`release manifest asset ${assetId} has no files map`);
    }
    assertFileSpecs(asset.files, `release manifest asset ${assetId}`);
  }
  return manifest;
}

export function readMasterManifest(modelDir: string): MasterManifest {
  const raw = JSON.parse(readFileSync(join(modelDir, "manifest.json"), "utf8")) as {
    manifest_version?: string;
    modelReleaseTag?: string;
    asset_id?: string;
    files?: Record<string, FileSpec>;
  };
  if (raw.manifest_version !== "1.0") {
    throw new Error(`unsupported master manifest_version: ${String(raw.manifest_version)}`);
  }
  if (typeof raw.modelReleaseTag !== "string" || raw.modelReleaseTag.length === 0) {
    throw new Error(`master manifest at ${modelDir} has no modelReleaseTag`);
  }
  if (typeof raw.asset_id !== "string" || raw.asset_id.length === 0) {
    throw new Error(`master manifest at ${modelDir} has no asset_id`);
  }
  if (typeof raw.files !== "object" || raw.files === null) {
    throw new Error(`master manifest at ${modelDir} has no files map`);
  }
  assertFileSpecs(raw.files, `master manifest ${raw.asset_id}`);
  return {
    manifest_version: raw.manifest_version,
    modelReleaseTag: raw.modelReleaseTag,
    assetId: raw.asset_id,
    files: raw.files,
  };
}

// Ticket F7: a release manifest carries one slot per asset (the NER slot from
// ticket 0c, the PDF font slot from ticket F7 — each with its own assetId and
// SHA-256 pins under one release tag).
export function assetIds(manifest: ReleaseManifest): string[] {
  return Object.keys(manifest.assets);
}

// Named lookup of one asset slot; a manifest that does not carry the requested
// assetId fails closed with the offender named.
export function assetOf(
  manifest: ReleaseManifest,
  assetId: string,
): { assetId: string; files: Record<string, FileSpec> } {
  const asset = manifest.assets[assetId];
  if (asset === undefined) {
    throw new Error(
      `release manifest carries no asset ${assetId} (has: ${assetIds(manifest).join(", ")})`,
    );
  }
  return { assetId, files: asset.files };
}

// Build the distributable release manifest from one or more master asset
// directories: verifies every pinned file first (master drift fails closed),
// then adds each master manifest.json itself to the pin set so vault copies
// can re-verify it. All masters must carry the same modelReleaseTag — one
// release train, per-slot assets (a split tag is a named error).
export async function buildReleaseManifest(
  modelDirs: string | readonly string[],
): Promise<ReleaseManifest> {
  const dirs = Array.isArray(modelDirs) ? modelDirs : [modelDirs];
  if (dirs.length === 0) {
    throw new Error("buildReleaseManifest requires at least one master asset directory");
  }
  const assets: ReleaseManifest["assets"] = {};
  let tag: string | null = null;
  for (const modelDir of dirs) {
    const master = readMasterManifest(modelDir);
    if (tag === null) tag = master.modelReleaseTag;
    else if (tag !== master.modelReleaseTag) {
      throw new Error(
        `release manifest tag mismatch across assets: ${tag} vs ${master.modelReleaseTag} (${master.assetId})`,
      );
    }
    await verifyDirAgainstSpecs(modelDir, master.files);
    const manifestSpec = await sha256File(join(modelDir, "manifest.json"));
    assets[master.assetId] = { files: { ...master.files, "manifest.json": manifestSpec } };
  }
  return {
    manifest_version: RELEASE_MANIFEST_VERSION,
    modelReleaseTag: tag as string,
    assets,
  };
}

// Date-style tags ("26.11.28"): dot-separated numeric segment compare, so
// unpadded segments order correctly ("26.11.7" < "26.11.15"). Non-numeric
// segments fall back to lexicographic compare on the whole tag.
export function compareReleaseTags(a: string, b: string): number {
  const sa = a.split(".");
  const sb = b.split(".");
  const len = Math.max(sa.length, sb.length);
  for (let i = 0; i < len; i += 1) {
    const va = Number(sa[i] ?? 0);
    const vb = Number(sb[i] ?? 0);
    if (!Number.isFinite(va) || !Number.isFinite(vb)) {
      return a < b ? -1 : a > b ? 1 : 0;
    }
    if (va !== vb) return va < vb ? -1 : 1;
  }
  return 0;
}
