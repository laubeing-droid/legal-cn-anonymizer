// Ticket 0c: vault layout for installed model releases.
// The vault directory (~/.legal-cn-anonymizer/vault by default) is the
// containment boundary: installed model releases and every record written by
// this module live under it, and nothing here writes outside it.

import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import {
  compareReleaseTags,
  verifyDirAgainstSpecs,
  type FileSpec,
} from "./release.ts";

export const INSTALL_RECORD_NAME = "install.json";

export interface InstallRecord {
  assetId: string;
  modelReleaseTag: string;
  files: Record<string, FileSpec>;
  installedAt: string;
}

// LCA_VAULT_ROOT overrides the default root (hermetic tests and portable
// runs); everything this module writes stays under the resolved root.
export function defaultVaultRoot(): string {
  const override = process.env.LCA_VAULT_ROOT;
  if (override !== undefined && override.trim().length > 0) return override;
  return join(homedir(), ".legal-cn-anonymizer", "vault");
}

export function releaseDir(vaultRoot: string, assetId: string, tag: string): string {
  return join(vaultRoot, "models", assetId, tag);
}

export function readInstallRecord(dir: string): InstallRecord {
  const raw = JSON.parse(readFileSync(join(dir, INSTALL_RECORD_NAME), "utf8")) as InstallRecord;
  if (typeof raw.assetId !== "string" || raw.assetId.length === 0) {
    throw new Error(`install record under ${dir} has no assetId`);
  }
  if (typeof raw.modelReleaseTag !== "string" || raw.modelReleaseTag.length === 0) {
    throw new Error(`install record under ${dir} has no modelReleaseTag`);
  }
  if (typeof raw.files !== "object" || raw.files === null) {
    throw new Error(`install record under ${dir} has no files map`);
  }
  return raw;
}

export function writeInstallRecord(dir: string, record: InstallRecord): void {
  writeFileSync(join(dir, INSTALL_RECORD_NAME), JSON.stringify(record, null, 2), "utf8");
}

export function installedTags(vaultRoot: string, assetId: string): string[] {
  const root = join(vaultRoot, "models", assetId);
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter(
      (entry) => entry.isDirectory() && existsSync(join(root, entry.name, INSTALL_RECORD_NAME)),
    )
    .map((entry) => entry.name);
}

export function latestInstalledTag(vaultRoot: string, assetId: string): string | null {
  const tags = installedTags(vaultRoot, assetId);
  if (tags.length === 0) return null;
  return tags.sort(compareReleaseTags).at(-1) as string;
}

// Re-verify an installed release from the vault side against its install
// record: the doctor primitive for model integrity (fail-closed).
export async function verifyInstalledRelease(
  vaultRoot: string,
  assetId: string,
  tag: string,
): Promise<void> {
  const dir = releaseDir(vaultRoot, assetId, tag);
  const record = readInstallRecord(dir);
  if (record.assetId !== assetId || record.modelReleaseTag !== tag) {
    throw new Error(
      `install record under ${dir} identifies ${record.assetId}@${record.modelReleaseTag}, expected ${assetId}@${tag}`,
    );
  }
  await verifyDirAgainstSpecs(dir, record.files);
}

// Move a fully staged and verified release into place. A leftover directory
// for the same tag (a broken partial install has no install record, so it
// never counts as installed) is replaced; the stage-then-rename order keeps
// the vault free of half-written releases.
//
// Windows: a freshly staged tree (files written milliseconds earlier) can be
// held for a few hundred ms by the OS antivirus/indexer real-time scan or by
// a stream fd that has not finished closing, which surfaces as EPERM on the
// directory rename — observed once under full-suite load, unreproducible in
// isolation. This rename is the vault boundary's atomic commit, so it retries
// a bounded number of times before rethrowing; every other error code keeps
// the raw throw (no behavior change).
const COMMIT_RENAME_ATTEMPTS = 5;
const COMMIT_RENAME_RETRY_MS = 150;

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

export async function commitStagedRelease(
  stagingDir: string,
  vaultRoot: string,
  assetId: string,
  tag: string,
): Promise<string> {
  const finalDir = releaseDir(vaultRoot, assetId, tag);
  mkdirSync(dirname(finalDir), { recursive: true });
  if (existsSync(finalDir)) rmSync(finalDir, { recursive: true, force: true });
  for (let attempt = 1; ; attempt += 1) {
    try {
      renameSync(stagingDir, finalDir);
      return finalDir;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EPERM" || attempt >= COMMIT_RENAME_ATTEMPTS) {
        throw error;
      }
      await sleep(COMMIT_RENAME_RETRY_MS);
    }
  }
}
