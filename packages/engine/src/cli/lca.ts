#!/usr/bin/env node
// CLI entry (bin names: lca, legal-cn-anonymizer). Commands: scrub over
// stdin/file with the four-mode slot; NER runs in the ner-worker (ticket 3
// wiring) and an unavailable model keeps the rules-only path with the reason
// recorded in the receipt — never a silent pass. The full command set and
// the final exit-code contract land in later tickets; until then:
// 0 = success, 1 = runtime failure, 2 = usage error.

import { readFileSync, writeFileSync } from "node:fs";
import { createEngine, isMode, MODES, VERSION } from "../index.ts";

const HELP = `legal-cn-anonymizer engine CLI

Usage:
  lca <command> [options]

Commands:
  scrub           sanitize text (rules + NER via the ner-worker)

Options:
  --mode <mode>   alias | partial | full | blank   (default: alias)
  --in <file>     read input from file             (default: stdin)
  --out <file>    write output to file             (default: stdout)
  --version       print version
  -h, --help      show this help

Notes:
  - sanitized text goes to stdout; the machine receipt goes to stderr
  - exit codes: 0 success, 1 runtime failure, 2 usage error
`;

interface ScrubArgs {
  mode: string;
  in?: string;
  out?: string;
}

function usageError(message: string): never {
  process.stderr.write(`usage error: ${message}\n\n${HELP}`);
  process.exit(2);
}

function parseArgs(argv: readonly string[]): { command: string; args: ScrubArgs } {
  const positional: string[] = [];
  const args: ScrubArgs = { mode: "alias" };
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

async function main(): Promise<void> {
  const { command, args } = parseArgs(process.argv.slice(2));

  if (command === "help" || command === "") {
    process.stdout.write(HELP);
    process.exit(command === "help" ? 0 : 2);
  }
  if (command !== "scrub") usageError(`unknown command "${command}"`);
  if (!isMode(args.mode)) {
    usageError(`--mode must be one of ${MODES.join(", ")}`);
  }

  const input = args.in !== undefined
    ? readFileSync(args.in, "utf8")
    : readFileSync(0, "utf8");

  const engine = createEngine({ mode: args.mode });
  try {
    const result = await engine.scrubText(input);

    process.stderr.write(`${JSON.stringify(result.receipt)}\n`);
    if (args.out !== undefined) {
      writeFileSync(args.out, result.text, "utf8");
    } else {
      process.stdout.write(result.text);
      if (result.text.length > 0 && !result.text.endsWith("\n")) {
        process.stdout.write("\n");
      }
    }
  } finally {
    await engine.dispose();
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
