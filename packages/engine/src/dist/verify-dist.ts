// Ticket 0c acceptance: three machine-verified paths — pull, verify, offline —
// against a local channel fixture (a temp directory standing in for the remote
// channel). No network; the real pinned master binaries flow through every
// path so the SHA-256 pins are exercised, not simulated.
// Ticket F7 adds the font slot: the release manifest carries the
// pdf-font-noto-sans-sc asset as its own entry (assetId + SHA-256 pins) beside
// the NER slot, the offline bundle carries both, and the font dist entries are
// asserted here (fonts.dist-entry / fonts.offline-entry).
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
import AdmZip from "adm-zip";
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
import { PDF_FONT_ASSET_ID, PDF_FONT_FILE_NAME } from "./font.ts";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..", "..", "..", "..");
const nerMasterDir = join(repoRoot, "models", "ner-cn-v3");
const fontMasterDir = join(repoRoot, "models", PDF_FONT_ASSET_ID);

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

// Materialize a channel fixture: manifest at the root, pinned files under one
// subdirectory per assetId (ticket F7 channel layout).
async function materializeChannel(channelDir: string, masterDirs: string[]): Promise<ReleaseManifest> {
  const manifest = await buildReleaseManifest(masterDirs);
  mkdirSync(channelDir, { recursive: true });
  writeFileSync(join(channelDir, RELEASE_MANIFEST_NAME), JSON.stringify(manifest, null, 2), "utf8");
  for (const [assetId, asset] of Object.entries(manifest.assets)) {
    mkdirSync(join(channelDir, assetId), { recursive: true });
    for (const name of Object.keys(asset.files)) {
      cpSync(join(repoRoot, "models", assetId, name), join(channelDir, assetId, name));
    }
  }
  return manifest;
}

async function run(): Promise<void> {
  const runRoot = mkdtempSync(join(tmpdir(), "lca-dist-verify-"));
  const t0 = Date.now();
  try {
    // Fixture: local channel standing in for the remote release source.
    // buildReleaseManifest re-hashes every pinned master file first — master
    // drift fails closed right here (NER slot + ticket-F7 font slot).
    const manifest = await materializeChannel(join(runRoot, "channel"), [nerMasterDir, fontMasterDir]);
    assert.ok(manifest.assets[PDF_FONT_ASSET_ID] !== undefined);
    const nerFiles = manifest.assets["ner-cn-v3"]!.files;
    const fontFiles = manifest.assets[PDF_FONT_ASSET_ID]!.files;
    const { count: nerCount, bytes: nerBytes } = totalOf(nerFiles);
    const { count: fontCount, bytes: fontBytes } = totalOf(fontFiles);
    record(
      "master.pins",
      `ner-cn-v3 ${nerCount} files + ${PDF_FONT_ASSET_ID} ${fontCount} files re-hashed against pinned SHA-256 (tag ${manifest.modelReleaseTag}, ${nerBytes + fontBytes} bytes total)`,
    );

    assert.ok(compareReleaseTags("26.11.7", "26.11.15") < 0);
    assert.ok(compareReleaseTags("26.11.28", "26.11.28") === 0);
    record("tags.compare", "26.11.7 < 26.11.15; 26.11.28 == 26.11.28");

    // ---- ticket F7: the font slot is its own dist entry, SHA-256 pinned ----
    const fontPin = fontFiles[PDF_FONT_FILE_NAME];
    assert.ok(fontPin !== undefined);
    assert.equal(fontPin.bytes, statSync(join(fontMasterDir, PDF_FONT_FILE_NAME)).size);
    const masterFont = readMasterFontPin(join(fontMasterDir, "manifest.json"));
    assert.equal(fontPin.sha256, masterFont.sha256);
    record(
      "fonts.dist-entry",
      `release manifest carries ${PDF_FONT_ASSET_ID} as its own asset slot: ${PDF_FONT_FILE_NAME} pinned ${fontPin.bytes}B sha256 ${fontPin.sha256.slice(0, 12)}… (master manifest pin re-confirmed)`,
    );

    // ---- path 1: first-run pull (per asset slot) ----
    const vaultA = join(runRoot, "vault-a");
    const tPull = Date.now();
    const pullNer = await pullRelease(join(runRoot, "channel"), vaultA, "ner-cn-v3");
    const pullFont = await pullRelease(join(runRoot, "channel"), vaultA, PDF_FONT_ASSET_ID);
    assert.equal(pullNer.pulled, true);
    assert.equal(pullFont.pulled, true);
    assert.equal(pullNer.modelReleaseTag, manifest.modelReleaseTag);
    assert.equal(pullFont.modelReleaseTag, manifest.modelReleaseTag);
    assert.equal(pullNer.files, nerCount);
    assert.equal(pullFont.files, fontCount);
    assert.equal(pullNer.bytes, nerBytes);
    assert.equal(pullFont.bytes, fontBytes);
    assert.equal(pullFont.targetDir, releaseDir(vaultA, PDF_FONT_ASSET_ID, manifest.modelReleaseTag));
    await verifyInstalledRelease(vaultA, "ner-cn-v3", manifest.modelReleaseTag);
    await verifyInstalledRelease(vaultA, PDF_FONT_ASSET_ID, manifest.modelReleaseTag);
    record(
      "pull.first-run",
      `${pullNer.files + pullFont.files} files / ${pullNer.bytes + pullFont.bytes} bytes stream-copied with SHA-256 verification into vault across both asset slots (vault-side re-verified), ${Date.now() - tPull}ms`,
    );

    const againNer = await pullRelease(join(runRoot, "channel"), vaultA, "ner-cn-v3");
    const againFont = await pullRelease(join(runRoot, "channel"), vaultA, PDF_FONT_ASSET_ID);
    assert.equal(againNer.pulled, false);
    assert.equal(againFont.pulled, false);
    record("pull.current-skip", "second pull against same tag per slot: pulled=false, 0 bytes recopied");

    // ---- path 2: verify (doctor primitive) ----
    const vaultB = join(runRoot, "vault-b");
    await pullRelease(join(runRoot, "channel"), vaultB, "ner-cn-v3");
    await pullRelease(join(runRoot, "channel"), vaultB, PDF_FONT_ASSET_ID);
    flipByte(
      join(releaseDir(vaultB, "ner-cn-v3", manifest.modelReleaseTag), "vocab.txt"),
      0,
    );
    await assert.rejects(
      () => verifyInstalledRelease(vaultB, "ner-cn-v3", manifest.modelReleaseTag),
      /release integrity check failed for vocab\.txt/,
    );
    await verifyInstalledRelease(vaultA, "ner-cn-v3", manifest.modelReleaseTag);
    // The font slot's own tamper gate: one flipped byte in the vault font copy
    // is named by the slot's own pins, never silently passed.
    flipByte(
      join(releaseDir(vaultA, PDF_FONT_ASSET_ID, manifest.modelReleaseTag), PDF_FONT_FILE_NAME),
      0,
    );
    await assert.rejects(
      () => verifyInstalledRelease(vaultA, PDF_FONT_ASSET_ID, manifest.modelReleaseTag),
      new RegExp(`release integrity check failed for ${PDF_FONT_FILE_NAME.replace(".", "\\.")}`),
    );
    record(
      "verify.tamper",
      "one flipped byte in a vault copy (NER vocab.txt and font otf) → named rejection per slot; the other slot stays verifiable",
    );

    const channelBad = join(runRoot, "channel-bad");
    await materializeChannel(channelBad, [nerMasterDir, fontMasterDir]);
    flipByte(join(channelBad, "ner-cn-v3", "vocab.txt"), 0);
    const vaultC = join(runRoot, "vault-c");
    await assert.rejects(
      () => pullRelease(channelBad, vaultC, "ner-cn-v3"),
      /channel integrity check failed for .*vocab\.txt/,
    );
    assert.equal(installedTags(vaultC, "ner-cn-v3").length, 0);
    assert.equal(
      existsSync(join(vaultC, "models", "ner-cn-v3", `${manifest.modelReleaseTag}.staging`)),
      false,
    );
    record(
      "pull.tampered-channel",
      "flipped byte in channel copy → named rejection, vault left with zero installed tags and no staging leftover",
    );

    // ---- path 3: offline full-package zip (carries both asset slots) ----
    const zipPath = join(runRoot, "bundle", "model-release-offline.zip");
    const packed = packOfflineBundle(join(runRoot, "channel"), zipPath);
    const preservedArchive=readFileSync(zipPath);
    assert.throws(()=>packOfflineBundle(join(runRoot,'channel'),zipPath),/output_already_exists/);
    assert.deepEqual(readFileSync(zipPath),preservedArchive);
    record('offline.output-exclusive','existing real model/font archive is rejected without changing any bytes');
    assert.equal(packed.modelReleaseTag, manifest.modelReleaseTag);
    assert.equal(packed.files, nerCount + fontCount);
    assert.equal(packed.bytes, nerBytes + fontBytes);
    assert.deepEqual(
      packed.assets.map((a) => a.assetId).sort(),
      ["ner-cn-v3", PDF_FONT_ASSET_ID],
    );
    const zipEntries = new AdmZip(zipPath).getEntries().map((entry) => entry.entryName);
    assert.ok(zipEntries.includes(`${PDF_FONT_ASSET_ID}/${PDF_FONT_FILE_NAME}`));
    record(
      "fonts.offline-entry",
      `offline bundle carries the font slot: zip entry ${PDF_FONT_ASSET_ID}/${PDF_FONT_FILE_NAME} present alongside the NER slot (${zipEntries.length} entries)`,
    );
    const zipBytes = statSync(zipPath).size;
    const vaultD = join(runRoot, "vault-d");
    const installed = await installOfflineBundle(zipPath, vaultD);
    assert.equal(installed.length, 2);
    const installedFont = installed.find((result) => result.assetId === PDF_FONT_ASSET_ID);
    assert.ok(installedFont !== undefined);
    assert.equal(installedFont.pulled, true);
    assert.equal(installedFont.modelReleaseTag, manifest.modelReleaseTag);
    assert.equal(installedFont.files, fontCount);
    assert.equal(installedFont.bytes, fontBytes);
    await verifyInstalledRelease(vaultD, "ner-cn-v3", manifest.modelReleaseTag);
    await verifyInstalledRelease(vaultD, PDF_FONT_ASSET_ID, manifest.modelReleaseTag);
    record(
      "offline.install",
      `${zipBytes} byte zip (${packed.files} entries / ${packed.bytes} bytes pinned, both slots) unpacked into vault with per-entry SHA-256 verification (vault-side re-verified)`,
    );

    const channelBadPin = join(runRoot, "channel-bad-pin");
    await materializeChannel(channelBadPin, [nerMasterDir, fontMasterDir]);
    const badManifest: ReleaseManifest = JSON.parse(
      readFileSync(join(channelBadPin, RELEASE_MANIFEST_NAME), "utf8"),
    );
    badManifest.assets[PDF_FONT_ASSET_ID].files[PDF_FONT_FILE_NAME] = {
      sha256: "0".repeat(64),
      bytes: fontFiles[PDF_FONT_FILE_NAME]!.bytes,
    };
    writeFileSync(
      join(channelBadPin, RELEASE_MANIFEST_NAME),
      JSON.stringify(badManifest, null, 2),
      "utf8",
    );
    const zipBad = join(runRoot, "bundle-bad", "model-release-offline.zip");
    assert.throws(()=>packOfflineBundle(channelBadPin, zipBad),/offline_pack_asset_integrity_failed/);
    assert.equal(existsSync(zipBad),false);
    const sourceBadZip=join(runRoot,'source-bad.zip');
    assert.throws(()=>packOfflineBundle(channelBad,sourceBadZip),/offline_pack_asset_integrity_failed/);
    assert.equal(existsSync(sourceBadZip),false);
    record('offline.pack-tamper','actual altered source bytes and wrong font digest both reject before publishing any zip');
    // A received archive can be malicious even though our own packer refuses
    // to produce it. Mutate the valid real-asset archive to test that boundary.
    const malicious=new AdmZip(zipPath);
    malicious.updateFile(RELEASE_MANIFEST_NAME,Buffer.from(JSON.stringify(badManifest),'utf8'));
    mkdirSync(dirname(zipBad),{recursive:true});malicious.writeZip(zipBad);
    const vaultE = join(runRoot, "vault-e");
    await assert.rejects(
      () => installOfflineBundle(zipBad, vaultE),
      /offline bundle integrity check failed for/,
    );
    assert.equal(installedTags(vaultE, PDF_FONT_ASSET_ID).length, 0);
    record(
      "offline.tamper",
      `bundle pinned against a wrong digest (${PDF_FONT_ASSET_ID} slot) → named rejection, vault left with zero installed tags`,
    );

    console.log(
      JSON.stringify(
        {
          ok: true,
          paths: 3,
          checks: evidence.length,
          modelReleaseTag: manifest.modelReleaseTag,
          assets: Object.keys(manifest.assets),
          nerFiles: nerCount,
          fontFiles: fontCount,
          fontBytes,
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

function readMasterFontPin(manifestPath: string): FileSpec {
  const raw = JSON.parse(readFileSync(manifestPath, "utf8")) as {
    files?: Record<string, FileSpec>;
  };
  const pin = raw.files?.[PDF_FONT_FILE_NAME];
  if (pin === undefined) {
    throw new Error(`master font manifest ${manifestPath} pins no ${PDF_FONT_FILE_NAME}`);
  }
  return pin;
}

run().catch((err) => {
  console.log(JSON.stringify({ ok: false, checks: evidence.length, error: String(err), stack: (err as Error).stack }));
  process.exitCode = 1;
});
