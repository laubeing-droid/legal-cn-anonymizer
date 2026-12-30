// Shared fixture helper (ticket F7): materializes a local channel fixture
// serving the real pinned font master (models/pdf-font-noto-sans-sc) —
// release-manifest.json at the root, pinned files under the per-asset
// subdirectory — exactly the layout the release channel serves. Test-only,
// no network; the master font binary is copied whole and pin-verified, its
// content is never inspected. Dispose() removes both temp trees.

import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildReleaseManifest, RELEASE_MANIFEST_NAME } from "../src/dist/release.ts";
import { pullRelease } from "../src/dist/pull.ts";
import { PDF_FONT_ASSET_ID, PDF_FONT_FILE_NAME } from "../src/dist/font.ts";

const here = dirname(fileURLToPath(import.meta.url));
// eval/ → packages/engine → packages → repo root
const fontMasterDir = join(here, "..", "..", "..", "models", PDF_FONT_ASSET_ID);

export const MASTER_FONT_PATH = join(fontMasterDir, PDF_FONT_FILE_NAME);

export interface FontChannelFixture {
  channelDir: string;
  vaultRoot: string;
  modelReleaseTag: string;
  dispose(): void;
}

export async function makeFontChannelFixture(): Promise<FontChannelFixture> {
  const root = mkdtempSync(join(tmpdir(), "lca-font-fixture-"));
  const channelDir = join(root, "channel");
  const vaultRoot = join(root, "vault");
  const manifest = await buildReleaseManifest([fontMasterDir]);
  mkdirSync(join(channelDir, PDF_FONT_ASSET_ID), { recursive: true });
  writeFileSync(join(channelDir, RELEASE_MANIFEST_NAME), JSON.stringify(manifest, null, 2), "utf8");
  // Serve every pinned file of the slot — the font plus the slot's own
  // manifest.json pin (added by buildReleaseManifest so vault copies can
  // re-verify it).
  for (const name of Object.keys(manifest.assets[PDF_FONT_ASSET_ID]!.files)) {
    cpSync(join(fontMasterDir, name), join(channelDir, PDF_FONT_ASSET_ID, name));
  }
  await pullRelease(channelDir, vaultRoot, PDF_FONT_ASSET_ID);
  return {
    channelDir,
    vaultRoot,
    modelReleaseTag: manifest.modelReleaseTag,
    dispose() {
      rmSync(root, { recursive: true, force: true });
    },
  };
}
