// Ticket 0c: offline full-package path — one zip carrying the release
// manifest plus every pinned asset file (ticket F7: all asset slots — the NER
// model slot and the pdf-font-noto-sans-sc font slot — ride the same bundle,
// each under its own assetId prefix), for machines that never reach a
// channel. The installer verifies every entry against the manifest pins
// before anything lands in the vault; a single mismatched byte rejects the
// whole bundle and leaves the vault untouched (fail-closed).

import AdmZip from "adm-zip";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { publishNewFileSync } from '../storage.ts';
import {assertVaultPath} from '../ledger/security.ts';
import {
  assertReleaseManifest,
  assetIds,
  RELEASE_MANIFEST_NAME,
  type PullResult,
} from "./release.ts";
import {
  commitStagedReleases,
  verifyInstalledRelease,
  writeInstallRecord,
  type InstallRecord,
} from "./vault.ts";

export interface OfflineBundleInfo {
  zipPath: string;
  modelReleaseTag: string;
  /** One entry per asset slot carried by the bundle (ticket F7: multi-asset). */
  assets: { assetId: string; files: number; bytes: number }[];
  files: number;
  bytes: number;
}

export function packOfflineBundle(channelDir: string, outZipPath: string): OfflineBundleInfo {
  if(existsSync(outZipPath)) throw new Error('output_already_exists');
  const manifest = assertReleaseManifest(
    JSON.parse(readFileSync(join(channelDir, RELEASE_MANIFEST_NAME), "utf8")),
  );
  const zip = new AdmZip();
  zip.addFile(RELEASE_MANIFEST_NAME, Buffer.from(JSON.stringify(manifest, null, 2), "utf8"));
  const assets: OfflineBundleInfo["assets"] = [];
  let count = 0;
  let bytes = 0;
  for (const assetId of assetIds(manifest)) {
    const files = manifest.assets[assetId]!.files;
    let assetFiles = 0;
    let assetBytes = 0;
    for (const [name, spec] of Object.entries(files)) {
      // The channel mirrors the bundle layout: one subdirectory per assetId.
      const data=readFileSync(join(channelDir, assetId, name));
      if(data.length!==spec.bytes||createHash('sha256').update(data).digest('hex')!==spec.sha256) throw new Error('offline_pack_asset_integrity_failed');
      zip.addFile(`${assetId}/${name}`, data);
      assetFiles += 1;
      assetBytes += spec.bytes;
    }
    assets.push({ assetId, files: assetFiles, bytes: assetBytes });
    count += assetFiles;
    bytes += assetBytes;
  }
  mkdirSync(dirname(outZipPath), { recursive: true });
  publishNewFileSync(outZipPath,zip.toBuffer());
  return {
    zipPath: outZipPath,
    modelReleaseTag: manifest.modelReleaseTag,
    assets,
    files: count,
    bytes,
  };
}

// Installs every asset slot the bundle carries; the result is one PullResult
// per asset (ticket F7 multi-asset).
export async function installOfflineBundle(
  zipPath: string,
  vaultRoot: string,
): Promise<PullResult[]> {
  const zip = new AdmZip(zipPath);
  const manifestEntry = zip.getEntry(RELEASE_MANIFEST_NAME);
  if (manifestEntry === null) {
    throw new Error(`offline bundle ${zipPath} carries no ${RELEASE_MANIFEST_NAME}`);
  }
  const manifest = assertReleaseManifest(JSON.parse(manifestEntry.getData().toString("utf8")));
  const results: PullResult[] = [];
  const stages: {stagingDir:string;assetId:string;tag:string}[] = [];
  try {
  for (const assetId of assetIds(manifest)) {
    const files = manifest.assets[assetId]!.files;
    const tag = manifest.modelReleaseTag;
    const parent = join(vaultRoot, "models", assetId);
    assertVaultPath(vaultRoot,parent);
    mkdirSync(parent, {recursive:true});
    const staging = mkdtempSync(join(parent, `${tag}.staging-`));
    stages.push({stagingDir:staging,assetId,tag});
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
    results.push({ pulled: true, assetId, modelReleaseTag: tag, targetDir: join(vaultRoot,"models",assetId,tag), files: count, bytes });
  }
  await commitStagedReleases(stages, vaultRoot);
  for (const stage of stages) await verifyInstalledRelease(vaultRoot,stage.assetId,stage.tag);
  return results;
  } finally { for(const stage of stages) rmSync(stage.stagingDir,{recursive:true,force:true}); }
}
