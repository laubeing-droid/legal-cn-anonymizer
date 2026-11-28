// Clipboard bridge for the clip command (ticket 23, aggregated ledger D7):
// the "paste text" entry — read the clipboard, run it through the engine,
// write the sanitized text back. OS tools only, zero dependencies.
//
// Content never touches a temp file: the Windows path carries payloads as
// UTF-8 base64 inside the command string (the PowerShell console would
// otherwise garble CJK through the OEM codepage; the command stays 5.1-
// compatible — no ?? operator), macOS/Linux pipe raw UTF-8 through
// pbcopy/pbpaste / wl-clipboard / xclip / xsel. The base64 bridge is capped
// because a command line is not a bulk channel — a clipboard larger than the
// cap raises a named error instead of a silent truncation.

import { spawnSync } from "node:child_process";

export class ClipboardError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ClipboardError";
  }
}

// Set-Clipboard via a single command-line argument: the base64 payload keeps
// every byte ASCII and the round trip encoding-exact (30k chars of command
// line ≈ 22k chars of payload — past the cap, use --out/--in files instead).
const WIN_COMMAND_CHARS = 30000;

const WIN_READ =
  "[Console]::OutputEncoding=[Text.Encoding]::UTF8; " +
  "$c = Get-Clipboard -Raw; if ($null -eq $c) { $c = '' }; " +
  "[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($c))";

function runTool(argv: readonly string[], input?: string): string {
  const result = spawnSync(argv[0]!, argv.slice(1), {
    input: input ?? "",
    encoding: "utf8",
    timeout: 15_000,
    windowsHide: true,
  });
  if (result.error !== undefined || result.status !== 0) {
    const detail = result.error instanceof Error ? result.error.message : `exit ${result.status}`;
    throw new ClipboardError(`clipboard_tool_failed: ${detail}`);
  }
  return result.stdout;
}

export function readClipboard(): string {
  if (process.platform === "win32") {
    const out = runTool(["powershell", "-NoProfile", "-NonInteractive", "-Command", WIN_READ]).trim();
    return Buffer.from(out, "base64").toString("utf8");
  }
  if (process.platform === "darwin") {
    return runTool(["pbpaste"]);
  }
  let last: ClipboardError | undefined;
  for (const argv of [
    ["wl-paste", "--no-newline"],
    ["xclip", "-selection", "clipboard", "-o"],
    ["xsel", "--clipboard", "--output"],
  ]) {
    try {
      return runTool(argv);
    } catch (error) {
      if (error instanceof ClipboardError) last = error;
      else throw error;
    }
  }
  throw last ?? new ClipboardError("clipboard_unavailable: no clipboard tool found");
}

export function writeClipboard(text: string): void {
  if (process.platform === "win32") {
    const b64 = Buffer.from(text, "utf8").toString("base64");
    if (b64.length > WIN_COMMAND_CHARS) {
      throw new ClipboardError(
        `clipboard_too_large: ${b64.length} base64 chars exceed the ${WIN_COMMAND_CHARS} command-line cap (use --out instead)`,
      );
    }
    runTool([
      "powershell",
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `Set-Clipboard -Value ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64}')))`,
    ]);
    return;
  }
  if (process.platform === "darwin") {
    runTool(["pbcopy"], text);
    return;
  }
  let last: ClipboardError | undefined;
  for (const argv of [
    { cmd: ["wl-copy"], input: text },
    { cmd: ["xclip", "-selection", "clipboard", "-i"], input: text },
    { cmd: ["xsel", "--clipboard", "--input"], input: text },
  ]) {
    try {
      runTool(argv.cmd, argv.input);
      return;
    } catch (error) {
      if (error instanceof ClipboardError) last = error;
      else throw error;
    }
  }
  throw last ?? new ClipboardError("clipboard_unavailable: no clipboard tool found");
}
