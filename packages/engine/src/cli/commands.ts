#!/usr/bin/env node
// CLI entry (bin names: lca, legal-cn-anonymizer). Commands: scrub over
// stdin/file with the four-mode surface, restore through the matter code
// table, review starts the local human-review loop (ticket 6) over a matter.
//
// Ticket 7 delivery contract: the default is the light tier — mask first,
// then send (默认轻档先遮再发; --mode switches the mask style). The machine
// receipt (sanitization-report-v1) goes to stderr and carries the delivery
// check: a blocked delivery is never written out. NER runs in the ner-worker;
// model/runtime/worker failures block every output channel before publishing; a
// missing model (no vault release, no local copy) is a hard exit-5 failure
// with an offline-bundle / release-channel pointer (ticket F11 owner ruling) —
// never a silent pass.
//
// Exit-code contract (absorbed semantics, aggregated ledger row D6):
//   0 success                       3 unauthorized (matter_not_found / bad
//   1 runtime failure (including      matter id — no authorized record)
//     a blocked delivery check)     4 busy (matter locked / port in use)
//   2 usage error                   5 backend unavailable (ner-worker failed,
//                                     or model missing — ticket F11 owner
//                                     ruling: a run prerequisite, hard fail)
//
// Matter records (ticket 5 seam): --matter keeps the project code table under
// the vault directory (LCA_VAULT_ROOT overrides the root for tests and
// portable runs) — the mapping never leaves the vault boundary. The review
// loop (ticket 6) serves a local panel on 127.0.0.1 and archives every review
// decision event in the same matter record.

import { spawn } from "node:child_process";
import { basename, dirname, extname, join, resolve } from "node:path";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync } from "node:fs";
import { atomicWriteFileSync, publishNewFileSync as writeNewOutput } from "../storage.ts";
import { fileURLToPath } from "node:url";
// Keep document parsers and native image runtimes out of small CLI calls.
import { CodeLedger, matterLedgerPath } from "../ledger/ledger.ts";
import { acquireMatterLock, releaseMatterLock, MatterBusyError } from "../ledger/matterlock.ts";
import { creatorTag, ENGINES_NODE, identityTriple } from "../identity.ts";
import { compileCustomRules, defaultRulesStorePath, loadRulesStore, RulesStoreError, applyRulesChange, saveRulesStore } from "../rules/custom.ts";
import { isMode, MODES } from "../modes.ts";
import { unsealLapx, migrateLapxPrivateToCodeTable, exportCodeTableToLapx, PortableError } from "../compat/lapx.ts";
import { ModelUnavailableError, resolveNerModelSource } from "../ner/model-source.ts";
import { loadOrt } from "../ner/inference.ts";
import { ReviewSession } from "../review/session.ts";
import { ReviewArchive, reviewEventsPath } from "../review/archive.ts";
import { startReviewServer } from "../review/server.ts";
import type { CompiledCustomRules, ImageMaskBox, ImageMaskShape } from "../index.ts";
import { defaultVaultRoot, latestInstalledTag } from "../dist/vault.ts";
import { PDF_FONT_ASSET_ID } from "../dist/font.ts";
import { readClipboard, writeClipboard } from "./clipboard.ts";
import { createEngine, assessDelivery, type ScrubReceipt } from "../engine.ts";
import type { DocxImageReview } from "../review/docx-images.ts";
import { verifyTextReviewApproval } from "../review/approval.ts";
import type { Mode } from "../modes.ts";

const HELP = `legal-cn-anonymizer engine CLI

Usage:
  lca <command> [options]

Commands:
  studio          打开本地工作台，导入文件、逐项核对、下载和恢复
  scrub           sanitize text/DOCX/DOC/PDF/XLSX/XLS/Markdown; default is
                  the light tier: mask first, then send (--mode switches the
                  style); the delivery check blocks a contaminated deliverable;
                  a legacy .doc carrying structures this writeback does not
                  support is refused as legacy_doc_feature_unsupported —
                  在 Word 里另存为 .docx 再处理 (save as .docx in Word and
                  process that)
  restore         restore sanitized text via the matter code table
                  (mask/erase classes are irreversible at type level)
  review          review text/DOCX/DOC/XLSX/XLS/PDF/images locally for a matter
                  (panel on 127.0.0.1; decisions archived in the matter);
                  scanned PDF/images also produce the recognized-text
                  transcript (识别文本脱敏稿 docx) through the same text
                  review chain in the same run — same matter code table as the
                  image deliverable, money/date conservation enforced (ticket 35)
  clip            clipboard / paste-text entry: reads the clipboard (or
                  --text), sanitizes through the same engine, writes the
                  sanitized text back to the clipboard; --restore runs the
                  reverse through a matter code table
  mask-image      burn shape masks into an image's pixels (image writeback
                  ledger row B4): rectangles/ellipses with an adjustable
                  color over a JPG/PNG file; the paint is burned into the
                  pixels — irreversible at type level (the receipt declares
                  reversible=false); boxes come from --rect/--ellipse
                  (repeatable) and/or --boxes-file (JSON box list, the
                  perception-product hand-off form)
  mcp             start the stdio MCP service (ticket F16): the 13 pii_*
                  tools over the official SDK wire, spawned as a child of
                  this command (spawn-type AI entry) — protocol messages own
                  stdout, stdin close exits 0; the same service also ships
                  as the legal-cn-anonymizer/mcp import (exports["./mcp"])
  rules           custom rules store management:
                    rules list               print the store (JSON)
                    rules apply --in <f>     apply one change document (JSON
                    | (stdin)                protocol: revision + add/update/
                                             remove/enable + blacklist/
                                             whitelist + spreadsheetHeader
                                             SearchRows); any violation rejects
                                             the whole document (exit 2)
  lapx            portable-project migration (ticket 24, old-repo contract):
                    lapx export --matter <id> --out <f> [--in <receipt.json>]
                                             encrypt ledger + receipts for old/new readers
                    lapx import --in <f>     unseal a .lapx (Scrypt+AES-GCM
                    | [--matter <id>]        envelope) and migrate the old
                    |                        matter state into this engine's
                                             code table under the vault;
                                             password via stdin/TTY prompt,
                                             never argv; existing matters are
                                             refused (fail-closed)
  doctor          release-face diagnostic (ticket 25 版本漂移机制 #5): the
                  identity triple, node/engines state, the optional native
                  runtime (EP) presence, NER model origin + SHA-256
                  integrity against the pinned manifest, the vault layout
                  with per-copy creator signatures (drift evidence across a
                  global CLI and a host-embedded plugin), and the shipped
                  asset faces; exit 1 if NER or runtime prerequisites fail

Options:
  --mode <mode>   alias | partial | full | blank   (default: partial — the
                  light tier masks before send)
  --pdf-mode <m>  pdf scrub output mode: burn | dual | replace   (default dual;
                  replace = 矢量原位替换, content-stream in-place rewrite, no
                  rasterization, reversible through the matter code table;
                  burn/dual rasterize irreversibly — the three are mutually
                  exclusive; replace ships off by default)
  --in <file>     read input from file             (default: stdin; review requires a file;
                  scrub: document inputs use their native writeback pipeline;
                  requires --out for the binary output)
  --out <file>    create a new output file         (default: stdout; review keeps the document extension;
                  required for document scrub; existing targets are never replaced)
  --matter <id>   project scope: scrub shares and persists the code table,
                  restore reads it (stored under the vault directory)
  --rules <file>  custom rules store (default: <app dir>/custom-rules.json);
                  scrub/clip scan custom rules + blacklist literals and drop
                  whitelist-exact spans
  --text <s>      clip: sanitize this text instead of the clipboard (直贴)
  --reviewed <f>  clip: copy the signed local review output; requires --in
                  original text file and --matter, without changing the approved bytes
  --print         clip: also print the resulting text to stdout
  --restore       clip: restore codes in the clipboard via --matter (reverse)
  --rect <box>    mask-image: box "x,y,width,height" as a rectangle (repeatable)
  --ellipse <box> mask-image: box "x,y,width,height" as an ellipse (repeatable)
  --color <hex>   mask-image: mask color "#RRGGBB" (default #000000)
  --boxes-file <f> mask-image: JSON box list (bare array or {"boxes":[...]}).
                  Entries: {x0,y0,x1,y1} corner boxes — what the perception
                  detectors emit (OCR/face/seal/signature/barcode) — or
                  {x,y,width,height}; optional "shape":"rect"|"ellipse"
                  (default rect); span-style wrappers {"box":{...}} /
                  {"boxes":[...]} accepted; extra fields (score, …) ignored
  --no-store-rules disable stored workbook header rules (default header row 1)
  --seams <list>  comma-separated character offsets where a page ends; receipt
                  spans carry their 1-based page number (页码标识)
  --port <n>      review panel port                (default: an ephemeral free port)
  --model-dir <d> use this model directory instead of the vault/master
                  resolution (offline runs / custom installs)
  --no-ner        disable the NER worker (blocks unreviewed delivery)
  --no-transcript review on scanned PDF/images: skip the recognized-text
                  transcript docx (default on: after the visual review
                  applies, the OCR text plane opens its own review panel and
                  writes <out>.transcript.docx on apply)
  --version       print version
  -h, --help      show this help

Notes:
  - sanitized text goes to stdout (clip: to the clipboard; --print mirrors it
    on stdout); the machine receipt goes to stderr
  - pdf scrub (.pdf --in): the sanitized PDF bytes go to --out and the
    writeback receipt (mode, reversible face, residuals) follows the engine
    receipt on stderr
  - mask-image: the masked image bytes go to --out and the writeback receipt
    (format, boxes, masked pixels, irreversibility face) to stderr; masking
    needs no model, no vault and no matter code table
  - mcp: the child service entry is the same file the exports["./mcp"] face
    ships; --no-ner is forwarded; the child's exit code is this command's
    exit code (a child crash is never a silent zero); the vault directory
    stays the containment boundary
  - a blocked delivery check (privacy/integrity/utility gate failed) prints a
    named error and exits 1 without writing the deliverable
  - model/runtime/worker absence exits 5 before any text, file or clipboard
    output; pending review also blocks output; --no-ner does not bypass it
  - image scrub is not treated as text; mask-image only paints explicit boxes
    and does not certify that all sensitive image content has been detected
  - review: the panel URL goes to stdout; decisions are archived under the
    vault directory and the sanitized output is written at apply time
  - rules apply failures (revision conflict, duplicate/missing rule id, bad
    pattern, list conflicts) are usage errors — named rules_* error, exit 2
  - lapx import failures (wrong password, tampered envelope, existing matter)
    are runtime failures — named portable_project_* error, exit 1; the wrong
    password and a tampered file are the same named failure by design
  - exit codes: 0 success, 1 runtime failure (blocked delivery included),
    2 usage error, 3 unauthorized, 4 busy, 5 backend unavailable (ner-worker
    failed / model not installed — ticket F11: install the offline bundle zip
    into the vault or pull from the model release channel)
`;

/** Unauthorized access to a matter record (CLI exit 3). */
class UnauthorizedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnauthorizedError";
  }
}

/** A resource is held by someone else (CLI exit 4). */
class BusyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BusyError";
  }
}

interface CliArgs {
  reviewed?: string;
  mode: string;
  in?: string;
  out?: string;
  matter?: string;
  rules?: string;
  text?: string;
  seams?: number[];
  port?: number;
  modelDir?: string;
  pdfMode?: string;
  color?: string;
  boxesFile?: string;
  /** mask-image boxes from --rect/--ellipse, in command-line order. */
  maskBoxes: ImageMaskBox[];
  passwordStdin: boolean;
  noNer: boolean;
  noTranscript: boolean;
  noStoreRules: boolean;
  print: boolean;
  restore: boolean;
}

function usageError(message: string): never {
  process.stderr.write(`usage error: ${message}\n\n${HELP}`);
  process.exit(2);
}

function parseArgs(argv: readonly string[]): { command: string; subCommand: string; args: CliArgs } {
  const positional: string[] = [];
  const args: CliArgs = {
    mode: "partial",
    maskBoxes: [],
    passwordStdin: false,
    noNer: false,
    noTranscript: false,
    noStoreRules: false,
    print: false,
    restore: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--mode") {
      const value = argv[i + 1];
      if (value === undefined) usageError("--mode requires a value");
      args.mode = value;
      i += 1;
    } else if (token === "--in") {
      const value = argv[i + 1];
      if (value === undefined) usageError("--in requires a value");
      args.in = value;
      i += 1;
    } else if (token === "--out") {
      const value = argv[i + 1];
      if (value === undefined) usageError("--out requires a value");
      args.out = value;
      i += 1;
    } else if (token === "--matter") {
      const value = argv[i + 1];
      if (value === undefined) usageError("--matter requires a value");
      args.matter = value;
      i += 1;
    } else if (token === "--rules") {
      const value = argv[i + 1];
      if (value === undefined) usageError("--rules requires a value");
      args.rules = value;
      i += 1;
    } else if (token === "--text") {
      const value = argv[i + 1];
      if (value === undefined) usageError("--text requires a value");
      args.text = value;
      i += 1;
    } else if (token === "--reviewed") {
      const value = argv[i + 1];
      if (value === undefined) usageError("--reviewed requires a file");
      args.reviewed = value;
      i += 1;
    } else if (token === "--print") {
      args.print = true;
    } else if (token === "--restore") {
      args.restore = true;
    } else if (token === "--seams") {
      const value = argv[i + 1];
      if (value === undefined) usageError("--seams requires a comma-separated list");
      args.seams = value.split(",").map((part) => {
        const n = Number(part.trim());
        if (!Number.isInteger(n) || n < 0) usageError('--seams requires non-negative integers');
        return n;
      });
      i += 1;
    } else if (token === "--port") {
      const value = argv[i + 1];
      if (value === undefined) usageError("--port requires a value");
      const port = Number(value);
      if (!Number.isInteger(port) || port < 0 || port > 65535) usageError("--port must be a port number");
      args.port = port;
      i += 1;
    } else if (token === "--model-dir") {
      const value = argv[i + 1];
      if (value === undefined) usageError("--model-dir requires a value");
      args.modelDir = value;
      i += 1;
    } else if (token === "--pdf-mode") {
      const value = argv[i + 1];
      if (value === undefined) usageError("--pdf-mode requires a value");
      args.pdfMode = value;
      i += 1;
    } else if (token === "--rect" || token === "--ellipse") {
      const value = argv[i + 1];
      if (value === undefined) usageError(`${token} requires "x,y,width,height"`);
      const parts = value.split(",").map((part) => part.trim());
      if (parts.length !== 4 || parts.some((part) => part.length === 0)) {
        usageError(`${token} expects "x,y,width,height" (4 numbers)`);
      }
      const nums = parts.map((part) => Number(part));
      if (nums.some((n) => !Number.isFinite(n))) {
        usageError(`${token} expects four finite numbers`);
      }
      args.maskBoxes.push({
        x: nums[0]!,
        y: nums[1]!,
        width: nums[2]!,
        height: nums[3]!,
        shape: token === "--rect" ? "rect" : "ellipse",
      });
      i += 1;
    } else if (token === "--color") {
      const value = argv[i + 1];
      if (value === undefined) usageError("--color requires a #RRGGBB value");
      args.color = value;
      i += 1;
    } else if (token === "--boxes-file") {
      const value = argv[i + 1];
      if (value === undefined) usageError("--boxes-file requires a file path");
      args.boxesFile = value;
      i += 1;
    } else if (token === "--no-store-rules") {
      args.noStoreRules = true;
    } else if (token === "--password-stdin") {
      args.passwordStdin = true;
    } else if (token === "--no-ner") {
      args.noNer = true;
    } else if (token === "--no-transcript") {
      args.noTranscript = true;
    } else if (token === "--version") {
      // Release-face identity triple (ticket 25 机制 #1): one version source
      // (package.json), two faces (CLI / plugin status()), no drift.
      process.stdout.write(`${JSON.stringify(identityTriple())}\n`);
      process.exit(0);
    } else if (token === "-h" || token === "--help") {
      process.stdout.write(HELP);
      process.exit(0);
    } else if (token.startsWith("--")) {
      usageError('unknown option');
    } else {
      positional.push(token);
    }
  }
  const command = positional[0] ?? "";
  const subCommand = positional[1] ?? "";
  return { command, subCommand, args };
}

function readInput(args: CliArgs): string {
  const bytes = readFileSync(args.in ?? 0);
  if (bytes.includes(0) || bytes.subarray(0, 4).equals(Buffer.from("%PDF")) || bytes.subarray(0, 2).equals(Buffer.from("PK"))) {
    throw new Error("input_binary_as_text: use the document's native extension");
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

/** Load + compile the custom rules store when --rules is given (ticket 23).
 *  A corrupt store raises RulesStoreError -> runtime failure (exit 1). */
function customRulesOption(args: CliArgs): { customRules: CompiledCustomRules } | Record<string, never> {
  if (args.rules === undefined) return {};
  return { customRules: compileCustomRules(loadRulesStore(args.rules)) };
}

function writeOutput(args: CliArgs, text: string): void {
  if (args.out !== undefined) {
    writeNewOutput(args.out, text);
    return;
  }
  process.stdout.write(text);
  if (text.length > 0 && !text.endsWith("\n")) {
    process.stdout.write("\n");
  }
}

class DeliveryError extends Error {
  readonly exitCode: number;
  constructor(receipt: ScrubReceipt) {
    const decision = assessDelivery(receipt);
    const help = !receipt.ner.available && receipt.ner.reason === "model_unavailable"
      ? "；请安装离线整包或从项目模型发布渠道安装资产，再用 lca doctor 检查。"
      : decision.status === "review_required" ? "；请完成本地复核后导出。" : "";
    super(`delivery_${decision.status}: ${decision.reasons.join(",")}${help}`);
    this.exitCode = receipt.ner.available ? 1 : 5;
  }
}

function requireDelivery(receipt: ScrubReceipt): void {
  if (assessDelivery(receipt).status !== "ready") throw new DeliveryError(receipt);
}

/** Validate the matter id through the ledger-path guard; an invalid id is an
 *  unauthorized matter namespace (exit 3), not a crash (exit 1). */
function matterPathOrUnauthorized(vaultRoot: string, matterId: string): string {
  try {
    return matterLedgerPath(vaultRoot, matterId);
  } catch {
    throw new UnauthorizedError(`ledger_bad_matter_id: ${matterId}`);
  }
}

async function scrub(args: CliArgs): Promise<void> {
  if (!isMode(args.mode)) {
    usageError(`--mode must be one of ${MODES.join(", ")}`);
  }
  if (args.out !== undefined && existsSync(args.out)) throw new Error("output_already_exists");
  if (args.in !== undefined) {
    const format = extname(args.in).toLowerCase();
    if ([".pdf", ".xlsx", ".docx", ".doc", ".xls", ".md", ".markdown"].includes(format)) return scrubDocument(args, format);
    if (!["", ".txt", ".text", ".json"].includes(format)) throw new Error("input_format_unsupported: use a supported document format");
  }
  const input = readInput(args);

  let ledger: CodeLedger | undefined;
  let ledgerPath: string | undefined;
  let lockPath: string | undefined;
  let engine: ReturnType<typeof createEngine> | undefined;
  try {
    if (args.matter !== undefined) {
      const vaultRoot = defaultVaultRoot();
      ledgerPath = matterPathOrUnauthorized(vaultRoot, args.matter);
      lockPath = acquireMatterLock(vaultRoot, args.matter); // busy -> exit 4
      ledger = CodeLedger.loadOrCreate(ledgerPath, args.matter);
    }

    engine = createEngine({
      mode: args.mode,
      ...(args.noNer ? { ner: false } : {}),
      ...(args.modelDir !== undefined ? { ner: { modelDir: args.modelDir } } : {}),
      ...(args.seams !== undefined ? { pageSeams: args.seams } : {}),
      ...(ledger !== undefined ? { ledger } : {}),
      ...customRulesOption(args),
    });
    const result = await engine.scrubText(input);
    requireDelivery(result.receipt);
    if (ledger !== undefined && ledgerPath !== undefined) {
      ledger.save(ledgerPath);
    }
    process.stderr.write(`${JSON.stringify(result.receipt)}\n`);
    writeOutput(args, result.text);
  } finally {
    await engine?.dispose();
    if (lockPath !== undefined) releaseMatterLock(lockPath);
  }
}

async function scrubDocument(args: CliArgs, format: string): Promise<void> {
  const {scrubPdfBuffer,scrubXlsxBuffer,scrubDocxBuffer,scrubDoc97Buffer,scrubXls97Buffer,scrubMd}=await import("../index.ts");
  if (args.out === undefined) usageError("document scrub requires --out <file> (binary output never goes to stdout)");
  if (existsSync(args.out)) throw new Error("output_already_exists");
  if (args.in !== undefined && resolve(args.in) === resolve(args.out)) throw new Error("input_output_same_file");
  const vaultRoot = defaultVaultRoot();
  const ledgerPath = args.matter === undefined ? undefined : matterPathOrUnauthorized(vaultRoot, args.matter);
  const lockPath = args.matter === undefined ? undefined : acquireMatterLock(vaultRoot, args.matter);
  let engine: ReturnType<typeof createEngine> | undefined;
  try {
    const ledger = ledgerPath === undefined ? undefined : CodeLedger.loadOrCreate(ledgerPath, args.matter!);
    engine = createEngine({ mode: args.mode as "partial", ...(args.noNer ? { ner: false } : {}), ...(args.modelDir ? { ner: { modelDir: args.modelDir } } : {}), ...(ledger ? { ledger } : {}), ...customRulesOption(args) });
    let calls = 0;
    const source = { scrubText: async (...input: Parameters<NonNullable<typeof engine>["scrubText"]>) => {
      const result = await engine!.scrubText(...input);
      requireDelivery(result.receipt);
      calls += 1;
      return result;
    } };
    const input = readFileSync(args.in!);
    let output: string | Uint8Array;
    let receipt: unknown;
    let engineReceipt: unknown;
    let usedLedger = ledger;
    if (format === ".pdf") {
      const outputMode = args.pdfMode ?? "dual";
      if (!["burn", "dual", "replace"].includes(outputMode)) usageError("--pdf-mode must be one of burn, dual, replace");
      const result = await scrubPdfBuffer(input, source, { output: outputMode as "burn" | "dual" | "replace" });
      output = result.pdf; engineReceipt = result.receipt; receipt = result.writeback;
    } else if (format === ".docx") {
      // 票32堵漏: embedded images / OLE embeddings / macros must never ride out
      // of the non-review scrub path behind a text-only signature — the same
      // named rejection the review path has always raised.
      const {assertDocxScrubPayloadBlocked}=await import("../review/document.ts");
      await assertDocxScrubPayloadBlocked(input);
      const result = await scrubDocxBuffer(input, source, { removeWatermark: true, removeComments: true });
      if (!result.writeback.textRoundTrip || result.writeback.residualHits !== 0) throw new Error("docx_delivery_blocked");
      output = result.docx; engineReceipt = result.receipt; receipt = result.writeback; usedLedger = result.ledger;
    } else if (format === ".xlsx" || format === ".xls" || format === ".doc") {
      const options = { ledger, file: basename(args.in!), storeRules: !args.noStoreRules, ...(args.rules ? { rulesStorePath: args.rules } : {}) };
      const result = format === ".xlsx" ? await scrubXlsxBuffer(input, source, options)
        : format === ".xls" ? await scrubXls97Buffer(input, source, options) : await scrubDoc97Buffer(input, source, options);
      if (result.writeback.residualHits !== 0 || !result.writeback.structurePreserved) throw new Error("document_delivery_blocked");
      output = "xlsx" in result ? result.xlsx : "xls" in result ? result.xls : result.doc;
      receipt = result.writeback; usedLedger = result.ledger;
    } else {
      const result = await scrubMd(new TextDecoder("utf-8", { fatal: true }).decode(input), source, { ledger });
      if (result.residual.status !== "pass") throw new Error("markdown_delivery_blocked");
      output = result.md; receipt = { engine: result.receipt, anchorsInjected: result.anchorsInjected, residual: result.residual }; usedLedger = result.ledger;
    }
    if (calls === 0) throw new Error("document_text_layer_empty_review_required");
    if (ledgerPath !== undefined && usedLedger !== undefined) usedLedger.save(ledgerPath);
    writeNewOutput(args.out, output);
    if (engineReceipt !== undefined) process.stderr.write(JSON.stringify(engineReceipt) + "\n");
    process.stderr.write(JSON.stringify(receipt) + "\n");
  } finally {
    await engine?.dispose();
    if (lockPath !== undefined) releaseMatterLock(lockPath);
  }
}

function restore(args: CliArgs): void {
  if (args.matter === undefined) {
    usageError("restore requires --matter <id> (the matter code table)");
  }
  const ledgerPath = matterPathOrUnauthorized(defaultVaultRoot(), args.matter);
  if (!existsSync(ledgerPath)) {
    throw new UnauthorizedError(`matter_not_found: ${args.matter}`);
  }
  const ledger = CodeLedger.load(ledgerPath);
  const input = readInput(args);
  const result = ledger.restore(input);
  process.stderr.write(
    `${JSON.stringify({
      schemaVersion: "restore-receipt-v0",
      creator: creatorTag(),
      matterId: ledger.matterId,
      restored: result.restored,
      leftover: result.leftover,
      irreversible: ["partialMask", "fullMask", "erase"],
    })}\n`,
  );
  writeOutput(args, result.text);
}

// ── ticket 35: the recognized-text transcript (识别文本脱敏稿) ──────────────
// After the visual review applied, the initial-scan OCR text plane goes
// through the SAME text review chain as every document — ReviewSession with
// the ticket-29 same-writing propagation and per-entity confirmation, the
// ticket-30 interception detail, and the standing delivery check whose
// utility gate conserves money and legal-event dates against the original
// OCR text (zero difference or the docx is never written). It shares ONE
// matter code table with the image deliverable (same writing -> same code),
// confirmed in this same review run.

async function runTranscriptReview(options: {
  pages: readonly { page: number; state: "blank" | "clean" | "unsolved" | "abnormal" | "overmask"; text: string }[];
  vaultRoot: string;
  matter: string;
  mode: Mode;
  args: CliArgs;
  transcriptPath: string;
  /** Exposes the panel handle so the caller's signal handling reaches it. */
  onServer?: (server: Awaited<ReturnType<typeof startReviewServer>>) => void;
}): Promise<void> {
  const {buildTranscriptText,buildTranscriptDocx}=await import("../review/transcript.ts");
  const transcriptText = buildTranscriptText(options.pages);
  const fileLabel = basename(options.transcriptPath);
  const ledgerPath = matterPathOrUnauthorized(options.vaultRoot, options.matter);
  const lockPath = acquireMatterLock(options.vaultRoot, options.matter); // busy -> exit 4
  let engine: ReturnType<typeof createEngine> | undefined;
  let server: Awaited<ReturnType<typeof startReviewServer>> | undefined;
  try {
    const ledger = CodeLedger.loadOrCreate(ledgerPath, options.matter);
    const archive = ReviewArchive.loadOrCreate(reviewEventsPath(options.vaultRoot, options.matter), options.matter);
    engine = createEngine({
      mode: options.mode,
      ledger,
      file: fileLabel,
      ...(options.args.noNer ? { ner: false } : {}),
      ...(options.args.modelDir !== undefined ? { ner: { modelDir: options.args.modelDir } } : {}),
      ...customRulesOption(options.args),
    });
    // Detection runs once over the transcript; the panel edits the detected
    // span set and apply renders exactly the reviewed plan (no second pass).
    const detection = await engine.detectText(transcriptText);
    const session = new ReviewSession({
      text: transcriptText,
      detection,
      mode: options.mode,
      ledger,
      archive,
      file: fileLabel,
    });
    server = await startReviewServer({
      inputBytes: new TextEncoder().encode(transcriptText),
      renderDocument: async (plan) => {
        const rendered = await engine!.scrubText(transcriptText, { plan });
        if (rendered.receipt.verify.status !== "pass") throw new Error("review_document_part_verification_failed");
        return {
          bytes: await buildTranscriptDocx(rendered.text),
          writeback: { schemaVersion: "transcript-docx-writeback-v1", chars: rendered.text.length },
        };
      },
      vaultRoot: options.vaultRoot,
      session,
      engine,
      outPath: options.transcriptPath,
      ledgerPath,
    });
    process.stdout.write(`transcript panel: ${server.url}\n`);
    options.onServer?.(server);
    await server.closed;
  } finally {
    if (server !== undefined && !server.isClosed) server.close();
    await engine?.dispose();
    if (lockPath !== undefined) releaseMatterLock(lockPath);
  }
}

async function review(args: CliArgs): Promise<void> {
  if (args.matter === undefined) {
    usageError("review requires --matter <id> (the matter record scope)");
  }
  if (args.in === undefined) {
    usageError("review requires --in <file> (the document to review)");
  }
  const studioOrigin = process.send ? process.env.LCA_STUDIO_ORIGIN : undefined;
  const maskCounsel = !!studioOrigin && process.env.LCA_STUDIO_MASK_COUNSEL === "1";
  const reviewFormat = extname(args.in).toLowerCase();
  if (!["", ".txt", ".text", ".json", ".md", ".markdown", ".docx", ".doc", ".xlsx", ".xls", ".pdf", ".png", ".jpg", ".jpeg"].includes(reviewFormat)) {
    throw new Error("review_format_unsupported: binary documents require a format-aware review session");
  }
  if (!isMode(args.mode)) {
    usageError(`--mode must be one of ${MODES.join(", ")}`);
  }
  if (!existsSync(args.in)) {
    throw new Error(`input_not_found: ${args.in}`);
  }
  const vaultRoot = defaultVaultRoot();
  const matter = args.matter;
  if(['.pdf','.png','.jpg','.jpeg'].includes(reviewFormat)){
    const outPath=args.out??`${args.in.slice(0,-reviewFormat.length)}.sanitized${reviewFormat==='.pdf'?'.pdf':'.png'}`;
    if(resolve(outPath)===resolve(args.in))throw new Error('input_output_same_file');
    if(existsSync(outPath))throw new Error('output_already_exists');
    // Ticket 35: the recognized-text transcript is a docx beside the image
    // deliverable (<out stem>.transcript.docx).
    const transcriptOut=`${outPath.replace(/\.(?:pdf|png)$/i,"")}.transcript.docx`;
    const {prepareVisualReview,startVisualReviewServer}=await import("../review/visual.ts");
    const session=await prepareVisualReview(readFileSync(args.in),{format:reviewFormat==='.pdf'?'pdf':'image',
      extraOcr:!!studioOrigin && process.env.LCA_STUDIO_EXTRA_OCR==="1"});
    const engine=createEngine({mode:args.mode,maskCounsel,...(args.noNer?{ner:false}:{}),...(args.modelDir!==undefined?{ner:{modelDir:args.modelDir}}:{}),...customRulesOption(args)});
    let server:Awaited<ReturnType<typeof startVisualReviewServer>>|undefined;
    let transcriptServer:Awaited<ReturnType<typeof startReviewServer>>|undefined;
    const interrupted=()=>{server?.close();transcriptServer?.close();};
    let transcriptPages:ReturnType<typeof session.transcriptPages>|null=null;
    try{
      // 票35b: detection runs with page-level bounded concurrency and publishes
      // pages progressively; the panel opens once the FIRST page is ready and
      // the remaining pages arrive while the reviewer reads. `detect` still
      // resolves only when every page is published — a detection failure
      // closes the panel fail-closed (no transcript chain, no deliverable).
      const detecting=session.detect(engine,{vaultRoot});
      // Observe both promises immediately. On first-page failure the gate
      // and the full run reject together. The CLI must report only a stable
      // error code, never a second unhandled rejection and a stack trace.
      await Promise.race([session.panelReady(),detecting]);
      server=await startVisualReviewServer({studioOrigin,session,vaultRoot,matterId:matter,outPath,...(args.port!==undefined?{port:args.port}:{})});
      process.on('SIGINT',interrupted);process.on('SIGTERM',interrupted);
      if(studioOrigin) process.send!(server.url);
      else process.stdout.write(`review panel: ${server.url}\n`);
      await detecting;
      // Ticket 35: the transcript source (initial-scan OCR text + 票34 verdicts)
      // is fixed once detection fully ran; the visual server disposes the
      // session's perception on close, so the pages are captured here — after
      // the last page published, while the visual server is still open. A
      // cancelled review (panel closed mid-detection) never opens the text chain.
      if(!args.noTranscript&&session.snapshot().phase==='reviewing')transcriptPages=session.transcriptPages();
      await server.closed;
      // Ticket 35 (default on, --no-transcript to skip): only a visual review
      // that actually PUBLISHED its deliverable opens the text chain — the
      // published image output at outPath is the applied signal (this CLI
      // refuses a pre-existing outPath, and a cancelled/blocked review never
      // publishes; 票34 pages must be dispositioned inside the visual gates
      // before that can happen — fail-closed).
      if(args.noTranscript){
        process.stdout.write("transcript: disabled (--no-transcript)\n");
      }else if(!existsSync(outPath)){
        process.stdout.write("transcript: not produced (visual review did not publish an output)\n");
      }else{
        await runTranscriptReview({pages:transcriptPages!,vaultRoot,matter,mode:args.mode,args,transcriptPath:transcriptOut,onServer:s=>{transcriptServer=s;}});
      }
    }finally{process.off('SIGINT',interrupted);process.off('SIGTERM',interrupted);server?.close();await session.dispose();await engine.dispose();}
    return;
  }
  const inputBytes = [".docx", ".doc", ".xlsx", ".xls"].includes(reviewFormat) ? readFileSync(args.in) : undefined;
  if (inputBytes && ([".docx",".xlsx"].includes(reviewFormat) ? !inputBytes.subarray(0,4).equals(Buffer.from("504b0304","hex")) : !inputBytes.subarray(0,8).equals(Buffer.from("d0cf11e0a1b11ae1","hex")))) {
    throw new Error("review_format_unsupported");
  }
  let input = inputBytes === undefined ? readInput(args) : "";
  const ledgerPath = matterPathOrUnauthorized(vaultRoot, matter);
  const lockPath = acquireMatterLock(vaultRoot, matter); // busy -> exit 4
  const project = studioOrigin && process.env.LCA_STUDIO_PROJECT;
  const ledger = CodeLedger.loadOrCreate(ledgerPath, matter, project
    ? (await import("../review/edition.ts")).projectLabel(project) : undefined);
  const archive = ReviewArchive.loadOrCreate(reviewEventsPath(vaultRoot, matter), matter);
  const fileLabel = basename(args.in);
  const engine = createEngine({
    maskCounsel,
    mode: args.mode,
    ledger,
    file: fileLabel,
    ...(args.noNer ? { ner: false } : {}),
    ...(args.modelDir !== undefined ? { ner: { modelDir: args.modelDir } } : {}),
    ...customRulesOption(args),
  });
  let docxImages: DocxImageReview | undefined;
  try {
    const document = inputBytes === undefined ? undefined : await (await import("../review/document.ts")).prepareDocumentReview(inputBytes, engine, ledger, reviewFormat === ".doc" ? "doc" : reviewFormat === ".xlsx" ? "xlsx" : reviewFormat === ".xls" ? "xls" : "docx");
    if (document !== undefined) input = document.text;
    // 票32: image-bearing docx runs the shared perception stack over every
    // embedded word/media part before the panel opens — the same place the
    // visual path detects scanned pages.
    docxImages = document?.images;
    if (docxImages !== undefined) await docxImages.detect(engine, { vaultRoot });
    // Detection runs once; the panel edits the detected span set and apply
    // renders exactly the reviewed plan (no second detection pass).
    // 票33: xlsx review shares one detection run across same-text cells —
    // every cell keeps its own boxes at its own locator.
    const detection = document?.detect !== undefined
      ? await document.detect((text, options) => engine.detectText(text, options))
      : await engine.detectText(input);
    if (studioOrigin && !detection.ner.available) {
      process.exitCode = 5;
      return;
    }
    const session = new ReviewSession({
      text: input,
      detection,
      mode: args.mode,
      ledger,
      archive,
      file: fileLabel,
    });
    if (studioOrigin && !inputBytes && process.env.LCA_STUDIO_REUSE && process.env.LCA_STUDIO_REUSE_HASH) {
      const { reuseEdits } = await import("../review/edition.ts");
      reuseEdits(session, archive, process.env.LCA_STUDIO_REUSE, process.env.LCA_STUDIO_REUSE_HASH, process.env.LCA_STUDIO_AUTHORIZED_SOURCE);
    }
    const outPath = args.out ?? (inputBytes !== undefined ? `${args.in.slice(0, -reviewFormat.length)}.sanitized${reviewFormat}` : `${args.in}.sanitized`);
    let server;
    try {
      server = await startReviewServer({
        studioOrigin,
        ...(document !== undefined ? { inputBytes, renderDocument: document.render } : {}),
        ...(document?.headings !== undefined && document.headings.length > 0 ? { nonContent: document.headings } : {}),
        ...(docxImages !== undefined ? { images: docxImages } : {}),
        vaultRoot,
        session,
        engine,
        outPath,
        ledgerPath,
        ...(args.port !== undefined ? { port: args.port } : {}),
      });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EADDRINUSE") {
        throw new BusyError(`review port busy: ${args.port}`);
      }
      throw error;
    }
    if (studioOrigin) process.send!(server.url);
    else process.stdout.write(
      `review panel: ${server.url}\n`,
    );
    let interrupted = false;
    const onSignal = (): void => {
      interrupted = true;
      server.close();
    };
    process.on("SIGINT", onSignal);
    process.on("SIGTERM", onSignal);
    await server.closed;
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    if (interrupted) process.stdout.write("review interrupted; decisions archived\n");
  } finally {
    await docxImages?.dispose();
    await engine.dispose();
    if (lockPath !== undefined) releaseMatterLock(lockPath);
  }
}

// ── rules sub-command (ticket 23, ledger A13/D6) ────────────────────────────

function rulesStorePath(args: CliArgs): string {
  return args.rules ?? defaultRulesStorePath(defaultVaultRoot());
}

function rulesList(args: CliArgs): void {
  const store = loadRulesStore(rulesStorePath(args));
  process.stdout.write(`${JSON.stringify(store, null, 2)}\n`);
}

function rulesApply(args: CliArgs): void {
  const path = rulesStorePath(args);
  const store = loadRulesStore(path);
  const raw = readInput(args);
  let doc: unknown;
  try {
    doc = JSON.parse(raw);
  } catch (error) {
    usageError('rules apply: change document is not valid JSON');
  }
  try {
    const { store: next, summary } = applyRulesChange(store, doc);
    saveRulesStore(path, next);
    process.stdout.write(
      `${JSON.stringify({
        schemaVersion: "rules-change-result-v0",
        revision: next.revision,
        applied: summary,
      }, null, 2)}\n`,
    );
  } catch (error) {
    if (error instanceof RulesStoreError) usageError(publicFailureCode(error)); // exit 2, named
    throw error;
  }
}

// ── clip command (ticket 23, ledger D7): clipboard / paste-text entry ───────

async function clip(args: CliArgs): Promise<void> {
  if (args.reviewed !== undefined) {
    if (args.restore || args.text !== undefined || args.in === undefined || args.matter === undefined) usageError("clip --reviewed requires --in and --matter; cannot combine --text or --restore");
    if (!["", ".txt", ".text", ".json", ".md", ".markdown"].includes(extname(args.in).toLowerCase())) usageError("clip --reviewed accepts a reviewed text document");
    const vaultRoot=defaultVaultRoot();matterPathOrUnauthorized(vaultRoot,args.matter);
    const lock=acquireMatterLock(vaultRoot,args.matter);
    try {
      const decoder=new TextDecoder("utf-8",{fatal:true}),input=decoder.decode(readFileSync(args.in)),output=decoder.decode(readFileSync(args.reviewed));
      const approval=verifyTextReviewApproval(vaultRoot,input,output,undefined,args.matter);
      writeClipboard(output);
      const receipt={schemaVersion:"clip-reviewed-v1",creator:creatorTag(),source:"signed_review",matterId:args.matter,chars:output.length,clipboard:"written",outputSha256:approval.body.outputSha256};
      if(args.print){writeOutput(args,output);process.stderr.write(JSON.stringify(receipt)+"\n");}
      else process.stdout.write(JSON.stringify(receipt)+"\n");
    } finally {releaseMatterLock(lock);}
    return;
  }
  if (!isMode(args.mode)) {
    usageError(`--mode must be one of ${MODES.join(", ")}`);
  }
  if (args.restore && args.text !== undefined) {
    usageError("clip --restore reads the clipboard; --text is not allowed");
  }
  if (args.restore && args.matter === undefined) {
    usageError("clip --restore requires --matter <id> (the matter code table)");
  }

  let ledger: CodeLedger | undefined;
  let ledgerPath: string | undefined;
  let lockPath: string | undefined;
  let engine: ReturnType<typeof createEngine> | undefined;
  if (args.matter !== undefined) {
    const vaultRoot = defaultVaultRoot();
    ledgerPath = matterPathOrUnauthorized(vaultRoot, args.matter);
    if (args.restore && !existsSync(ledgerPath)) {
      throw new UnauthorizedError(`matter_not_found: ${args.matter}`); // before any clipboard read
    }
  }
  const source = args.text ?? readClipboard(); // ClipboardError -> exit 1

  try {
    if (args.matter !== undefined && ledgerPath !== undefined) {
      lockPath = acquireMatterLock(defaultVaultRoot(), args.matter); // busy -> exit 4
      ledger = CodeLedger.loadOrCreate(ledgerPath, args.matter);
    }

    engine = createEngine({
      mode: args.mode,
      ...(args.noNer ? { ner: false } : {}),
      ...(args.modelDir !== undefined ? { ner: { modelDir: args.modelDir } } : {}),
      ...(ledger !== undefined ? { ledger } : {}),
      ...customRulesOption(args),
    });
    if (args.restore) {
      const ledgerForRestore = ledger!;
      const result = ledgerForRestore.restore(source);
      writeClipboard(result.text); // ClipboardError -> exit 1, nothing written
      process.stderr.write(
        `${JSON.stringify({
          schemaVersion: "restore-receipt-v0",
          creator: creatorTag(),
          matterId: ledgerForRestore.matterId,
          restored: result.restored,
          leftover: result.leftover,
          irreversible: ["partialMask", "fullMask", "erase"],
        })}\n`,
      );
      if (args.print) writeOutput(args, result.text);
      else {
        process.stdout.write(
          `${JSON.stringify({
            schemaVersion: "clip-restore-v0",
            source: "clipboard",
            restored: result.restored,
            clipboard: "written",
          })}\n`,
        );
      }
      return;
    }

    const result = await engine.scrubText(source);
    requireDelivery(result.receipt);
    if (ledger !== undefined && ledgerPath !== undefined) {
      ledger.save(ledgerPath);
    }
    process.stderr.write(`${JSON.stringify(result.receipt)}\n`);
    writeClipboard(result.text); // the sanitized surface replaces the old one
    if (args.print) writeOutput(args, result.text);
    else {
      process.stdout.write(
        `${JSON.stringify({
          schemaVersion: "clip-receipt-v0",
          creator: creatorTag(),
          source: args.text !== undefined ? "text" : "clipboard",
          chars: source.length,
          spans: result.receipt.spans.length,
          clipboard: "written",
        })}\n`,
      );
    }
  } finally {
    await engine?.dispose();
    if (lockPath !== undefined) releaseMatterLock(lockPath);
  }
}

// ── mask-image command (ticket F12): CLI wiring over the ticket-9 pixel
//    masker — zero new masking implementation, the boxes/color ride the same
//    scrubImageBuffer primitive the perception redact modules compose. ────────

function maskBoxShape(value: unknown): ImageMaskShape {
  if (value === undefined) return "rect";
  if (value === "rect" || value === "ellipse") return value;
  usageError('boxes-file: "shape" must be "rect" or "ellipse"');
}

function boxHasNumbers(entry: Record<string, unknown>, keys: readonly string[]): boolean {
  return keys.every((key) => {
    const value = entry[key];
    return typeof value === "number" && Number.isFinite(value);
  });
}

/** One --boxes-file entry → mask boxes (ticket F12 wire contract, the
 *  perception-product hand-off). Accepted forms:
 *  - corner box {x0,y0,x1,y1} — what every perception detector emits
 *    (OCR PixelBox / face / signature / seal bbox / barcode hull);
 *  - ticket-9 box {x,y,width,height};
 *  - {"box":{...}} wrapper (face redact-receipt span entries) and
 *    {"boxes":[...]} wrapper (OCR redact-receipt span entries) — a receipt
 *    span array pastes verbatim;
 *  - arrays nest at any depth. Extra fields (score, landmarks, provenance,
 *    …) are ignored. "shape" ("rect"|"ellipse", default rect) is honored. */
function maskBoxesFromDoc(value: unknown): ImageMaskBox[] {
  if (Array.isArray(value)) {
    return value.flatMap((entry) => maskBoxesFromDoc(entry));
  }
  if (typeof value !== "object" || value === null) {
    usageError('boxes-file: entry is not a box object');
  }
  const entry = value as Record<string, unknown>;
  if (Array.isArray(entry.boxes)) return maskBoxesFromDoc(entry.boxes);
  if (typeof entry.box === "object" && entry.box !== null) return maskBoxesFromDoc(entry.box);
  const shape = maskBoxShape(entry.shape);
  if (boxHasNumbers(entry, ["x0", "y0", "x1", "y1"])) {
    const x0 = entry.x0 as number;
    const y0 = entry.y0 as number;
    return [
      { x: x0, y: y0, width: (entry.x1 as number) - x0, height: (entry.y1 as number) - y0, shape },
    ];
  }
  if (boxHasNumbers(entry, ["x", "y", "width", "height"])) {
    return [
      {
        x: entry.x as number,
        y: entry.y as number,
        width: entry.width as number,
        height: entry.height as number,
        shape,
      },
    ];
  }
  usageError(
    'boxes-file: entry matches neither {x0,y0,x1,y1} nor {x,y,width,height} with finite numbers',
  );
}

async function maskImage(args: CliArgs): Promise<void> {
  if (args.in === undefined) {
    usageError("mask-image requires --in <image file> (jpg/png; binary input is file-only)");
  }
  if (args.out === undefined) {
    usageError("mask-image requires --out <file> (the masked image is binary, never stdout)");
  }
  if (!existsSync(args.in)) {
    throw new Error(`input_not_found: ${args.in}`);
  }
  const boxes = [...args.maskBoxes];
  if (args.boxesFile !== undefined) {
    if (!existsSync(args.boxesFile)) {
      throw new Error(`boxes_file_not_found: ${args.boxesFile}`);
    }
    let doc: unknown;
    try {
      doc = JSON.parse(readFileSync(args.boxesFile, "utf8"));
    } catch (error) {
      usageError('boxes-file is not valid JSON');
    }
    boxes.push(...maskBoxesFromDoc(doc));
  }
  if (boxes.length === 0) {
    usageError("mask-image requires at least one box: --rect/--ellipse or --boxes-file");
  }
  const bytes = readFileSync(args.in);
  const {scrubImageBuffer}=await import("../writeback/image.ts");
  const result = await scrubImageBuffer(
    new Uint8Array(bytes),
    boxes,
    args.color !== undefined ? { color: args.color } : {},
  );
  writeNewOutput(args.out, result.image);
  // Receipt convention (pdf scrub parity): the writeback face goes to stderr.
  process.stderr.write(`${JSON.stringify(result.writeback)}\n`);
}

// ── doctor command (ticket 25, 版本漂移机制 #5): release-face diagnostic ────

interface DoctorReport {
  schemaVersion: "doctor-report-v0";
  package: string;
  version: string;
  modelReleaseTag: string;
  channel: string;
  node: string;
  engines: { declared: string; satisfied: boolean };
  ep: { onnxruntimeNode: "present" | "absent"; note: string };
  nerModel:
    | { origin: "vault" | "master"; modelReleaseTag: string; integrity: "ok" }
    | { origin: "none"; integrity: "not-installed" }
    // origin is unattributable on a failed resolution (vault/master resolve
    // order is internal); the named error carries the detail.
    | { origin: "none"; integrity: "failed"; error: string };
  vault: {
    root: string;
    matters: number;
    /** creator signature -> matter count (version drift evidence). */
    creators: Record<string, number>;
  };
  assets: { pdfFont: "present" | "absent" };
  rulesStore: { path: string; exists: boolean };
}

async function doctor(): Promise<number> {
  const triple = identityTriple();
  const nodeMajor = Number(process.versions.node.split(".")[0]);
  const vaultRoot = defaultVaultRoot();
  const report: DoctorReport = {
    schemaVersion: "doctor-report-v0",
    ...triple,
    node: process.version,
    engines: {
      declared: ENGINES_NODE,
      satisfied: nodeMajor >= Number(/\d+/.exec(ENGINES_NODE)?.[0] ?? "26"),
    },
    ep: { onnxruntimeNode: "absent", note: "未安装推理组件，不能交付" },
    nerModel: { origin: "none", integrity: "not-installed" },
    vault: { root: vaultRoot, matters: 0, creators: {} },
    assets: { pdfFont: "absent" },
    rulesStore: { path: defaultRulesStorePath(vaultRoot), exists: false },
  };

  // EP presence: the optional native runtime, loadable or honestly absent.
  try {
    await loadOrt();
    report.ep = { onnxruntimeNode: "present", note: "onnxruntime-node loaded; session provider: cpu" };
  } catch (error) {
    report.ep = {
      onnxruntimeNode: "absent",
      note: "无法载入本地推理组件，不能交付。请重新解压对应架构的完整离线包。",
    };
  }

  // NER model: origin + pinned-integrity re-verification (fail-closed).
  try {
    const source = await resolveNerModelSource();
    report.nerModel = {
      origin: source.origin,
      modelReleaseTag: source.modelReleaseTag,
      integrity: "ok", // resolveNerModelSource re-verifies every pinned file
    };
  } catch (error) {
    if (error instanceof ModelUnavailableError) {
      report.nerModel = { origin: "none", integrity: "not-installed" };
    } else {
      report.nerModel = {
        origin: "none",
        integrity: "failed",
        error: "ner_model_integrity_failed",
      };
    }
  }

  // Vault: matter records with their creator signatures (per-copy evidence).
  const mattersDir = join(vaultRoot, "matters");
  if (existsSync(mattersDir)) {
    for (const entry of readdirSync(mattersDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      report.vault.matters += 1;
      const tablePath = join(mattersDir, entry.name, "code-table.json");
      if (!existsSync(tablePath)) continue;
      try {
        const table = JSON.parse(readFileSync(tablePath, "utf8")) as { creator?: unknown };
        const creator = typeof table.creator === "string" ? table.creator : "pre-25 (unsigned)";
        report.vault.creators[creator] = (report.vault.creators[creator] ?? 0) + 1;
      } catch {
        report.vault.creators["unreadable"] = (report.vault.creators["unreadable"] ?? 0) + 1;
      }
    }
  }

  // PDF font (ticket F7): rides the model-release channel, never the npm
  // package (review report E5 tarball red line) — presence = a verified vault
  // install of the pdf-font-noto-sans-sc asset.
  report.assets.pdfFont =
    latestInstalledTag(vaultRoot, PDF_FONT_ASSET_ID) !== null ? "present" : "absent";
  report.rulesStore.exists = existsSync(report.rulesStore.path);

  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  return report.nerModel.integrity === "ok" && report.ep.onnxruntimeNode === "present" && report.engines.satisfied ? 0 : 1;
}

// ── lapx sub-command (ticket 24, ledger D8): portable-project migration ─────

async function readPassword(args: CliArgs): Promise<string> {
  if (args.passwordStdin || !process.stdin.isTTY) {
    // non-interactive: the first stdin line is the password (never argv)
    return new Promise((resolvePw, rejectPw) => {
      let data = "";
      process.stdin.setEncoding("utf8");
      process.stdin.on("data", (chunk: string) => {
        data += chunk;
        const newline = data.indexOf("\n");
        if (newline >= 0) {
          const password=data.slice(0,newline).replace(/\r$/, "");
          if (!password) rejectPw(new Error("empty password")); else resolvePw(password);
          process.stdin.destroy();
        }
      });
      process.stdin.on("end", () => {
        const password = data.replace(/\r$/, "");
        if (password) resolvePw(password);
        else rejectPw(new Error("empty password"));
      });
      process.stdin.on("error", rejectPw);
    });
  }
  // Readline writes edited characters to its output. Keep that output off
  // the console, including redraws and cursor movement on a real TTY.
  const { createInterface } = await import("node:readline/promises");
  const { Writable } = await import("node:stream");
  const sink = new Writable({ write(_value, _encoding, done) { done(); } });
  const rl = createInterface({ input: process.stdin, output: sink, terminal: true, historySize: 0 });
  const cancel = new AbortController();
  rl.once("SIGINT", () => cancel.abort());
  process.stderr.write("导出/导入密码（输入不显示） ");
  try {
    const password = await rl.question("", { signal: cancel.signal });
    if (!password) throw new Error("empty password");
    return password;
  } finally {
    rl.close();
    process.stderr.write("\n");
  }
}

async function lapxImport(args: CliArgs): Promise<void> {
  if (args.in === undefined) {
    usageError("lapx import requires --in <file> (the .lapx envelope)");
  }
  const raw = readFileSync(args.in, "utf8");
  let envelope: unknown;
  try {
    envelope = JSON.parse(raw);
  } catch (error) {
    throw new Error(`portable_project_bad_envelope: not valid JSON — ${error instanceof Error ? error.message : String(error)}`);
  }
  const password = await readPassword(args);
  const { matterId: envelopeMatterId, state } = unsealLapx(envelope, password); // PortableError -> exit 1
  const matterId = args.matter ?? envelopeMatterId;
  const vaultRoot = defaultVaultRoot();
  const ledgerPath = matterPathOrUnauthorized(vaultRoot, matterId);
  const migrated = migrateLapxPrivateToCodeTable(state);
  if (migrated.matterId !== matterId || migrated.matterId !== envelopeMatterId) {
    throw new Error(
      `portable_project_matter_mismatch: envelope is ${migrated.matterId}, --matter said ${matterId}`,
    );
  }
  const lock = acquireMatterLock(vaultRoot, matterId);
  let staging: string | undefined;
  try {
    const target = dirname(ledgerPath);
    if (existsSync(target)) throw new Error("portable_project_already_exists");
    mkdirSync(dirname(target), { recursive: true });
    staging = mkdtempSync(join(dirname(target), `.import-${matterId}-`));
    const stagedLedger = join(staging, "code-table.json");
    atomicWriteFileSync(stagedLedger, migrated.codeTableJson);
    CodeLedger.load(stagedLedger);
    atomicWriteFileSync(join(staging, "lapx-private.json"), JSON.stringify(state));
    renameSync(staging, target);
    staging = undefined;
  } finally {
    if (staging !== undefined) rmSync(staging, { recursive: true, force: true });
    releaseMatterLock(lock);
  }
  process.stdout.write(
    `${JSON.stringify(
      {
        schemaVersion: "lapx-import-v0",
        creator: creatorTag(),
        matterId,
        entities: migrated.counts.entities,
        identifierAliases: migrated.counts.identifierAliases,
        codeTable: ledgerPath,
      },
      null,
      2,
    )}\n`,
  );
}

async function lapxExport(args: CliArgs): Promise<void> {
  if (!args.matter || !args.out) usageError("lapx export requires --matter <id> --out <file>");
  const vaultRoot = defaultVaultRoot();
  const path = matterPathOrUnauthorized(vaultRoot, args.matter);
  const password = await readPassword(args);
  const lock = acquireMatterLock(vaultRoot, args.matter, "lapx-export");
  try {
    CodeLedger.load(path);
    const snapshot = join(dirname(path), "lapx-private.json");
    const result = exportCodeTableToLapx(JSON.parse(readFileSync(path, "utf8")), password, {
      ...(existsSync(snapshot) ? { legacyState: JSON.parse(readFileSync(snapshot, "utf8")) } : {}),
      ...(args.in ? { receipts: [JSON.parse(readFileSync(args.in, "utf8"))] } : {}),
    });
    writeNewOutput(args.out, `${JSON.stringify(result.envelope, null, 2)}\n`);
    process.stdout.write(`${JSON.stringify({ matterId: args.matter, exported: true, differences: result.differences })}\n`);
  } finally { releaseMatterLock(lock); }
}

// ── mcp sub-command (ticket F16): the spawn-type AI entry ───────────────────

/** The MCP stdio service entry shipped beside this CLI face: src/cli runs
 *  ../mcp/stdio.ts, dist/cli runs ../mcp/stdio.js — the one service either
 *  way (the file the exports["./mcp"] face points at). */
function mcpStdioEntry(): string {
  const ext = import.meta.url.endsWith(".ts") ? "ts" : "js";
  return join(dirname(fileURLToPath(import.meta.url)), "..", "mcp", `stdio.${ext}`);
}

/** `lca mcp` spawns the stdio MCP service (the 13 pii_* tools over the
 *  official @modelcontextprotocol/sdk wire) with inherited stdio — protocol
 *  messages own stdout exactly as in the direct exports["./mcp"] entry;
 *  stdin close exits 0 (the service's own lifecycle contract). Flags
 *  understood by the service are forwarded (--no-ner); the child's exit
 *  code is this command's exit code, so a child crash is never a silent
 *  zero. */
async function mcp(args: CliArgs, subCommand: string): Promise<void> {
  if (subCommand !== "") {
    usageError('mcp takes no sub-command');
  }
  const entry = mcpStdioEntry();
  if (!existsSync(entry)) {
    throw new Error(`mcp_entry_missing: ${entry}`);
  }
  const forwarded = args.noNer ? ["--no-ner"] : [];
  const child = spawn(process.execPath, [entry, ...forwarded], { stdio: "inherit" });
  const code: number | null = await new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (exitCode) => resolve(exitCode));
  });
  process.exit(code ?? 1);
}

async function main(): Promise<void> {
  const { command, subCommand, args } = parseArgs(process.argv.slice(2));

  if (command === "help" || command === "") {
    process.stdout.write(HELP);
    process.exit(command === "help" ? 0 : 2);
  }
  if (process.send && process.env.LCA_STUDIO_ORIGIN) {
    // Exit with the workbench if it dies, but never let the IPC listener
    // keep a finished review alive and consume a queue slot.
    process.once("disconnect",()=>process.exit(1));
    process.channel?.unref();
  }
  if (command === "scrub") {
    await scrub(args);
  } else if (command === "restore") {
    restore(args);
  } else if (command === "review") {
    await review(args);
  } else if (command === "clip") {
    await clip(args);
  } else if (command === "mask-image") {
    await maskImage(args);
  } else if (command === "mcp") {
    await mcp(args, subCommand);
  } else if (command === "rules") {
    if (subCommand === "list") rulesList(args);
    else if (subCommand === "apply") rulesApply(args);
    else usageError('rules: unknown sub-command (use list | apply)');
  } else if (command === "lapx") {
    if (subCommand === "import") await lapxImport(args);
    else if (subCommand === "export") await lapxExport(args);
    else usageError('lapx: unknown sub-command (use import | export)');
  } else if (command === "doctor") {
    process.exit(await doctor());
  } else {
    usageError('unknown command');
  }
}

// Public errors carry stable codes only; exception messages may contain file
// paths, rule literals or fragments of the input document.
function publicFailureCode(error: unknown): string {
  const code = error instanceof Error ? error.message.split(':', 1)[0]! : '';
  const allowed = new Set([
    'input_not_found', 'input_binary_as_text', 'input_format_unsupported', 'input_output_same_file',
    'output_already_exists', 'boxes_file_not_found', 'review_format_unsupported',
    'review_approval_mismatch', 'review_approval_signature_invalid', 'review_approval_plan_mismatch',
    'review_approval_unavailable_or_invalid', 'review_approval_complete_plan_required', 'review_approval_utility_failed',
    'docx_delivery_blocked', 'document_delivery_blocked', 'markdown_delivery_blocked',
    'document_text_layer_empty_review_required', 'clipboard_tool_failed', 'clipboard_unsupported',
    'portable_project_bad_envelope', 'portable_project_matter_mismatch', 'portable_project_already_exists',
    'rules_bad_rule', 'rules_bad_document', 'rules_list_conflict', 'rules_revision_conflict',
    'rules_add_exists', 'rules_update_missing', 'rules_remove_missing', 'rules_enable_missing',
    'mcp_entry_missing', 'matter_not_found', 'ledger_bad_matter_id',
    'xlsx_payload_visual_review_required', 'xlsx_defined_names_review_required', 'xlsx_sheet_name_sensitive_review_required',
    'xlsx_external_resource_review_required', 'review_xlsx_structure_verification_failed',
    'docx_payload_visual_review_required', 'docx_external_resource_review_required', 'docx_external_relationship_invalid',
    'docx_main_namespace_unsupported', 'docx_package_namespace_unsupported', 'docx_package_nonempty_element',
    'review_cross_part_span', 'review_document_parser_drift', 'review_document_writeback_failed',
    'vault_root_not_exclusive', 'vault_security_marker_invalid', 'vault_security_initialization_failed',
    'vault_path_outside_root', 'vault_reparsepoint_not_supported',
    'ocr_model_unavailable','ocr_model_mismatch','face_model_unavailable','face_model_mismatch',
    'seal_model_unavailable','seal_model_mismatch','signature_model_unavailable','signature_model_mismatch',
    'legacy_doc_feature_unsupported', 'image_bad_color', 'image_bad_box', 'image_unsupported_depth', 'image_unsupported_format',
  ]);
  if (error instanceof Error && error.message === "image_bad_box:outside-canvas") return error.message;
  if (allowed.has(code)) return code;
  if (/^(?:doc97|xls97|visual)_[a-z0-9_]{1,100}$/.test(code)) return code;
  const systemCode = (error as NodeJS.ErrnoException | null)?.code;
  if (typeof systemCode === 'string' && ['ENOENT', 'EACCES', 'EPERM', 'EEXIST', 'ENOSPC', 'EBUSY'].includes(systemCode)) return systemCode;
  return 'operation_failed';
}

try {
  await main();
  process.exitCode ??= 0;
} catch (error) {
  if (error instanceof DeliveryError) {
    process.stderr.write(error.message + "\n");
    process.exitCode = error.exitCode;
  } else if (error instanceof UnauthorizedError) {
    process.stderr.write(`unauthorized: ${publicFailureCode(error)}\n`);
    process.exitCode = 3;
  } else if (error instanceof MatterBusyError || error instanceof BusyError) {
    process.stderr.write(`busy: ${error instanceof MatterBusyError ? 'matter_busy' : 'review_port_busy'}\n`);
    process.exitCode = 4;
  } else if (error instanceof PortableError) {
    // wrong password ≡ tampered file: one named failure, old contract
    process.stderr.write(`portable failure: ${error.errorCode}\n`);
    process.exitCode = 1;
  } else {
    const code=publicFailureCode(error);
    process.stderr.write(`runtime failure: ${code}\n`);
    process.exitCode = code==="visual_primary_ner_unavailable" ||
      /^(?:ocr|face|signature|seal)_model_(?:unavailable|mismatch)$/.test(code) ? 5 : 1;
  }
}
