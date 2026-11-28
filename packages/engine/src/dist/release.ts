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
  if (typeof manifest.assets !== "object" || manifest.assets === null) {
    throw new Error("release manifest has no assets map");
  }
  for (const [assetId, asset] of Object.entries(manifest.assets)) {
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

// This ticket ships one asset slot per release manifest (the NER slot);
// future assets join as their own master manifests and channels.
export function singleAsset(
  manifest: ReleaseManifest,
): { assetId: string; files: Record<string, FileSpec> } {
  const ids = Object.keys(manifest.assets);
  if (ids.length !== 1) {
    throw new Error(`release manifest must carry exactly one asset slot, got: ${ids.join(", ")}`);
  }
  return { assetId: ids[0], files: manifest.assets[ids[0]].files };
}

// Build the distributable release manifest from the master model directory:
// verifies the pinned files first (master drift fails closed), then adds the
// master manifest.json itself to the pin set so vault copies can re-verify it.
export async function buildReleaseManifest(modelDir: string): Promise<ReleaseManifest> {
  const master = readMasterManifest(modelDir);
  await verifyDirAgainstSpecs(modelDir, master.files);
  const manifestSpec = await sha256File(join(modelDir, "manifest.json"));
  return {
    manifest_version: RELEASE_MANIFEST_VERSION,
    modelReleaseTag: master.modelReleaseTag,
    assets: {
      [master.assetId]: { files: { ...master.files, "manifest.json": manifestSpec } },
    },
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
