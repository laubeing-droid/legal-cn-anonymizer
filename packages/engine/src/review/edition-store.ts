import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import { CodeLedger, matterLedgerPath } from "../ledger/ledger.ts";
import { assertVaultPath } from "../ledger/security.ts";
import { publishNewFileSync } from "../storage.ts";
import {
  approvalPath,
  verifyArchivedApproval,
  verifyReviewApproval,
  verifyTextReviewApproval,
  type ReviewApproval,
} from "./approval.ts";
import { reviewEventsPath } from "./archive.ts";
import { edition, editionHash, plain, ruleBytes, sha, uuid, type Edition } from "./edition.ts";
import { backupRecords, maxSize, readBackupRecords, type PersonalParts } from "./studio-backup.ts";

export type State =
  "checking" | "paused" | "queued" | "processing" | "review" | "done" | "failed" | "invalid";
export interface Job extends Edition {
  state: State;
  hasDraft?: boolean;
  retired?: boolean;
  hidden?: boolean;
  archivedId?: string;
  outputHash?: string;
  error?: string;
  panel?: string;
}
interface PersonalRecord {
  item: Edition;
  approval: ReviewApproval;
  trust: { public_key_b64: string; key_id: string };
}

export const outputExt = (job: Pick<Job, "ext">) => ([".jpeg", ".jpg"].includes(job.ext) ? ".png" : job.ext);
export const decode = (bytes: Buffer) => new TextDecoder("utf8", { fatal: true }).decode(bytes);
const outputText = (bytes: Buffer) => new TextDecoder("utf8", { fatal: true, ignoreBOM: true }).decode(bytes);
const body = (item: Edition, input: Buffer, output: Buffer) =>
  plain.has(item.ext) ? ([decode(input), outputText(output)] as const) : ([input, output] as const);

function verifyPersonalRecord(record: PersonalRecord, input: Buffer, output: Buffer) {
  const item = edition(record.item);
  const [source, result] = body(item, input, output);
  const approval = verifyArchivedApproval(record.approval, record.trust, source, result, undefined, item.id);
  if (
    item.hash !== sha(input) ||
    input.length !== item.size ||
    approval.body.editionSha256 !== editionHash(item)
  )
    throw new Error("backup_mismatch");
  if (plain.has(item.ext) && (!approval.body.plan || approval.body.verification?.status !== "pass"))
    throw new Error("backup_incomplete");
  return item;
}
function tableDigest(receipt: ReviewApproval): string | undefined {
  const hash = JSON.parse(receipt.body.plan ?? "{}").ledgerSha256;
  if (hash !== undefined && !/^[0-9a-f]{64}$/.test(hash)) throw new Error("edition_table_invalid");
  return hash;
}

export function editionStore(root: string) {
  function vault(...parts: string[]) {
    const path = join(root, ...parts);
    assertVaultPath(root, path);
    return path;
  }
  const checked = (...names: string[]) => vault("review", "studio", ...names);
  mkdirSync(checked(), { recursive: true, mode: 0o700 });
  const source = (job: Job) => checked(job.id, "source" + job.ext);
  const result = (job: Job) => checked(job.id, "result" + outputExt(job));
  const ledgerPath = (job: Job) => {
    const path = job.archivedId ? checked(job.id, "table.json") : matterLedgerPath(root, job.id);
    assertVaultPath(root, path);
    return path;
  };
  function original(job: Job) {
    const bytes = readFileSync(source(job));
    if (sha(bytes) !== job.hash) throw new Error("snapshot_changed");
    return bytes;
  }

  function verified(job: Job) {
    const input = original(job),
      output = readFileSync(result(job));
    if (job.archivedId) {
      const record: PersonalRecord = JSON.parse(readFileSync(checked(job.id, "archive.json"), "utf8"));
      const item = verifyPersonalRecord(record, input, output);
      if (
        item.id !== job.archivedId ||
        JSON.stringify(item) !== JSON.stringify(edition({ ...job, id: job.archivedId }))
      )
        throw new Error("backup_record_changed");
      return { input, output, approval: record.approval };
    }
    const approval = plain.has(job.ext)
      ? verifyTextReviewApproval(root, decode(input), outputText(output), undefined, job.id)
      : verifyReviewApproval(root, input, output, undefined, job.id);
    if (approval.body.editionSha256 !== editionHash(job)) throw new Error("edition_mismatch");
    return { input, output, approval };
  }
  function table(job: Job, approval: ReviewApproval) {
    const digest = tableDigest(approval);
    if (!digest) throw new Error("edition_missing_table");
    const ledger = CodeLedger.load(ledgerPath(job), digest);
    if (ledger.matterId !== (job.archivedId ?? job.id)) throw new Error("edition_wrong_table");
    return ledger;
  }
  function create(item: Edition, input: Buffer, proposals?: string) {
    const job: Job = { ...edition(item), state: "queued" };
    if (plain.has(job.ext)) decode(input);
    mkdirSync(checked(job.id), { mode: 0o700 });
    try {
      publishNewFileSync(source(job), input);
      if (job.terms.length) publishNewFileSync(checked(job.id, "rules.json"), ruleBytes(job));
      if (proposals) publishNewFileSync(checked(job.id, "proposals.json"), proposals);
      publishNewFileSync(checked(job.id, "item.json"), JSON.stringify(edition(item)));
    } catch (error) {
      purge(job);
      throw error;
    }
    return job;
  }
  function load(): Map<string, Job> {
    const jobs = new Map<string, Job>();
    for (const id of readdirSync(checked())) {
      if (!uuid.test(id)) continue;
      try {
        const raw = JSON.parse(readFileSync(checked(id, "item.json"), "utf8"));
        const item = edition(raw);
        if (id !== item.id || (raw.archivedId !== undefined && !uuid.test(raw.archivedId))) continue;
        const job: Job = {
          ...item,
          state: "paused",
          archivedId: raw.archivedId,
          retired: !!raw.archivedId || existsSync(checked(id, "retired")),
          hidden: existsSync(checked(id, "hidden")),
        };
        if (existsSync(result(job))) job.state = "checking";
        else if (job.archivedId || statSync(source(job)).size !== job.size) job.state = "invalid";
        if (job.state === "paused") job.hasDraft = existsSync(checked(id,"draft.json"));
        jobs.set(id, job);
      } catch {
        /* Interrupted import or unknown index. Never read unindexed payloads. */
      }
    }
    // A sudden shutdown can interrupt the retirement loop after publication
    // of a new revision. A restored archive must never retire live records.
    const latest = new Map<string, number>();
    for (const j of jobs.values())
      if (!j.archivedId) latest.set(j.sourceId, Math.max(latest.get(j.sourceId) ?? 0, j.revision));
    for (const j of jobs.values()) if (!j.archivedId && j.revision < latest.get(j.sourceId)!) retire(j);
    return jobs;
  }
  function retire(job: Job) {
    if (!job.retired) publishNewFileSync(checked(job.id, "retired"), "retired");
    job.retired = true;
  }
  function hide(job: Job, hidden: boolean) {
    if (hidden) {
      if (!job.hidden) publishNewFileSync(checked(job.id, "hidden"), "hidden");
    } else if (job.hidden) unlinkSync(checked(job.id, "hidden"));
    job.hidden = hidden;
  }
  // Only the explicitly selected edition. Never remove any directory tree
  // recursively or touch another edition, even when the source bytes match.
  function purge(job: Job) {
    const id = job.id;
    const paths = [
      source(job),
      result(job),
      checked(id, "rules.json"),
      checked(id, "draft.json"),
      checked(id, "proposals.json"),
      checked(id, "archive.json"),
      checked(id, "table.json"),
    ];
    if (!job.archivedId) {
      paths.push(ledgerPath(job), reviewEventsPath(root, id));
      if (existsSync(result(job)) || job.state === "invalid") {
        let receipt: string | undefined;
        try {
          const [input, output] = body(job, original(job), readFileSync(result(job)));
          receipt = approvalPath(root, id, input, output);
        } catch {
          /* A corrupted snapshot cannot reconstruct the receipt name. */
        }
        if (receipt && existsSync(receipt)) paths.push(receipt);
        else if (existsSync(vault("review", "approvals"))) {
          // Explicit purge of a damaged local copy. Never accept an arbitrary
          // path or a different matter ID from the receipt directory.
          for (const name of readdirSync(vault("review", "approvals"))) {
            if (!/^[a-f0-9]{64}\.json$/.test(name)) continue;
            const path = vault("review", "approvals", name);
            const record = JSON.parse(readFileSync(path, "utf8")).body;
            if (
              record?.matterId === id &&
              sha(JSON.stringify([id, record.inputSha256, record.outputSha256])) + ".json" === name
            )
              paths.push(path);
          }
        }
      }
    }
    const index = checked(id, "item.json");
    for (const path of [...paths, checked(id, "hidden"), checked(id, "retired"), index]) {
      assertVaultPath(root, path);
      if (existsSync(path)) unlinkSync(path);
    }
    if (!readdirSync(checked(id)).length) rmdirSync(checked(id));
  }
  function backupParts(job: Job): PersonalParts {
    const { input, output, approval } = verified(job);
    const record: PersonalRecord = job.archivedId
      ? JSON.parse(readFileSync(checked(job.id, "archive.json"), "utf8"))
      : {
          item: edition(job),
          approval,
          trust: JSON.parse(readFileSync(vault("review", "signing", "receipt-signing-public.json"), "utf8")),
        };
    const hash = tableDigest(approval);
    const bytes = hash ? readFileSync(ledgerPath(job)) : Buffer.alloc(0);
    if ((hash && hash !== sha(bytes)) || (!hash && plain.has(job.ext))) throw new Error("backup_table");
    return [Buffer.from(JSON.stringify(record)), input, output, bytes];
  }
  function backup(items: Job[], password: string) {
    let size = 0;
    const records = items.map(job => {
      if (size + job.size > maxSize) throw new Error("backup_size");
      const parts = backupParts(job);
      for (const part of parts) size += part.length;
      if (size > maxSize) throw new Error("backup_size");
      return parts;
    });
    return backupRecords(records, password);
  }

  function checkRecord([data, input, output, bytes]: PersonalParts) {
    const record: PersonalRecord = JSON.parse(decode(data));
    const item = verifyPersonalRecord(record, input, output);
    const hash = tableDigest(record.approval);
    if (hash ? hash !== sha(bytes) : bytes.length || plain.has(item.ext)) throw new Error("backup_table");
    return { item, record, data, input, output, bytes, hash };
  }

  async function recover(file: Buffer, password: string): Promise<Job[]> {
    const records = (await readBackupRecords(file, password)).map(checkRecord);
    const seed = records[0]!.item.project?.seed;
    if (records.length > 1 && (!seed || records.some(r => r.item.project?.seed !== seed)
        || new Set(records.map(r => r.item.id)).size !== records.length)) throw new Error("backup_project");
    // Verify every signature before writing. On an ordinary write error
    // remove only the new archive directories from this operation.
    const created: Job[] = [];
    try {
      for (const r of records) created.push(importHistory(r));
      return created;
    } catch (error) {
      for (const j of created) purge(j);
      throw error;
    }
  }

  function importHistory({ item, record, data, input, output, bytes, hash }: ReturnType<typeof checkRecord>): Job {
    // A different local directory, no ability to impersonate the old signer.
    // The original matter ID remains inside the archived signed record only.
    const job: Job = {
      ...item,
      id: randomUUID(),
      archivedId: item.id,
      state: "done",
      retired: true,
      outputHash: sha(output),
    };
    mkdirSync(checked(job.id), { mode: 0o700 });
    try {
      if (hash) {
        publishNewFileSync(ledgerPath(job), bytes);
        table(job, record.approval);
      }
      publishNewFileSync(source(job), input);
      publishNewFileSync(result(job), output);
      publishNewFileSync(checked(job.id, "archive.json"), data);
      publishNewFileSync(
        checked(job.id, "item.json"),
        JSON.stringify({ ...edition(job), archivedId: item.id }),
      );
    } catch (error) {
      purge(job);
      throw error;
    }
    return job;
  }
  return {
    checked,
    source,
    result,
    original,
    verified,
    create,
    table,
    load,
    retire,
    hide,
    purge,
    backup,
    recover,
  };
}
