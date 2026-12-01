import { closeSync, fsyncSync, linkSync, mkdirSync, openSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";

/** Same-directory commit: readers see a complete previous or next file. */
export function atomicWriteFileSync(path: string, data: string | Uint8Array): void {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    const fd = openSync(temporary, "wx", 0o600);
    try { writeFileSync(fd, data); fsyncSync(fd); }
    finally { closeSync(fd); }
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}

/** Publish a new user output; never replace an existing file, including input. */
export function publishNewFileSync(path: string, data: string | Uint8Array): void {
  const temporary = `${path}.${randomUUID()}.pending`;
  try { atomicWriteFileSync(temporary, data); linkSync(temporary, path); }
  finally { rmSync(temporary, { force: true }); }
}
