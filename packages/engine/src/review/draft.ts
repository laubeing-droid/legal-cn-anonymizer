// This is a local recovery aid, never an approval or a document export.
// An edition hash already binds the immutable input, recipient, matter,
// version, mandatory terms, and recognition settings. Keep only edits.
import { existsSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { CompatReceiptIdentity } from "../compat/receipt-v1.ts";
import { acquireMatterLock, releaseMatterLock } from "../ledger/matterlock.ts";
import { assertVaultPath } from "../ledger/security.ts";
import { atomicWriteFileSync } from "../storage.ts";
import { uuid } from "./edition.ts";

const limit = 16 * 1024 * 1024;

export function openStudioDraft(root: string, matterId: string, edition: string | undefined,
                                kind: "text" | "visual") {
  if (!edition) return undefined;
  if (!uuid.test(matterId) || !/^[a-f0-9]{64}$/.test(edition)) throw Error("draft_identity");
  const path = join(root, "review", "studio", matterId, "draft.json");
  let identity: CompatReceiptIdentity | undefined;
  function localKey() {
    if (identity) return identity;
    const lock = acquireMatterLock(root, "review-signing");
    try {
      identity = CompatReceiptIdentity.ensure(join(root, "review", "signing"));
      return identity;
    } finally { releaseMatterLock(lock); }
  }
  const envelope = (payload: string) => ({ schema: "studio-draft-v1", kind, matterId, edition, payload });
  return {
    load(): unknown {
      assertVaultPath(root, path);
      if (!existsSync(path)) return undefined;
      if (statSync(path).size > limit) throw Error("draft_size");
      const {payload, signature} = JSON.parse(readFileSync(path, "utf8"));
      if (typeof payload !== "string") throw Error("draft_content");
      localKey().verify(envelope(payload), signature);
      return JSON.parse(payload);
    },
    clear() {
      assertVaultPath(root, path);
      rmSync(path, {force:true});
    },
    save(value: unknown) {
      assertVaultPath(root, path);
      const payload = JSON.stringify(value);
      if (typeof payload !== "string" || Buffer.byteLength(payload) > limit) throw Error("draft_size");
      const signature = localKey().sign(envelope(payload));
      const bytes = JSON.stringify({payload, signature});
      if (Buffer.byteLength(bytes) > limit) throw Error("draft_size");
      atomicWriteFileSync(path, bytes);
    },
  };
}
