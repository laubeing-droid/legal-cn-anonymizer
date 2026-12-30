// Dedicated X server with a fresh cookie. Never touch an existing desktop,
// including a Wayland session inherited from the calling shell.
import { randomBytes, randomInt } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export async function startPrivateDisplay() {
  const folder = mkdtempSync(join(tmpdir(), "lca-x11-"));
  const auth = join(folder, "auth");
  const display = ":" + randomInt(1000, 30000);
  writeFileSync(auth, "", { mode: 0o600 });
  const result = spawnSync("xauth", ["-f", auth, "add", display, ".", randomBytes(16).toString("hex")]);
  if (result.status !== 0) throw new Error("X11 test needs xauth");
  const child = spawn("Xvfb", [display, "-auth", auth, "-nolisten", "tcp", "-displayfd", "1"], {
    stdio: ["ignore", "pipe", "ignore"],
  });
  const cleanup = () => {
    child.kill();
    rmSync(folder, { recursive: true, force: true });
  };
  process.once("exit", cleanup);
  const ready = await Promise.race([
    once(child.stdout, "data", { signal: AbortSignal.timeout(15000) }),
    once(child, "exit").then(() => {
      throw new Error("Xvfb startup failed");
    }),
  ]);
  if (":" + String(ready[0]).trim() !== display) throw new Error("Xvfb display mismatch");
  delete process.env.WAYLAND_DISPLAY;
  delete process.env.WAYLAND_SOCKET;
  delete process.env.XDG_RUNTIME_DIR;
  process.env.DISPLAY = display;
  process.env.XAUTHORITY = auth;
  const probe = spawnSync("xclip", ["-selection", "clipboard", "-i"], {
    input: "synthetic",
    stdio: ["pipe", "ignore", "ignore"],
  });
  if (probe.status !== 0) throw new Error("X11 test needs xclip");
  return cleanup;
}
