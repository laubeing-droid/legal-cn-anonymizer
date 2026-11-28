// Ticket 0c acceptance: three machine-verified paths — pull, verify, offline —
// against a local channel fixture (a temp directory standing in for the remote
// channel). No network; the real pinned master binary flows through every
// path so the SHA-256 pins are exercised, not simulated.
// Prints one evidence line per check and a JSON summary; exits non-zero on
// any failure. Everything runs under the OS temp dir and is cleaned up after.

import assert from "node:assert/strict";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildReleaseManifest,
  compareReleaseTags,
  RELEASE_MANIFEST_NAME,
  type FileSpec,
  type ReleaseManifest,
} from "./release.ts";
import { installedTags, releaseDir, verifyInstalledRelease } from "./vault.ts";
import { pullRelease } from "./pull.ts";
import { installOfflineBundle, packOfflineBundle } from "./offline.ts";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..", "..", "..", "..");
const masterDir = join(repoRoot, "models", "ner-cn-v3");

const evidence: string[] = [];
function record(check: string, detail: string): void {
  evidence.push(`${check} → ${detail}`);
  console.log(`ok ${check} → ${detail}`);
}

function flipByte(path: string, offset: number): void {
  const buf = readFileSync(path);
  buf[offset] ^= 0xff;
  writeFileSync(path, buf);
}

function totalOf(files: Record<string, FileSpec>): { count: number; bytes: number } {
  const entries = Object.values(files);
  return { count: entries.length, bytes: entries.reduce((sum, s) => sum + s.bytes, 0) };
}

async function run(): Promise<void> {
  const runRoot = mkdtempSync(join(tmpdir(), "lca-dist-verify-"));
  const t0 = Date.now();
  try {
    // Fixture: local channel standing in for the remote release source.
    // buildReleaseManifest re-hashes the real master directory first — master
    // drift fails closed right here.
    const manifest: ReleaseManifest = await buildReleaseManifest(masterDir);
    const assetId = Object.keys(manifest.assets)[0];
    const files = manifest.assets[assetId].files;
    const { count: fileCount, bytes: totalBytes } = totalOf(files);
    record(
      "master.pins",
      `${fileCount} files re-hashed against pinned SHA-256 (tag ${manifest.modelReleaseTag}, ${totalBytes} bytes)`,
    );

    const channelDir = join(runRoot, "channel");
    mkdirSync(channelDir, { recursive: true });
    writeFileSync(
      join(channelDir, RELEASE_MANIFEST_NAME),
      JSON.stringify(manifest, null, 2),
      "utf8",
    );
    for (const name of Object.keys(files)) {
      cpSync(join(masterDir, name), join(channelDir, name));
    }

    assert.ok(compareReleaseTags("26.11.7", "26.11.15") < 0);
    assert.ok(compareReleaseTags("26.11.28", "26.11.28") === 0);
    record("tags.compare", "26.11.7 < 26.11.15; 26.11.28 == 26.11.28");

    // ---- path 1: first-run pull ----
    const vaultA = join(runRoot, "vault-a");
    const tPull = Date.now();
    const pull = await pullRelease(channelDir, vaultA);
    assert.equal(pull.pulled, true);
    assert.equal(pull.modelReleaseTag, manifest.modelReleaseTag);
    assert.equal(pull.files, fileCount);
    assert.equal(pull.bytes, totalBytes);
    assert.equal(pull.targetDir, releaseDir(vaultA, assetId, manifest.modelReleaseTag));
    await verifyInstalledRelease(vaultA, assetId, manifest.modelReleaseTag);
    record(
      "pull.first-run",
      `${pull.files} files / ${pull.bytes} bytes stream-copied with SHA-256 verification into vault (vault-side re-verified), ${Date.now() - tPull}ms`,
    );

    const again = await pullRelease(channelDir, vaultA);
    assert.equal(again.pulled, false);
    assert.equal(again.modelReleaseTag, manifest.modelReleaseTag);
    assert.equal(again.files, 0);
    assert.equal(again.bytes, 0);
    record("pull.current-skip", "second pull against same tag: pulled=false, 0 bytes recopied");

    // ---- path 2: verify (doctor primitive) ----
    const vaultB = join(runRoot, "vault-b");
    await pullRelease(channelDir, vaultB);
    flipByte(join(releaseDir(vaultB, assetId, manifest.modelReleaseTag), "vocab.txt"), 0);
    await assert.rejects(
      () => verifyInstalledRelease(vaultB, assetId, manifest.modelReleaseTag),
      /release integrity check failed for vocab\.txt/,
    );
    await verifyInstalledRelease(vaultA, assetId, manifest.modelReleaseTag);
    record(
      "verify.tamper",
      "one flipped byte in vault copy → named rejection; untouched vault-a still verifies",
    );

    const channelBad = join(runRoot, "channel-bad");
    cpSync(channelDir, channelBad, { recursive: true });
    flipByte(join(channelBad, "vocab.txt"), 0);
    const vaultC = join(runRoot, "vault-c");
    await assert.rejects(
      () => pullRelease(channelBad, vaultC),
      /channel integrity check failed for .*vocab\.txt/,
    );
    assert.equal(installedTags(vaultC, assetId).length, 0);
    assert.equal(existsSync(join(vaultC, "models", assetId, `${manifest.modelReleaseTag}.staging`)), false);
    record(
      "pull.tampered-channel",
      "flipped byte in channel copy → named rejection, vault left with zero installed tags and no staging leftover",
    );

    // ---- path 3: offline full-package zip ----
    const zipPath = join(runRoot, "bundle", "model-release-offline.zip");
    const packed = packOfflineBundle(channelDir, zipPath);
    assert.equal(packed.files, fileCount);
    assert.equal(packed.bytes, totalBytes);
    assert.equal(packed.modelReleaseTag, manifest.modelReleaseTag);
    const zipBytes = statSync(zipPath).size;
    const vaultD = join(runRoot, "vault-d");
    const installed = await installOfflineBundle(zipPath, vaultD);
    assert.equal(installed.pulled, true);
    assert.equal(installed.modelReleaseTag, manifest.modelReleaseTag);
    assert.equal(installed.files, fileCount);
    assert.equal(installed.bytes, totalBytes);
    await verifyInstalledRelease(vaultD, assetId, manifest.modelReleaseTag);
    record(
      "offline.install",
      `${zipBytes} byte zip (${packed.files} entries / ${packed.bytes} bytes pinned) unpacked into vault with per-entry SHA-256 verification (vault-side re-verified)`,
    );

    const channelBadPin = join(runRoot, "channel-bad-pin");
    cpSync(channelDir, channelBadPin, { recursive: true });
    const badManifest: ReleaseManifest = JSON.parse(
      readFileSync(join(channelBadPin, RELEASE_MANIFEST_NAME), "utf8"),
    );
    badManifest.assets[assetId].files["vocab.txt"] = {
      sha256: "0".repeat(64),
      bytes: badManifest.assets[assetId].files["vocab.txt"].bytes,
    };
    writeFileSync(
      join(channelBadPin, RELEASE_MANIFEST_NAME),
      JSON.stringify(badManifest, null, 2),
      "utf8",
    );
    const zipBad = join(runRoot, "bundle-bad", "model-release-offline.zip");
    packOfflineBundle(channelBadPin, zipBad);
    const vaultE = join(runRoot, "vault-e");
    await assert.rejects(
      () => installOfflineBundle(zipBad, vaultE),
      /offline bundle integrity check failed for/,
    );
    assert.equal(installedTags(vaultE, assetId).length, 0);
    record(
      "offline.tamper",
      "bundle pinned against a wrong digest → named rejection, vault left with zero installed tags",
    );

    console.log(
      JSON.stringify(
        {
          ok: true,
          paths: 3,
          checks: evidence.length,
          modelReleaseTag: manifest.modelReleaseTag,
          assetId,
          files: fileCount,
          bytes: totalBytes,
          zipBytes,
          elapsedMs: Date.now() - t0,
        },
        null,
        2,
      ),
    );
  } finally {
    rmSync(runRoot, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.log(JSON.stringify({ ok: false, checks: evidence.length, error: String(err), stack: (err as Error).stack }));
  process.exitCode = 1;
});
