// Ticket F7: PDF export-face font resolution through the ticket-0c model
// distribution channel (owner ruling A7 = channel assetId, no in-package
// vendor — the npm tarball keeps its size red line). Three states, fail-closed:
//
//   1. 在场即用   — the vault carries the font asset: re-verify its pins and
//                   use it.
//   2. 缺席=首跑拉取 — empty vault: pull the asset from the release channel
//                   (LCA_RELEASE_CHANNEL points at a directory serving
//                   release-manifest.json plus per-asset pinned files; the
//                   offline full-package zip unpacks to the same shape) into
//                   the vault, then use it.
//   3. 拉取不可用  — no channel / channel broken: throw the named
//                   pdf_font_absent error with offline-package install
//                   guidance. Never a silent pass, never a degraded export.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { defaultVaultRoot, latestInstalledTag, releaseDir, verifyInstalledRelease } from "./vault.ts";
import { pullRelease } from "./pull.ts";
import type { PullResult } from "./release.ts";

export const PDF_FONT_ASSET_ID = "pdf-font-noto-sans-sc";
export const PDF_FONT_FILE_NAME = "NotoSansSC-Regular.otf";

export class PdfFontAbsentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PdfFontAbsentError";
  }
}

export interface PdfFontResolution {
  bytes: Uint8Array;
  origin: "vault" | "pulled";
  modelReleaseTag: string;
  dir: string;
}

function fontAbsent(attempts: readonly string[]): PdfFontAbsentError {
  return new PdfFontAbsentError(
    `pdf_font_absent: no usable ${PDF_FONT_ASSET_ID} for the PDF export face (${attempts.join("; ")}). ` +
      `Install it from the offline full-package zip (model release, carries the ${PDF_FONT_ASSET_ID} asset) into the vault, then re-run.`,
  );
}

function readVaultFont(vaultRoot: string, tag: string): PdfFontResolution {
  const dir = releaseDir(vaultRoot, PDF_FONT_ASSET_ID, tag);
  return {
    bytes: new Uint8Array(readFileSync(join(dir, PDF_FONT_FILE_NAME))),
    origin: "vault",
    modelReleaseTag: tag,
    dir,
  };
}

// Resolution order: vault install → first-run pull → pdf_font_absent.
// options.channelDir overrides the LCA_RELEASE_CHANNEL environment variable
// (hermetic tests); vaultRoot overrides the default vault root.
export async function resolvePdfFontBytes(
  options: { vaultRoot?: string; channelDir?: string } = {},
): Promise<PdfFontResolution> {
  const vaultRoot = options.vaultRoot ?? defaultVaultRoot();
  const attempts: string[] = [];

  // 1. 在场即用: a vault install is re-verified against its install record
  //    (fail-closed on any pin mismatch) before its bytes are used.
  const tag = latestInstalledTag(vaultRoot, PDF_FONT_ASSET_ID);
  if (tag !== null) {
    await verifyInstalledRelease(vaultRoot, PDF_FONT_ASSET_ID, tag);
    return readVaultFont(vaultRoot, tag);
  }
  attempts.push(`vault (${vaultRoot}) has no ${PDF_FONT_ASSET_ID} install`);

  // 2. 缺席=首跑拉取: pull just the font asset from the channel; the pull
  //    stream-verifies every byte against the release-manifest pins and
  //    stages into the vault only after the whole slot matches.
  const envChannel = process.env.LCA_RELEASE_CHANNEL;
  const channelDir =
    options.channelDir ??
    (envChannel !== undefined && envChannel.trim().length > 0 ? envChannel.trim() : undefined);
  if (channelDir !== undefined && channelDir.length > 0) {
    let pulled: PullResult;
    try {
      pulled = await pullRelease(channelDir, vaultRoot, PDF_FONT_ASSET_ID);
    } catch (error) {
      attempts.push(
        `channel pull from ${channelDir} failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      throw fontAbsent(attempts);
    }
    return { ...readVaultFont(vaultRoot, pulled.modelReleaseTag), origin: "pulled" };
  }
  attempts.push("no release channel configured (LCA_RELEASE_CHANNEL unset)");

  // 3. 拉取不可用: named fail-closed error with offline-package guidance.
  throw fontAbsent(attempts);
}
