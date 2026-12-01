#!/usr/bin/env node
// CLI entry (bin names: lca, legal-cn-anonymizer). Commands: scrub over
// stdin/file with the four-mode surface, restore through the matter code
// table, review starts the local human-review loop (ticket 6) over a matter.
//
// Ticket 7 delivery contract: the default is the light tier — mask first,
// then send (默认轻档先遮再发; --mode switches the mask style). The machine
// receipt (sanitization-report-v1) goes to stderr and carries the delivery
// check: a blocked delivery is never written out. NER runs in the ner-worker;
// a worker failure mid-run keeps the rules-only delivery flagged, and a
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
import { basename, dirname, join } from "node:path";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  CodeLedger,
  compileCustomRules,
  createEngine,
  creatorTag,
  defaultRulesStorePath,
  ENGINES_NODE,
  identityTriple,
  isMode,
  loadRulesStore,
  loadOrt,
  matterLedgerPath,
  MODES,
  acquireMatterLock,
  releaseMatterLock,
  MatterBusyError,
  ModelUnavailableError,
  ReviewArchive,
  ReviewSession,
  reviewEventsPath,
  resolveNerModelSource,
  RulesStoreError,
  applyRulesChange,
  saveRulesStore,
  scrubPdfBuffer,
  scrubXlsxBuffer,
  scrubImageBuffer,
  startReviewServer,
  unsealLapx,
  migrateLapxPrivateToCodeTable,
  exportCodeTableToLapx,
  PortableError,
} from "../index.ts";
import type { CompiledCustomRules, ImageMaskBox, ImageMaskShape } from "../index.ts";
import { defaultVaultRoot, latestInstalledTag } from "../dist/vault.ts";
import { PDF_FONT_ASSET_ID } from "../dist/font.ts";
import { readClipboard, writeClipboard } from "./clipboard.ts";

const HELP = `legal-cn-anonymizer engine CLI

Usage:
  lca <command> [options]

Commands:
  scrub           sanitize text (rules + NER via the ner-worker); default is
                  the light tier: mask first, then send (--mode switches the
                  style); the delivery check blocks a contaminated deliverable
  restore         restore sanitized text via the matter code table
                  (mask/erase classes are irreversible at type level)
  review          start the local human-review loop for a matter
                  (panel on 127.0.0.1; decisions archived in the matter)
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
                  asset faces; exit 1 only on a present-but-tampered model

Options:
  --mode <mode>   alias | partial | full | blank   (default: partial — the
                  light tier masks before send)
  --pdf-mode <m>  pdf scrub output mode: burn | dual | replace   (default dual;
                  replace = 矢量原位替换, content-stream in-place rewrite, no
                  rasterization, reversible through the matter code table;
                  burn/dual rasterize irreversibly — the three are mutually
                  exclusive; replace ships off by default)
  --in <file>     read input from file             (default: stdin; review requires a file;
                  scrub: a .pdf input routes through the PDF pipeline and
                  requires --out for the binary output)
  --out <file>    write output to file             (default: stdout; review default: <in>.sanitized;
                  required for pdf scrub)
  --matter <id>   project scope: scrub shares and persists the code table,
                  restore reads it (stored under the vault directory)
  --rules <file>  custom rules store (default: <app dir>/custom-rules.json);
                  scrub/clip scan custom rules + blacklist literals and drop
                  whitelist-exact spans
  --text <s>      clip: sanitize this text instead of the clipboard (直贴)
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
  --no-ner        disable the NER worker (rules-only path)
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
    } else if (token === "--print") {
      args.print = true;
    } else if (token === "--restore") {
      args.restore = true;
    } else if (token === "--seams") {
      const value = argv[i + 1];
      if (value === undefined) usageError("--seams requires a comma-separated list");
      args.seams = value.split(",").map((part) => {
        const n = Number(part.trim());
        if (!Number.isInteger(n) || n < 0) usageError(`--seams: "${part}" is not a non-negative integer`);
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
        usageError(`${token} expects "x,y,width,height" (4 numbers), got "${value}"`);
      }
      const nums = parts.map((part) => Number(part));
      if (nums.some((n) => !Number.isFinite(n))) {
        usageError(`${token} expects four finite numbers, got "${value}"`);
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
    } else if (token === "--version") {
      // Release-face identity triple (ticket 25 机制 #1): one version source
      // (package.json), two faces (CLI / plugin status()), no drift.
      process.stdout.write(`${JSON.stringify(identityTriple())}\n`);
      process.exit(0);
    } else if (token === "-h" || token === "--help") {
      process.stdout.write(HELP);
      process.exit(0);
    } else if (token.startsWith("--")) {
      usageError(`unknown option ${token}`);
    } else {
      positional.push(token);
    }
  }
  const command = positional[0] ?? "";
  const subCommand = positional[1] ?? "";
  return { command, subCommand, args };
}

function readInput(args: CliArgs): string {
  return args.in !== undefined ? readFileSync(args.in, "utf8") : readFileSync(0, "utf8");
}

/** Load + compile the custom rules store when --rules is given (ticket 23).
 *  A corrupt store raises RulesStoreError -> runtime failure (exit 1). */
function customRulesOption(args: CliArgs): { customRules: CompiledCustomRules } | Record<string, never> {
  if (args.rules === undefined) return {};
  return { customRules: compileCustomRules(loadRulesStore(args.rules)) };
}

function writeOutput(args: CliArgs, text: string): void {
  if (args.out !== undefined) {
    writeFileSync(args.out, text, "utf8");
    return;
  }
  process.stdout.write(text);
  if (text.length > 0 && !text.endsWith("\n")) {
    process.stdout.write("\n");
  }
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

/** The ner backend produced no model output this run (exit 5, the backend/
 *  dependency-unavailable tier). Two named faces:
 *  - ner_worker_failed / ner_inference_failed: the worker hit a real failure
 *    mid-run — the rules-only delivery stays (flagged) as before.
 *  - model_unavailable (ticket F11, owner ruling ㉙): no vault release and no
 *    local model copy is a run prerequisite not met — hard-failed with an
 *    offline-bundle / release-channel pointer instead of the soft exit 0. */
function backendUnavailable(receipt: { ner: { available: boolean; reason?: string } }): boolean {
  return (
    !receipt.ner.available &&
    (receipt.ner.reason === "ner_worker_failed" ||
      receipt.ner.reason === "ner_inference_failed" ||
      receipt.ner.reason === "model_unavailable")
  );
}

/** The exit-5 stderr flag, named per reason. model_unavailable carries the
 *  remediation pointer (offline bundle / release channel, ticket F11). */
function backendUnavailableNotice(receipt: { ner: { available: boolean; reason?: string } }): string {
  const reason = receipt.ner.available ? "unknown" : String(receipt.ner.reason);
  if (reason === "model_unavailable") {
    return (
      `backend unavailable: model_unavailable — the NER model is not installed ` +
      "(no vault release, no local copy). 运行前提不满足：安装离线整包 zip 到 vault、" +
      "或从模型发布渠道拉取（首跑拉取）、或 --model-dir 指向本地模型目录；" +
      "本次仅规则层交付，姓名等 NER 实体不保证命中，使用前须人工确认\n"
    );
  }
  return `backend unavailable: ner receipt reason=${reason} (output is rules-only; use --no-ner to silence)\n`;
}

/** Honest notice for the remaining soft NER-absence face (optional native
 *  runtime skipped by --omit=optional). model_unavailable left the soft path
 *  in ticket F11 (hard exit-5). Printed BEFORE the receipt line so the
 *  receipt stays stderr's last line on a green run. */
function softNerNotice(receipt: { ner: { available: boolean; reason?: string } }): string | null {
  if (receipt.ner.available) return null;
  if (receipt.ner.reason === "runtime_dependency_absent") {
    return (
      `ner unavailable (${receipt.ner.reason}): rules-only output — ` +
      "姓名等 NER 实体不保证命中，姓名覆盖=人工复核兜底；使用前须人工确认\n"
    );
  }
  return null;
}

async function scrub(args: CliArgs): Promise<void> {
  if (!isMode(args.mode)) {
    usageError(`--mode must be one of ${MODES.join(", ")}`);
  }
  // Ticket F10: a .pdf input routes through the PDF writeback family with
  // --pdf-mode selecting the output face (burn | dual | replace; default
  // dual — the in-place replace face ships OFF, 参考机制同口径).
  if (args.in !== undefined && /\.pdf$/i.test(args.in)) {
    return scrubPdf(args);
  }
  if (args.in !== undefined && /\.xlsx$/i.test(args.in)) return scrubXlsx(args);
  const input = readInput(args);

  let ledger: CodeLedger | undefined;
  let ledgerPath: string | undefined;
  let lockPath: string | undefined;
  if (args.matter !== undefined) {
    const vaultRoot = defaultVaultRoot();
    ledgerPath = matterPathOrUnauthorized(vaultRoot, args.matter);
    lockPath = acquireMatterLock(vaultRoot, args.matter); // busy -> exit 4
    ledger = CodeLedger.loadOrCreate(ledgerPath, args.matter);
  }

  const engine = createEngine({
    mode: args.mode,
    ...(args.noNer ? { ner: false } : {}),
    ...(args.modelDir !== undefined ? { ner: { modelDir: args.modelDir } } : {}),
    ...(args.seams !== undefined ? { pageSeams: args.seams } : {}),
    ...(ledger !== undefined ? { ledger } : {}),
    ...customRulesOption(args),
  });
  try {
    const result = await engine.scrubText(input);
    // Delivery check gate: a blocked deliverable is never sent out.
    if (result.receipt.verify.status === "blocked") {
      const { gates, residuals } = result.receipt.verify;
      const failed = Object.entries(gates)
        .filter(([, value]) => value === "fail")
        .map(([name]) => name)
        .join(",");
      process.stderr.write(
        `delivery check blocked: ${failed} ` +
          `(ruleResidual=${residuals.ruleResidual} ledgerSurfaceResidual=${residuals.ledgerSurfaceResidual} ` +
          `renderDrift=${residuals.renderDrift} moneyInvariantFailures=${residuals.moneyInvariantFailures} ` +
          `legalDateInvariantFailures=${residuals.legalDateInvariantFailures})\n`,
      );
      process.exitCode = 1; // return through finally so the matter lock releases
      return;
    }
    if (ledger !== undefined && ledgerPath !== undefined) {
      ledger.save(ledgerPath);
    }
    const notice = softNerNotice(result.receipt);
    if (notice !== null) process.stderr.write(notice);
    process.stderr.write(`${JSON.stringify(result.receipt)}\n`);
    writeOutput(args, result.text);
    if (backendUnavailable(result.receipt)) {
      process.stderr.write(backendUnavailableNotice(result.receipt));
      process.exitCode = 5;
      return;
    }
  } finally {
    await engine.dispose();
    if (lockPath !== undefined) releaseMatterLock(lockPath);
  }
}

async function scrubXlsx(args: CliArgs): Promise<void> {
  if (args.out === undefined) usageError("xlsx scrub requires --out <file>");
  const vaultRoot = defaultVaultRoot();
  const ledgerPath = args.matter === undefined ? undefined : matterPathOrUnauthorized(vaultRoot, args.matter);
  const lockPath = args.matter === undefined ? undefined : acquireMatterLock(vaultRoot, args.matter);
  let engine: ReturnType<typeof createEngine> | undefined;
  try {
    engine = createEngine({ mode: args.mode as "partial", ...(args.noNer ? { ner: false } : {}), ...(args.modelDir ? { ner: { modelDir: args.modelDir } } : {}), ...customRulesOption(args) });
    let unavailableNotice: string | undefined;
    const source = { scrubText: async (...input: Parameters<NonNullable<typeof engine>["scrubText"]>) => {
      const result = await engine!.scrubText(...input);
      if (backendUnavailable(result.receipt)) unavailableNotice = backendUnavailableNotice(result.receipt);
      return result;
    } };
    const ledger = ledgerPath === undefined ? undefined : CodeLedger.loadOrCreate(ledgerPath, args.matter!);
    const result = await scrubXlsxBuffer(readFileSync(args.in!), source, { ledger, file: basename(args.in!), storeRules: !args.noStoreRules, ...(args.rules ? { rulesStorePath: args.rules } : {}) });
    if (result.writeback.residualHits !== 0 || !result.writeback.structurePreserved) throw new Error("xlsx_delivery_blocked");
    writeFileSync(args.out!, result.xlsx);
    if (ledgerPath !== undefined) result.ledger.save(ledgerPath);
    process.stderr.write(JSON.stringify(result.writeback) + "\n");
    if (unavailableNotice !== undefined) { process.stderr.write(unavailableNotice); process.exitCode = 5; }
  } finally {
    await engine?.dispose();
    if (lockPath !== undefined) releaseMatterLock(lockPath);
  }
}

// ── pdf scrub (.pdf input, ticket F10): --pdf-mode burn|dual|replace ────────

function pdfModeOption(args: CliArgs): "burn" | "dual" | "replace" {
  const value = args.pdfMode ?? "dual"; // 默认关：replace 永不作默认
  if (value !== "burn" && value !== "dual" && value !== "replace") {
    usageError(`--pdf-mode must be one of burn, dual, replace`);
  }
  return value;
}

async function scrubPdf(args: CliArgs): Promise<void> {
  const pdfMode = pdfModeOption(args);
  if (!isMode(args.mode)) {
    usageError(`--mode must be one of ${MODES.join(", ")}`);
  }
  if (args.out === undefined) {
    usageError("pdf scrub requires --out <file> (binary output never goes to stdout)");
  }
  if (!existsSync(args.in!)) {
    throw new Error(`input_not_found: ${args.in}`);
  }
  let ledger: CodeLedger | undefined;
  let ledgerPath: string | undefined;
  let lockPath: string | undefined;
  if (args.matter !== undefined) {
    const vaultRoot = defaultVaultRoot();
    ledgerPath = matterPathOrUnauthorized(vaultRoot, args.matter);
    lockPath = acquireMatterLock(vaultRoot, args.matter); // busy -> exit 4
    ledger = CodeLedger.loadOrCreate(ledgerPath, args.matter);
  }
  const engine = createEngine({
    mode: args.mode,
    ...(args.noNer ? { ner: false } : {}),
    ...(args.modelDir !== undefined ? { ner: { modelDir: args.modelDir } } : {}),
    ...(ledger !== undefined ? { ledger } : {}),
    ...customRulesOption(args),
  });
  try {
    const bytes = readFileSync(args.in!);
    const result = await scrubPdfBuffer(new Uint8Array(bytes), engine, { output: pdfMode });
    // ScrubPdfResult.receipt is the engine receipt typed as unknown at the
    // writeback seam; narrow to the faces the CLI gate needs (same fields the
    // text path reads off the typed receipt).
    const receipt = result.receipt as {
      verify: {
        status: string;
        gates: Record<string, string>;
        residuals: {
          ruleResidual: number;
          ledgerSurfaceResidual: number;
          renderDrift: number;
          moneyInvariantFailures: number;
          legalDateInvariantFailures: number;
        };
      };
      ner: { available: boolean; reason?: string };
    };
    if (receipt.verify.status === "blocked") {
      const { gates, residuals } = receipt.verify;
      const failed = Object.entries(gates)
        .filter(([, value]) => value === "fail")
        .map(([name]) => name)
        .join(",");
      process.stderr.write(
        `delivery check blocked: ${failed} ` +
          `(ruleResidual=${residuals.ruleResidual} ledgerSurfaceResidual=${residuals.ledgerSurfaceResidual} ` +
          `renderDrift=${residuals.renderDrift} moneyInvariantFailures=${residuals.moneyInvariantFailures} ` +
          `legalDateInvariantFailures=${residuals.legalDateInvariantFailures})\n`,
      );
      process.exitCode = 1;
      return;
    }
    if (ledger !== undefined && ledgerPath !== undefined) {
      ledger.save(ledgerPath);
    }
    const notice = softNerNotice(receipt);
    if (notice !== null) process.stderr.write(notice);
    process.stderr.write(`${JSON.stringify(receipt)}\n`);
    process.stderr.write(`${JSON.stringify(result.writeback)}\n`);
    writeFileSync(args.out, result.pdf);
    if (backendUnavailable(receipt)) {
      process.stderr.write(backendUnavailableNotice(receipt));
      process.exitCode = 5;
      return;
    }
  } finally {
    await engine.dispose();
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

async function review(args: CliArgs): Promise<void> {
  if (args.matter === undefined) {
    usageError("review requires --matter <id> (the matter record scope)");
  }
  if (args.in === undefined) {
    usageError("review requires --in <file> (the document to review)");
  }
  if (!isMode(args.mode)) {
    usageError(`--mode must be one of ${MODES.join(", ")}`);
  }
  if (!existsSync(args.in)) {
    throw new Error(`input_not_found: ${args.in}`);
  }
  const vaultRoot = defaultVaultRoot();
  const matter = args.matter;
  const ledgerPath = matterPathOrUnauthorized(vaultRoot, matter);
  const lockPath = acquireMatterLock(vaultRoot, matter); // busy -> exit 4
  const ledger = CodeLedger.loadOrCreate(ledgerPath, matter);
  const archive = ReviewArchive.loadOrCreate(reviewEventsPath(vaultRoot, matter), matter);
  const fileLabel = basename(args.in);
  const input = readFileSync(args.in, "utf8");

  const engine = createEngine({
    mode: args.mode,
    ledger,
    file: fileLabel,
    ...(args.noNer ? { ner: false } : {}),
    ...(args.modelDir !== undefined ? { ner: { modelDir: args.modelDir } } : {}),
    ...customRulesOption(args),
  });
  try {
    // Detection runs once; the panel edits the detected span set and apply
    // renders exactly the reviewed plan (no second detection pass).
    const detection = await engine.detectText(input);
    const session = new ReviewSession({
      text: input,
      detection,
      mode: args.mode,
      ledger,
      archive,
      file: fileLabel,
    });
    const outPath = args.out ?? `${args.in}.sanitized`;
    let server;
    try {
      server = await startReviewServer({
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
    process.stdout.write(
      `review panel: ${server.url}\nmatter: ${matter}\nin: ${args.in}\nout: ${outPath}\n`,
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
    usageError(`rules apply: change document is not valid JSON — ${error instanceof Error ? error.message : String(error)}`);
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
    if (error instanceof RulesStoreError) usageError(error.message); // exit 2, named
    throw error;
  }
}

// ── clip command (ticket 23, ledger D7): clipboard / paste-text entry ───────

async function clip(args: CliArgs): Promise<void> {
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
  if (args.matter !== undefined) {
    const vaultRoot = defaultVaultRoot();
    ledgerPath = matterPathOrUnauthorized(vaultRoot, args.matter);
    if (args.restore && !existsSync(ledgerPath)) {
      throw new UnauthorizedError(`matter_not_found: ${args.matter}`); // before any clipboard read
    }
  }
  const source = args.text ?? readClipboard(); // ClipboardError -> exit 1

  if (args.matter !== undefined && ledgerPath !== undefined) {
    lockPath = acquireMatterLock(defaultVaultRoot(), args.matter); // busy -> exit 4
    ledger = CodeLedger.loadOrCreate(ledgerPath, args.matter);
  }

  const engine = createEngine({
    mode: args.mode,
    ...(args.noNer ? { ner: false } : {}),
    ...(args.modelDir !== undefined ? { ner: { modelDir: args.modelDir } } : {}),
    ...(ledger !== undefined ? { ledger } : {}),
    ...customRulesOption(args),
  });
  try {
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
    // Delivery check gate: a blocked deliverable is never sent out.
    if (result.receipt.verify.status === "blocked") {
      const { gates, residuals } = result.receipt.verify;
      const failed = Object.entries(gates)
        .filter(([, value]) => value === "fail")
        .map(([name]) => name)
        .join(",");
      process.stderr.write(
        `delivery check blocked: ${failed} ` +
          `(ruleResidual=${residuals.ruleResidual} ledgerSurfaceResidual=${residuals.ledgerSurfaceResidual} ` +
          `renderDrift=${residuals.renderDrift} moneyInvariantFailures=${residuals.moneyInvariantFailures} ` +
          `legalDateInvariantFailures=${residuals.legalDateInvariantFailures})\n`,
      );
      process.exitCode = 1; // return through finally so the matter lock releases
      return;
    }
    if (ledger !== undefined && ledgerPath !== undefined) {
      ledger.save(ledgerPath);
    }
    const notice = softNerNotice(result.receipt);
    if (notice !== null) process.stderr.write(notice);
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
    if (backendUnavailable(result.receipt)) {
      process.stderr.write(backendUnavailableNotice(result.receipt));
      process.exitCode = 5;
    }
  } finally {
    await engine.dispose();
    if (lockPath !== undefined) releaseMatterLock(lockPath);
  }
}

// ── mask-image command (ticket F12): CLI wiring over the ticket-9 pixel
//    masker — zero new masking implementation, the boxes/color ride the same
//    scrubImageBuffer primitive the perception redact modules compose. ────────

function maskBoxShape(value: unknown): ImageMaskShape {
  if (value === undefined) return "rect";
  if (value === "rect" || value === "ellipse") return value;
  usageError(`boxes-file: "shape" must be "rect" or "ellipse", got ${JSON.stringify(value)}`);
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
    usageError(`boxes-file: entry is not a box object (${JSON.stringify(value)})`);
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
    `boxes-file: entry carries neither {x0,y0,x1,y1} nor {x,y,width,height} numbers ` +
      `(${JSON.stringify(entry)})`,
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
      usageError(`boxes-file is not valid JSON — ${error instanceof Error ? error.message : String(error)}`);
    }
    boxes.push(...maskBoxesFromDoc(doc));
  }
  if (boxes.length === 0) {
    usageError("mask-image requires at least one box: --rect/--ellipse or --boxes-file");
  }
  const bytes = readFileSync(args.in);
  const result = await scrubImageBuffer(
    new Uint8Array(bytes),
    boxes,
    args.color !== undefined ? { color: args.color } : {},
  );
  writeFileSync(args.out, result.image);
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
    ep: { onnxruntimeNode: "absent", note: "optional dependency not installed — rules-only fallback (names are human-review territory)" },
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
      note: `${error instanceof Error ? error.message : String(error)} — rules-only fallback`,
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
        error: error instanceof Error ? error.message : String(error),
      };
      return 1; // present-but-tampered: fail-closed signal, not a green report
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
  return 0;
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
          resolvePw(data.slice(0, newline).replace(/\r$/, ""));
          process.stdin.destroy();
        }
      });
      process.stdin.on("end", () => {
        if (data.length > 0) resolvePw(data.replace(/\r$/, ""));
        else rejectPw(new Error("empty password"));
      });
      process.stdin.on("error", rejectPw);
    });
  }
  // TTY: muted-ish prompt (the old getpass convention — never argv). Echo is
  // suppressed by routing the prompt through readline's question on stderr.
  const { createInterface } = await import("node:readline");
  const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: true });
  return new Promise((resolvePw, rejectPw) => {
    rl.question("导出/导入密码: ", (answer) => {
      rl.close();
      process.stderr.write("\n");
      if (answer.length === 0) rejectPw(new Error("empty password"));
      else resolvePw(answer);
    });
  });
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
  const privatePath = join(dirname(ledgerPath), "lapx-private.json");
  if (existsSync(ledgerPath) || existsSync(privatePath)) {
    throw new Error(`matter ${matterId} already exists; refusing to overwrite (fail-closed)`);
  }
  const migrated = migrateLapxPrivateToCodeTable(state);
  if (migrated.matterId !== matterId) {
    throw new Error(
      `portable_project_matter_mismatch: envelope is ${migrated.matterId}, --matter said ${matterId}`,
    );
  }
  mkdirSync(dirname(ledgerPath), { recursive: true });
  writeFileSync(ledgerPath, migrated.codeTableJson, { flag: "wx" });
  CodeLedger.load(ledgerPath);
  writeFileSync(privatePath, JSON.stringify(state), { flag: "wx" });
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
  const path = matterPathOrUnauthorized(defaultVaultRoot(), args.matter);
  CodeLedger.load(path); // the existing schema/UNIQUE verifier owns the table contract
  const snapshot = join(dirname(path), "lapx-private.json");
  const result = exportCodeTableToLapx(JSON.parse(readFileSync(path, "utf8")), await readPassword(args), {
    ...(existsSync(snapshot) ? { legacyState: JSON.parse(readFileSync(snapshot, "utf8")) } : {}),
    ...(args.in ? { receipts: [JSON.parse(readFileSync(args.in, "utf8"))] } : {}),
  });
  writeFileSync(args.out, `${JSON.stringify(result.envelope, null, 2)}\n`, { flag: "wx" });
  process.stdout.write(`${JSON.stringify({ matterId: args.matter, exported: true, differences: result.differences })}\n`);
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
    usageError(`mcp: unexpected argument "${subCommand}" (mcp takes no sub-command)`);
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
    else usageError(`rules: unknown sub-command "${subCommand}" (use list | apply)`);
  } else if (command === "lapx") {
    if (subCommand === "import") await lapxImport(args);
    else if (subCommand === "export") await lapxExport(args);
    else usageError(`lapx: unknown sub-command "${subCommand}" (use import)`);
  } else if (command === "doctor") {
    process.exit(await doctor());
  } else {
    usageError(`unknown command "${command}"`);
  }
}

try {
  await main();
  process.exit(process.exitCode ?? 0);
} catch (error) {
  if (error instanceof UnauthorizedError) {
    process.stderr.write(`unauthorized: ${error.message}\n`);
    process.exit(3);
  }
  if (error instanceof MatterBusyError || error instanceof BusyError) {
    process.stderr.write(`busy: ${error.message}\n`);
    process.exit(4);
  }
  if (error instanceof PortableError) {
    // wrong password ≡ tampered file: one named failure, old contract
    process.stderr.write(`portable failure: ${error.errorCode}: ${error.message}\n`);
    process.exit(1);
  }
  process.stderr.write(
    `runtime failure: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exit(1);
}
