// Ticket F7 acceptance: the PDF export face takes its CJK font through the
// model-release distribution channel (vault lazy fetch, channel assetId —
// never the npm package). Three states, fail-closed:
//   在场即用      — the vault install resolves (pins re-verified) and the
//                   export runs with it;
//   缺席=首跑拉取  — empty vault + configured channel: the export pulls the
//                   asset into the vault and runs;
//   拉取不可用     — no channel: named pdf_font_absent fail-closed with
//                   offline-package guidance; no output is produced.
// Plus the distribution-face units on the font slot: origin recording, tag
// skip, tampered vault font named rejection, channel without the asset named
// rejection, and the offline bundle carrying the font entry.
// Run: npm test  (node --test test/)

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import AdmZip from "adm-zip";
import { PDFDocument } from "@cantoo/pdf-lib";
import fontkit from "@cantoo/fontkit";

import {
  installOfflineBundle,
  packOfflineBundle,
} from "../src/dist/offline.ts";
import {
  latestInstalledTag,
  verifyInstalledRelease,
} from "../src/dist/vault.ts";
import {
  PDF_FONT_ASSET_ID,
  PDF_FONT_FILE_NAME,
  PdfFontAbsentError,
  resolvePdfFontBytes,
} from "../src/dist/font.ts";
import { pullRelease } from "../src/dist/pull.ts";
import { scrubPdfBuffer } from "../src/writeback/pdf.ts";
import {
  makeFontChannelFixture,
  MASTER_FONT_PATH,
} from "../eval/font-channel.ts";

// Synthetic surfaces (invented; never real case data).
const LINE = "原告张三，联系电话13812345678。";

async function buildFixture(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const font = await doc.embedFont(readFileSync(MASTER_FONT_PATH), { subset: true });
  const page = doc.addPage([595, 842]);
  page.drawText(LINE, { x: 60, y: 760, size: 14, font });
  return doc.save({ useObjectStreams: false });
}

// Minimal span source: the F7 chain under test is the font channel inside the
// export face, not detection (pdf-family covers detection end-to-end).
const stubEngine = {
  async scrubText(text: string) {
    return { text, receipt: { spans: [] as never[] } };
  },
};

function setEnv(key: string, value: string | undefined): void {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

test("font channel: vault install is used as-is (origin=vault) and the export face runs", async () => {
  const fixture = await makeFontChannelFixture();
  const previousVault = process.env.LCA_VAULT_ROOT;
  const previousChannel = process.env.LCA_RELEASE_CHANNEL;
  try {
    setEnv("LCA_VAULT_ROOT", fixture.vaultRoot);
    setEnv("LCA_RELEASE_CHANNEL", undefined);

    const resolved = await resolvePdfFontBytes();
    assert.equal(resolved.origin, "vault");
    assert.equal(resolved.modelReleaseTag, fixture.modelReleaseTag);
    assert.equal(resolved.bytes.length, 16437364);

    // Full export chain on the vault font: dual mode + page marker draw text.
    const result = await scrubPdfBuffer(await buildFixture(), stubEngine, { output: "dual" });
    assert.equal(result.writeback.output, "dual");
    assert.equal(result.writeback.pageMarkers, 1);
    assert.ok(result.pdf.length > 0);
  } finally {
    setEnv("LCA_VAULT_ROOT", previousVault);
    setEnv("LCA_RELEASE_CHANNEL", previousChannel);
    fixture.dispose();
  }
});

test("font channel: empty vault + channel → first-run pull inside the export face (origin=pulled)", async () => {
  const fixture = await makeFontChannelFixture();
  const freshVault = mkdtempSync(join(tmpdir(), "lca-font-empty-vault-"));
  const previousVault = process.env.LCA_VAULT_ROOT;
  const previousChannel = process.env.LCA_RELEASE_CHANNEL;
  try {
    assert.equal(latestInstalledTag(freshVault, PDF_FONT_ASSET_ID), null);
    setEnv("LCA_VAULT_ROOT", freshVault);
    setEnv("LCA_RELEASE_CHANNEL", fixture.channelDir);

    const resolved = await resolvePdfFontBytes();
    assert.equal(resolved.origin, "pulled");
    assert.equal(resolved.modelReleaseTag, fixture.modelReleaseTag);
    // The lazy pull landed the asset in the vault (first-run → in-vault).
    assert.equal(latestInstalledTag(freshVault, PDF_FONT_ASSET_ID), fixture.modelReleaseTag);
    await verifyInstalledRelease(freshVault, PDF_FONT_ASSET_ID, fixture.modelReleaseTag);

    // Second resolution with the channel still configured hits the vault.
    const again = await resolvePdfFontBytes();
    assert.equal(again.origin, "vault");

    const result = await scrubPdfBuffer(await buildFixture(), stubEngine, { output: "dual" });
    assert.ok(result.pdf.length > 0);
    assert.equal(result.writeback.output, "dual");
  } finally {
    setEnv("LCA_VAULT_ROOT", previousVault);
    setEnv("LCA_RELEASE_CHANNEL", previousChannel);
    rmSync(freshVault, { recursive: true, force: true });
    fixture.dispose();
  }
});

test("font channel: no vault no channel → pdf_font_absent fail-closed, export produces nothing", async () => {
  const freshVault = mkdtempSync(join(tmpdir(), "lca-font-absent-vault-"));
  const previousVault = process.env.LCA_VAULT_ROOT;
  const previousChannel = process.env.LCA_RELEASE_CHANNEL;
  try {
    setEnv("LCA_VAULT_ROOT", freshVault);
    setEnv("LCA_RELEASE_CHANNEL", undefined);

    await assert.rejects(
      () => resolvePdfFontBytes(),
      (error: unknown) => {
        assert.ok(error instanceof PdfFontAbsentError);
        assert.match(error.message, /pdf_font_absent/);
        assert.match(error.message, /offline full-package zip/); // 指引离线包安装
        assert.match(error.message, /no release channel configured/);
        return true;
      },
    );

    // Full export chain fails closed with the same named error — no output.
    await assert.rejects(
      async () => scrubPdfBuffer(await buildFixture(), stubEngine, { output: "dual" }),
      /pdf_font_absent/,
    );
  } finally {
    setEnv("LCA_VAULT_ROOT", previousVault);
    setEnv("LCA_RELEASE_CHANNEL", previousChannel);
    rmSync(freshVault, { recursive: true, force: true });
  }
});

test("font channel: channel without the font asset → pdf_font_absent carries the pull failure", async () => {
  const fixture = await makeFontChannelFixture();
  // Break the channel for this slot: manifest that names only another asset.
  const brokenChannel = mkdtempSync(join(tmpdir(), "lca-font-broken-channel-"));
  writeFileSync(
    join(brokenChannel, "release-manifest.json"),
    JSON.stringify({
      manifest_version: "1.0",
      modelReleaseTag: fixture.modelReleaseTag,
      assets: { "ner-cn-v3": { files: {} } },
    }),
    "utf8",
  );
  const freshVault = mkdtempSync(join(tmpdir(), "lca-font-broken-vault-"));
  const previousVault = process.env.LCA_VAULT_ROOT;
  const previousChannel = process.env.LCA_RELEASE_CHANNEL;
  try {
    setEnv("LCA_VAULT_ROOT", freshVault);
    setEnv("LCA_RELEASE_CHANNEL", brokenChannel);
    await assert.rejects(
      () => resolvePdfFontBytes(),
      (error: unknown) => {
        assert.ok(error instanceof PdfFontAbsentError);
        assert.match(error.message, /pdf_font_absent/);
        assert.match(error.message, /channel pull from .* failed/);
        assert.match(error.message, /carries no asset pdf-font-noto-sans-sc/);
        return true;
      },
    );
    // Failed pull leaves nothing installed and no staging leftover.
    assert.equal(latestInstalledTag(freshVault, PDF_FONT_ASSET_ID), null);
  } finally {
    setEnv("LCA_VAULT_ROOT", previousVault);
    setEnv("LCA_RELEASE_CHANNEL", previousChannel);
    rmSync(brokenChannel, { recursive: true, force: true });
    rmSync(freshVault, { recursive: true, force: true });
    fixture.dispose();
  }
});

test("font channel: tampered vault font → named pin rejection, never a silent pass", async () => {
  const fixture = await makeFontChannelFixture();
  const previousVault = process.env.LCA_VAULT_ROOT;
  const previousChannel = process.env.LCA_RELEASE_CHANNEL;
  try {
    setEnv("LCA_VAULT_ROOT", fixture.vaultRoot);
    setEnv("LCA_RELEASE_CHANNEL", undefined);
    const fontCopy = join(
      fixture.vaultRoot,
      "models",
      PDF_FONT_ASSET_ID,
      fixture.modelReleaseTag,
      PDF_FONT_FILE_NAME,
    );
    const buf = readFileSync(fontCopy);
    buf[0] ^= 0xff;
    writeFileSync(fontCopy, buf);
    await assert.rejects(
      () => resolvePdfFontBytes(),
      new RegExp(`release integrity check failed for ${PDF_FONT_FILE_NAME.replace(".", "\\.")}`),
    );
  } finally {
    setEnv("LCA_VAULT_ROOT", previousVault);
    setEnv("LCA_RELEASE_CHANNEL", previousChannel);
    fixture.dispose();
  }
});

test("font channel: pull is idempotent per tag (pulled=false skip)", async () => {
  const fixture = await makeFontChannelFixture();
  const freshVault = mkdtempSync(join(tmpdir(), "lca-font-skip-vault-"));
  try {
    const first = await pullRelease(fixture.channelDir, freshVault, PDF_FONT_ASSET_ID);
    assert.equal(first.pulled, true);
    assert.equal(first.files, 2); // font + the slot's own manifest.json pin
    const second = await pullRelease(fixture.channelDir, freshVault, PDF_FONT_ASSET_ID);
    assert.equal(second.pulled, false);
    assert.equal(second.files, 0);
  } finally {
    rmSync(freshVault, { recursive: true, force: true });
    fixture.dispose();
  }
});

test("font channel: offline full-package zip carries the font entry and installs into the vault", async () => {
  const fixture = await makeFontChannelFixture();
  const outDir = mkdtempSync(join(tmpdir(), "lca-font-bundle-"));
  const freshVault = mkdtempSync(join(tmpdir(), "lca-font-bundle-vault-"));
  try {
    const zipPath = join(outDir, "model-release-offline.zip");
    const packed = packOfflineBundle(fixture.channelDir, zipPath);
    const entries = new AdmZip(zipPath).getEntries().map((entry) => entry.entryName);
    assert.ok(entries.includes(`${PDF_FONT_ASSET_ID}/${PDF_FONT_FILE_NAME}`));
    assert.ok(packed.assets.some((asset) => asset.assetId === PDF_FONT_ASSET_ID));

    const installed = await installOfflineBundle(zipPath, freshVault);
    const fontResult = installed.find((result) => result.assetId === PDF_FONT_ASSET_ID);
    assert.ok(fontResult !== undefined);
    assert.equal(fontResult.pulled, true);
    await verifyInstalledRelease(freshVault, PDF_FONT_ASSET_ID, fontResult.modelReleaseTag);
    assert.ok(existsSync(join(freshVault, "models", PDF_FONT_ASSET_ID, fontResult.modelReleaseTag, PDF_FONT_FILE_NAME)));
  } finally {
    rmSync(outDir, { recursive: true, force: true });
    rmSync(freshVault, { recursive: true, force: true });
    fixture.dispose();
  }
});

test("font channel: master manifest pins the exact upstream bytes", async () => {
  const fixture = await makeFontChannelFixture();
  try {
    const resolved = await resolvePdfFontBytes({ vaultRoot: fixture.vaultRoot });
    // Same length as the pinned master copy — the pin gate already hashed the
    // full 16,437,364 bytes against the manifest SHA-256 above; this asserts
    // the exported surface carries the same byte count as the master.
    assert.equal(resolved.bytes.length, readFileSync(MASTER_FONT_PATH).length);
  } finally {
    fixture.dispose();
  }
});
