// Personal transfer, never a recipient attachment. Reuse the existing LAPX
// envelope in bounded chunks, so large scans don't need one huge JSON value.
// The random transfer ID and position are authenticated by each LAPX record.
import { randomUUID } from "node:crypto";
import { setImmediate } from "node:timers/promises";
import { sealLapx, unsealLapx } from "../compat/lapx.ts";
import { inputLimit, uuid } from "./edition.ts";

const chunkSize = 4 * 1024 * 1024;
export const maxSize = 3 * inputLimit;
const single = "lca-personal-v1";
const project = "lca-project-v1";
export const maxRecords = 250;
export const backupLimit = maxSize * 2;
export type PersonalParts = [metadata: Buffer, snapshot: Buffer, result: Buffer, ledger: Buffer];

function checkPassword(password: string) {
  if (password.trim().length < 10 || Buffer.byteLength(password) > 512 || /[\r\n]/.test(password))
    throw new Error("backup_password");
}

export function personalBackup(parts: PersonalParts, password: string) {
  return backupRecords([parts], password);
}

// Authenticate the complete layout without exposing the list of editions.
export async function* backupRecords(records: PersonalParts[], password: string) {
  if (!records.length || records.length > maxRecords) throw new Error("backup_size");
  const magic = records.length === 1 ? single : project;
  const parts = records.flat();
  checkPassword(password);
  const lengths = parts.map((p) => p.length);
  const total = lengths.reduce((a, b) => a + b, 0);
  if (total > maxSize) throw new Error("backup_size");
  const transfer = randomUUID();
  let cursor = 0,
    part = 0,
    offset = 0;
  while (cursor < total) {
    const slice = Buffer.allocUnsafe(Math.min(chunkSize, total - cursor));
    let at = 0;
    while (at < slice.length) {
      const source = parts[part]!;
      const n = source.copy(slice, at, offset);
      at += n;
      offset += n;
      if (offset === source.length) {
        part++;
        offset = 0;
      }
    }
    const frame = sealLapx(
      { magic, lengths, content: slice.toString("base64") },
      transfer + "." + cursor,
      password,
    );
    yield Buffer.from(JSON.stringify(frame) + "\n");
    cursor += slice.length;
    await setImmediate();
  }
}

export async function readPersonalBackup(file: Buffer, password: string): Promise<PersonalParts> {
  const records = await readBackupRecords(file, password);
  if (records.length !== 1) throw new Error("backup_layout");
  return records[0]!;
}

export async function readBackupRecords(file: Buffer, password: string): Promise<PersonalParts[]> {
  checkPassword(password);
  if (file.length > backupLimit) throw new Error("backup_size");
  let cursor = 0,
    total = 0,
    transfer = "",
    lengths: number[] = [];
  let bytes: Buffer | undefined;
  for (let pos = 0; pos < file.length;) {
    const end = file.indexOf(10, pos);
    if (end <= pos || end - pos > 2 * chunkSize) throw new Error("backup_format");
    const { state, matterId } = unsealLapx(JSON.parse(file.toString("utf8", pos, end)), password);
    const data = state as { magic: string; lengths: number[]; content: string };
    if (cursor === 0) {
      transfer = matterId.split(".")[0]!;
      lengths = data.lengths;
      if (
        !uuid.test(transfer) ||
        !Array.isArray(lengths) ||
        lengths.length < 4 || lengths.length > 4 * maxRecords || lengths.length % 4 !== 0 ||
        lengths.some((n) => !Number.isSafeInteger(n) || n < 0)
      )
        throw new Error("backup_layout");
      total = lengths.reduce((a, b) => a + b, 0);
      if (!total || total > maxSize || total > file.length) throw new Error("backup_size");
      // Only allocate once. A second concatenation of the decoded project
      // would double its memory footprint on a low-memory office computer.
      bytes = Buffer.allocUnsafe(total);
    }
    if (
      data.magic !== (lengths.length === 4 ? single : project) ||
      JSON.stringify(data.lengths) !== JSON.stringify(lengths) ||
      matterId !== transfer + "." + cursor
    )
      throw new Error("backup_order");
    const decoded = Buffer.from(data.content, "base64");
    if (!decoded.length || decoded.length !== Math.min(chunkSize, total - cursor))
      throw new Error("backup_truncated");
    decoded.copy(bytes!, cursor);
    cursor += decoded.length;
    pos = end + 1;
    await setImmediate();
  }
  if (!bytes || total !== cursor) throw new Error("backup_truncated");
  let offset = 0;
  const parts = lengths.map(n => bytes.subarray(offset, (offset += n)));
  const records: PersonalParts[] = [];
  for (let i = 0; i < parts.length; i += 4) records.push(parts.slice(i, i + 4) as PersonalParts);
  return records;
}
