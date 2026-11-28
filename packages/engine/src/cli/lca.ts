#!/usr/bin/env node
// CLI entry (bin names: lca, legal-cn-anonymizer). Commands: scrub over
// stdin/file with the four-mode slot; restore through the matter code table.
// NER runs in the ner-worker (ticket 3 wiring) and an unavailable model keeps
// the rules-only path with the reason recorded in the receipt — never a
// silent pass. The full command set and the final exit-code contract land in
// later tickets; until then: 0 = success, 1 = runtime failure, 2 = usage
// error.
//
// Matter records (ticket 5 seam): --matter keeps the project code table
// under the vault directory (LCA_VAULT_ROOT overrides the root for tests and
// portable runs) — the mapping never leaves the vault boundary.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { CodeLedger, createEngine, isMode, matterLedgerPath, MODES, VERSION } from "../index.ts";
import { defaultVaultRoot } from "../dist/vault.ts";

const HELP = `legal-cn-anonymizer engine CLI

Usage:
  lca <command> [options]

Commands:
  scrub           sanitize text (rules + NER via the ner-worker)
  restore         restore sanitized text via the matter code table
                  (mask/erase classes are irreversible at type level)

Options:
  --mode <mode>   alias | partial | full | blank   (default: alias)
  --in <file>     read input from file             (default: stdin)
  --out <file>    write output to file             (default: stdout)
  --matter <id>   project scope: scrub shares and persists the code table,
                  restore reads it (stored under the vault directory)
  --version       print version
  -h, --help      show this help

Notes:
  - sanitized text goes to stdout; the machine receipt goes to stderr
  - exit codes: 0 success, 1 runtime failure, 2 usage error
`;

interface CliArgs {
  mode: string;
  in?: string;
  out?: string;
  matter?: string;
}

function usageError(message: string): never {
  process.stderr.write(`usage error: ${message}\n\n${HELP}`);
  process.exit(2);
}

function parseArgs(argv: readonly string[]): { command: string; args: CliArgs } {
  const positional: string[] = [];
  const args: CliArgs = { mode: "alias" };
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

async function scrub(args: CliArgs): Promise<void> {
  if (!isMode(args.mode)) {
    usageError(`--mode must be one of ${MODES.join(", ")}`);
  }
  const input = readInput(args);

  let ledger: CodeLedger | undefined;
  let ledgerPath: string | undefined;
  if (args.matter !== undefined) {
    ledgerPath = matterLedgerPath(defaultVaultRoot(), args.matter);
    ledger = CodeLedger.loadOrCreate(ledgerPath, args.matter);
  }

  const engine = createEngine({
    mode: args.mode,
    ...(ledger !== undefined ? { ledger } : {}),
  });
  try {
    const result = await engine.scrubText(input);
    if (ledger !== undefined && ledgerPath !== undefined) {
      ledger.save(ledgerPath);
    }
    process.stderr.write(`${JSON.stringify(result.receipt)}\n`);
    writeOutput(args, result.text);
  } finally {
    await engine.dispose();
  }
}

function restore(args: CliArgs): void {
  if (args.matter === undefined) {
    usageError("restore requires --matter <id> (the matter code table)");
  }
  const ledgerPath = matterLedgerPath(defaultVaultRoot(), args.matter);
  if (!existsSync(ledgerPath)) {
    throw new Error(`matter_not_found: ${args.matter}`);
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
  } else {
    usageError(`unknown command "${command}"`);
  }
  process.exit(0);
}

try {
  await main();
} catch (error) {
  process.stderr.write(
    `runtime failure: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exit(1);
}
