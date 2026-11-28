// Ticket 0c: offline full-package path — one zip carrying the release
// manifest plus every pinned model file, for machines that never reach a
// channel. The installer verifies every entry against the manifest pins
// before anything lands in the vault; a single mismatched byte rejects the
// whole bundle and leaves the vault untouched (fail-closed).

import AdmZip from "adm-zip";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  assertReleaseManifest,
  RELEASE_MANIFEST_NAME,
  singleAsset,
  type PullResult,
} from "./release.ts";
import {
  commitStagedRelease,
  verifyInstalledRelease,
  writeInstallRecord,
  type InstallRecord,
} from "./vault.ts";

export interface OfflineBundleInfo {
  zipPath: string;
  modelReleaseTag: string;
  assetId: string;
  files: number;
  bytes: number;
}

export function packOfflineBundle(channelDir: string, outZipPath: string): OfflineBundleInfo {
  const manifest = assertReleaseManifest(
    JSON.parse(readFileSync(join(channelDir, RELEASE_MANIFEST_NAME), "utf8")),
  );
  const { assetId, files } = singleAsset(manifest);
  const zip = new AdmZip();
  zip.addFile(RELEASE_MANIFEST_NAME, Buffer.from(JSON.stringify(manifest, null, 2), "utf8"));
  let count = 0;
  let bytes = 0;
  for (const [name, spec] of Object.entries(files)) {
    zip.addFile(`${assetId}/${name}`, readFileSync(join(channelDir, name)));
    count += 1;
    bytes += spec.bytes;
  }
  mkdirSync(dirname(outZipPath), { recursive: true });
  zip.writeZip(outZipPath);
  return {
    zipPath: outZipPath,
    modelReleaseTag: manifest.modelReleaseTag,
    assetId,
    files: count,
    bytes,
  };
}

export async function installOfflineBundle(zipPath: string, vaultRoot: string): Promise<PullResult> {
  const zip = new AdmZip(zipPath);
  const manifestEntry = zip.getEntry(RELEASE_MANIFEST_NAME);
  if (manifestEntry === null) {
    throw new Error(`offline bundle ${zipPath} carries no ${RELEASE_MANIFEST_NAME}`);
  }
  const manifest = assertReleaseManifest(JSON.parse(manifestEntry.getData().toString("utf8")));
  const { assetId, files } = singleAsset(manifest);
  const tag = manifest.modelReleaseTag;
  const staging = join(vaultRoot, "models", assetId, `${tag}.staging`);
  let count = 0;
  let bytes = 0;
  try {
    mkdirSync(staging, { recursive: true });
    for (const [name, spec] of Object.entries(files)) {
      const fileEntry = zip.getEntry(`${assetId}/${name}`);
      if (fileEntry === null) {
        throw new Error(`offline bundle is missing pinned entry ${assetId}/${name}`);
      }
      const data = fileEntry.getData();
      const sha256 = createHash("sha256").update(data).digest("hex");
      if (data.length !== spec.bytes || sha256 !== spec.sha256) {
        throw new Error(
          `offline bundle integrity check failed for ${assetId}/${name}: expected ${spec.bytes}B/${spec.sha256}, got ${data.length}B/${sha256}`,
        );
      }
      writeFileSync(join(staging, name), data);
      count += 1;
      bytes += spec.bytes;
    }
    const record: InstallRecord = {
      assetId,
      modelReleaseTag: tag,
      files,
      installedAt: new Date().toISOString(),
    };
    writeInstallRecord(staging, record);
  } catch (err) {
    rmSync(staging, { recursive: true, force: true });
    throw err;
  }
  const targetDir = commitStagedRelease(staging, vaultRoot, assetId, tag);
  await verifyInstalledRelease(vaultRoot, assetId, tag);
  return { pulled: true, assetId, modelReleaseTag: tag, targetDir, files: count, bytes };
}
