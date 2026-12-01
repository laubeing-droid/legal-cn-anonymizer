// Ticket 0c: first-run pull of model releases into the user vault.
// The channel is a directory serving release-manifest.json plus the pinned
// files (a local mirror stands in for the remote channel in tests; the
// owner-decided channel shape is wired with the packaging ticket).
// Pull is stream-copy with on-the-fly SHA-256 verification, staged under the
// vault and renamed into place only after every pin matches. A tag already
// current (or newer) in the vault skips the copy, so calling this on every
// startup is safe — this is the first-run pull plus the independent model
// hot-update path (model releases never ride application version bumps).

import { createHash } from "node:crypto";
import {
  createReadStream,
  createWriteStream,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { once } from "node:events";
import { join } from "node:path";
import {assertVaultPath} from '../ledger/security.ts';
import {
  assertReleaseManifest,
  assetOf,
  compareReleaseTags,
  RELEASE_MANIFEST_NAME,
  type FileSpec,
  type PullResult,
} from "./release.ts";
import {
  commitStagedRelease,
  latestInstalledTag,
  releaseDir,
  verifyInstalledRelease,
  writeInstallRecord,
  type InstallRecord,
} from "./vault.ts";

// Stream-copy one file while hashing it; size or digest mismatch against the
// pin aborts the copy with a named error before anything is committed.
async function copyVerified(src: string, dst: string, spec: FileSpec): Promise<void> {
  const hash = createHash("sha256");
  const input = createReadStream(src);
  const output = createWriteStream(dst);
  let bytes = 0;
  try {
    for await (const chunk of input) {
      hash.update(chunk);
      bytes += chunk.length;
      if (!output.write(chunk)) await once(output, "drain");
    }
    output.end();
    await once(output, "finish");
  } catch (err) {
    input.destroy();
    output.destroy();
    throw err;
  }
  const sha256 = hash.digest("hex");
  if (bytes !== spec.bytes || sha256 !== spec.sha256) {
    throw new Error(
      `channel integrity check failed for ${src}: expected ${spec.bytes}B/${spec.sha256}, got ${bytes}B/${sha256}`,
    );
  }
}

// Channel layout (ticket F7): release-manifest.json at the root, pinned files
// under one subdirectory per assetId (assets never share a file namespace).
export async function pullRelease(
  channelDir: string,
  vaultRoot: string,
  assetId: string,
): Promise<PullResult> {
  const manifest = assertReleaseManifest(
    JSON.parse(readFileSync(join(channelDir, RELEASE_MANIFEST_NAME), "utf8")),
  );
  const { files } = assetOf(manifest, assetId);

  const current = latestInstalledTag(vaultRoot, assetId);
  if (current !== null && compareReleaseTags(current, manifest.modelReleaseTag) >= 0) {
    return {
      pulled: false,
      assetId,
      modelReleaseTag: current,
      targetDir: releaseDir(vaultRoot, assetId, current),
      files: 0,
      bytes: 0,
    };
  }

  const tag = manifest.modelReleaseTag;
  const parent=join(vaultRoot,"models",assetId);
  assertVaultPath(vaultRoot,parent);
  mkdirSync(parent,{recursive:true});
  const staging = mkdtempSync(join(parent, `${tag}.staging-`));
  let copied = 0;
  let bytes = 0;
  try {
    mkdirSync(staging, { recursive: true });
    for (const [name, spec] of Object.entries(files)) {
      await copyVerified(join(channelDir, assetId, name), join(staging, name), spec);
      copied += 1;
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
  const targetDir = await commitStagedRelease(staging, vaultRoot, assetId, tag);
  await verifyInstalledRelease(vaultRoot, assetId, tag);
  return { pulled: true, assetId, modelReleaseTag: tag, targetDir, files: copied, bytes };
}
