#!/usr/bin/env node
// CLI entry (bin names: lca, legal-cn-anonymizer). Commands: scrub over
// stdin/file with the four-mode surface, restore through the matter code
// table, review starts the local human-review loop (ticket 6) over a matter.
//
// Ticket 7 delivery contract: the default is the light tier — mask first,
// then send (默认轻档先遮再发; --mode switches the mask style). The machine
// receipt (sanitization-report-v1) goes to stderr and carries the delivery
// check: a blocked delivery is never written out. NER runs in the ner-worker;
// an unavailable model keeps the rules-only path with the reason recorded in
// the receipt — never a silent pass.
//
// Exit-code contract (absorbed semantics, aggregated ledger row D6):
//   0 success                       3 unauthorized (matter_not_found / bad
//   1 runtime failure (including      matter id — no authorized record)
//     a blocked delivery check)     4 busy (matter locked / port in use)
//   2 usage error                   5 backend unavailable (ner-worker failed)
//
// Matter records (ticket 5 seam): --matter keeps the project code table under
// the vault directory (LCA_VAULT_ROOT overrides the root for tests and
// portable runs) — the mapping never leaves the vault boundary. The review
// loop (ticket 6) serves a local panel on 127.0.0.1 and archives every review
// decision event in the same matter record.

import { basename } from "node:path";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import {
  CodeLedger,
  createEngine,
  isMode,
  matterLedgerPath,
  MODES,
  acquireMatterLock,
  releaseMatterLock,
  MatterBusyError,
  ReviewArchive,
  ReviewSession,
  reviewEventsPath,
  startReviewServer,
  VERSION,
} from "../index.ts";
import { defaultVaultRoot } from "../dist/vault.ts";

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

Options:
  --mode <mode>   alias | partial | full | blank   (default: partial — the
                  light tier masks before send)
  --in <file>     read input from file             (default: stdin; review requires a file)
  --out <file>    write output to file             (default: stdout; review default: <in>.sanitized)
  --matter <id>   project scope: scrub shares and persists the code table,
                  restore reads it (stored under the vault directory)
  --seams <list>  comma-separated character offsets where a page ends; receipt
                  spans carry their 1-based page number (页码标识)
  --port <n>      review panel port                (default: an ephemeral free port)
  --model-dir <d> use this model directory instead of the vault/master
                  resolution (offline runs / custom installs)
  --no-ner        disable the NER worker (rules-only path)
  --version       print version
  -h, --help      show this help

Notes:
  - sanitized text goes to stdout; the machine receipt goes to stderr
  - a blocked delivery check (privacy/integrity/utility gate failed) prints a
    named error and exits 1 without writing the deliverable
  - review: the panel URL goes to stdout; decisions are archived under the
    vault directory and the sanitized output is written at apply time
  - exit codes: 0 success, 1 runtime failure (blocked delivery included),
    2 usage error, 3 unauthorized, 4 busy, 5 backend unavailable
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
  seams?: number[];
  port?: number;
  modelDir?: string;
  noNer: boolean;
}

function usageError(message: string): never {
  process.stderr.write(`usage error: ${message}\n\n${HELP}`);
  process.exit(2);
}

function parseArgs(argv: readonly string[]): { command: string; args: CliArgs } {
  const positional: string[] = [];
  const args: CliArgs = { mode: "partial", noNer: false };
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
    } else if (token === "--no-ner") {
      args.noNer = true;
    } else if (token === "--version") {
      process.stdout.write(`legal-cn-anonymizer ${VERSION}\n`);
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
  return { command, args };
}

function readInput(args: CliArgs): string {
  return args.in !== undefined ? readFileSync(args.in, "utf8") : readFileSync(0, "utf8");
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

/** The ner-worker backend produced no model output this run (exit 5). An
 *  unavailable model FILES stay soft (exit 0 + receipt reason): that is the
 *  first-run pull scenario of the distribution face. */
function backendUnavailable(receipt: { ner: { available: boolean; reason?: string } }): boolean {
  return (
    !receipt.ner.available &&
    (receipt.ner.reason === "ner_worker_failed" || receipt.ner.reason === "ner_inference_failed")
  );
}

async function scrub(args: CliArgs): Promise<void> {
  if (!isMode(args.mode)) {
    usageError(`--mode must be one of ${MODES.join(", ")}`);
  }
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
    process.stderr.write(`${JSON.stringify(result.receipt)}\n`);
    writeOutput(args, result.text);
    if (backendUnavailable(result.receipt)) {
      const reason = result.receipt.ner.available ? "unknown" : String(result.receipt.ner.reason);
      process.stderr.write(
        `backend unavailable: ner receipt reason=${reason} (output is rules-only; use --no-ner to silence)\n`,
      );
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

async function main(): Promise<void> {
  const { command, args } = parseArgs(process.argv.slice(2));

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
  process.stderr.write(
    `runtime failure: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exit(1);
}
