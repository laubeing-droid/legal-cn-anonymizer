import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { atomicWriteFileSync } from "../storage.ts";
import { compareReleaseTags, verifyDirAgainstSpecs, assertFileSpecs, type FileSpec } from "./release.ts";
import {assertVaultPath} from '../ledger/security.ts';
export const INSTALL_RECORD_NAME = "install.json";
export interface InstallRecord { assetId: string; modelReleaseTag: string; files: Record<string, FileSpec>; installedAt: string; transactionId?: string }
export function defaultVaultRoot(): string {
  const override = process.env.LCA_VAULT_ROOT;
  return override !== undefined && override.trim().length > 0 ? override : join(homedir(), ".legal-cn-anonymizer", "vault");
}
export function releaseDir(vaultRoot: string, assetId: string, tag: string): string { const path=join(vaultRoot,'models',assetId,tag);assertVaultPath(vaultRoot,path);return path; }
export function readInstallRecord(dir: string): InstallRecord {
  assertVaultPath(dir,join(dir,INSTALL_RECORD_NAME));
  const raw = JSON.parse(readFileSync(join(dir, INSTALL_RECORD_NAME), "utf8")) as InstallRecord;
  if (typeof raw.assetId !== "string" || !raw.assetId || typeof raw.modelReleaseTag !== "string" || !raw.modelReleaseTag || typeof raw.files !== "object" || raw.files === null) throw new Error("install_record_invalid");
  assertFileSpecs(raw.files,'install record');
  if (raw.transactionId !== undefined && !/^[0-9a-f-]{36}$/.test(raw.transactionId)) throw new Error("install_transaction_invalid");
  return raw;
}
export function writeInstallRecord(dir: string, record: InstallRecord): void { assertVaultPath(dir,join(dir,INSTALL_RECORD_NAME));atomicWriteFileSync(join(dir, INSTALL_RECORD_NAME), JSON.stringify(record, null, 2)); }
function activated(vaultRoot: string, record: InstallRecord): boolean {
  if(record.transactionId!==undefined)assertVaultPath(vaultRoot,join(vaultRoot,'models','.transactions',`${record.transactionId}.json`));
  return record.transactionId === undefined || existsSync(join(vaultRoot, "models", ".transactions", `${record.transactionId}.json`));
}
export function installedTags(vaultRoot: string, assetId: string): string[] {
  const root = join(vaultRoot, "models", assetId);
  assertVaultPath(vaultRoot,root);
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true }).filter(entry => {
    assertVaultPath(vaultRoot,join(root,entry.name));
    if (!entry.isDirectory() || !existsSync(join(root, entry.name, INSTALL_RECORD_NAME))) return false;
    const record = readInstallRecord(join(root, entry.name));
    return record.assetId === assetId && record.modelReleaseTag === entry.name && activated(vaultRoot, record);
  }).map(entry => entry.name);
}
export function latestInstalledTag(vaultRoot: string, assetId: string): string | null {
  return installedTags(vaultRoot, assetId).sort(compareReleaseTags).at(-1) ?? null;
}
export async function verifyInstalledRelease(vaultRoot: string, assetId: string, tag: string): Promise<void> {
  const dir = releaseDir(vaultRoot, assetId, tag), record = readInstallRecord(dir);
  if (record.assetId !== assetId || record.modelReleaseTag !== tag) throw new Error("install_record_identity_mismatch");
  if (!activated(vaultRoot, record)) throw new Error("install_transaction_incomplete");
  for(const name of Object.keys(record.files))assertVaultPath(vaultRoot,join(dir,name));
  await verifyDirAgainstSpecs(dir, record.files);
}
async function move(source: string, target: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try { renameSync(source, target); return; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EPERM" || attempt >= 4) throw error; await new Promise(resolve => setTimeout(resolve, 150)); }
  }
}
/** Verify the entire set first. A single activation record publishes all assets.
 * Old releases are immutable and remain readable throughout failure or process death. */
export async function commitStagedReleases(stages: { stagingDir: string; assetId: string; tag: string }[], vaultRoot: string): Promise<string[]> {
  const models = join(vaultRoot, "models");assertVaultPath(vaultRoot,models);mkdirSync(models, { recursive: true });
  for(const suffix of ['','-journal','-wal','-shm'])assertVaultPath(vaultRoot,join(models,`.install-lock.sqlite${suffix}`));
  const database = new DatabaseSync(join(models, ".install-lock.sqlite"));
  const transactionId = randomUUID();
  const published: string[] = [];
  const backups: { original: string; backup: string }[] = [];
  const repairs = new Set<string>();
  try {
    database.exec("PRAGMA busy_timeout=0; BEGIN IMMEDIATE");
    const records: InstallRecord[] = [];
    for (const stage of stages) {
      const record = readInstallRecord(stage.stagingDir);
      for(const name of Object.keys(record.files))assertVaultPath(stage.stagingDir,join(stage.stagingDir,name));
      if (record.assetId !== stage.assetId || record.modelReleaseTag !== stage.tag) throw new Error("install_staging_identity_mismatch");
      await verifyDirAgainstSpecs(stage.stagingDir, record.files);
      const target = releaseDir(vaultRoot, stage.assetId, stage.tag);
      if (existsSync(target) && activated(vaultRoot, readInstallRecord(target))) {
        const current = readInstallRecord(target);
        if (Object.keys(current.files).length !== Object.keys(record.files).length || Object.entries(record.files).some(([name,spec]) => current.files[name]?.sha256 !== spec.sha256 || current.files[name]?.bytes !== spec.bytes)) throw new Error("install_tag_conflict");
        try { await verifyInstalledRelease(vaultRoot, stage.assetId, stage.tag); }
        catch { repairs.add(target); } // same pinned identity; retain damaged tree until replacement activates
      }
      records.push(record);
    }
    for (const [index,stage] of stages.entries()) {
      const target = releaseDir(vaultRoot, stage.assetId, stage.tag);
      if (existsSync(target) && !repairs.has(target) && activated(vaultRoot, readInstallRecord(target))) continue;
      if (existsSync(target)) { const backup = `${target}.incomplete-${transactionId}`; await move(target, backup); backups.push({original:target,backup}); }
      writeInstallRecord(stage.stagingDir, { ...records[index]!, transactionId });
      mkdirSync(dirname(target), { recursive: true }); await move(stage.stagingDir, target); published.push(target);
    }
    const activation=join(models,'.transactions',`${transactionId}.json`);assertVaultPath(vaultRoot,activation);atomicWriteFileSync(activation, JSON.stringify({ transactionId, releases: stages.map(({assetId,tag}) => ({assetId,tag})) }));
  } catch (error) {
    for (const target of published.reverse()) rmSync(target, { recursive: true, force: true });
    for (const item of backups.reverse()) renameSync(item.backup, item.original);
    if (((error as {errcode?:number}).errcode ?? 0) % 256 === 5) throw new Error("model_install_busy");
    throw error;
  } finally { database.close(); }
  for (const stage of stages) rmSync(stage.stagingDir, { recursive: true, force: true });
  for (const item of backups) rmSync(item.backup, { recursive: true, force: true });
  return stages.map(stage => releaseDir(vaultRoot, stage.assetId, stage.tag));
}
export async function commitStagedRelease(stagingDir: string, vaultRoot: string, assetId: string, tag: string): Promise<string> {
  return (await commitStagedReleases([{ stagingDir, assetId, tag }], vaultRoot))[0]!;
}
