// Personal transfer, never a recipient attachment. Reuse the existing LAPX
// envelope in bounded chunks, so large scans don't need one huge JSON value.
// The random transfer ID and position are authenticated by each LAPX record.
import { randomUUID } from "node:crypto";
import { setImmediate } from "node:timers/promises";
import { sealLapx, unsealLapx } from "../compat/lapx.ts";
import { inputLimit, uuid } from "./edition.ts";

const chunkSize = 4 * 1024 * 1024;
const maxSize = 3 * inputLimit;
const magic = "lca-personal-v1";
export const backupLimit = maxSize * 2;
export type PersonalParts = [metadata: Buffer, snapshot: Buffer, result: Buffer, ledger: Buffer];

function checkPassword(password: string) {
  if (password.trim().length < 10 || Buffer.byteLength(password) > 512 || /[\r\n]/.test(password))
    throw new Error("backup_password");
}

export async function* personalBackup(parts: PersonalParts, password: string) {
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
  checkPassword(password);
  if (file.length > backupLimit) throw new Error("backup_size");
  let cursor = 0,
    total = 0,
    transfer = "",
    lengths: number[] = [];
  const chunks: Buffer[] = [];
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
        lengths.length !== 4 ||
        lengths.some((n) => !Number.isSafeInteger(n) || n < 0)
      )
        throw new Error("backup_layout");
      total = lengths.reduce((a, b) => a + b, 0);
      if (!total || total > maxSize) throw new Error("backup_size");
    }
    if (
      data.magic !== magic ||
      JSON.stringify(data.lengths) !== JSON.stringify(lengths) ||
      matterId !== transfer + "." + cursor
    )
      throw new Error("backup_order");
    const decoded = Buffer.from(data.content, "base64");
    if (!decoded.length || decoded.length !== Math.min(chunkSize, total - cursor))
      throw new Error("backup_truncated");
    chunks.push(decoded);
    cursor += decoded.length;
    pos = end + 1;
    await setImmediate();
  }
  if (!total || total !== cursor) throw new Error("backup_truncated");
  const bytes = chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks);
  let offset = 0;
  return lengths.map((n) => bytes.subarray(offset, (offset += n))) as PersonalParts;
}
