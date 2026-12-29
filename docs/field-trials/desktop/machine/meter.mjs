// Run only in the CLI process under measurement, including its native threads.
import { isMainThread } from "node:worker_threads";
import { writeFileSync } from "node:fs";
import { basename } from "node:path";
import { channel } from "node:diagnostics_channel";
import { syncBuiltinESMExports } from "node:module";
import childProcess from "node:child_process";
if (isMainThread && process.env.LCA_TRIAL_METRICS) {
  // Measure just the synthetic child's waits. No paths, arguments, payloads
  // or environment values belong in the timing report.
  const timing = { preloadMs: Math.round(performance.now()), powershellCalls: 0, powershellMs: 0, desktopCalls: 0, desktopMs: 0 };
  if (process.platform === "win32") {
    // The child_process.spawn channel does not cover synchronous invocations.
    const spawnSync = childProcess.spawnSync;
    childProcess.spawnSync = function (file, ...args) {
      const exe = typeof file === "string" ? basename(file).toLowerCase() : "";
      const desktop = exe === "lca.exe" && args[0]?.[0] === "--check-private-vault";
      if (!desktop && exe !== "powershell.exe") return spawnSync(file, ...args);
      const start = performance.now();
      try { return spawnSync(file, ...args); }
      finally {
        const key = desktop ? "desktop" : "powershell";
        timing[key+"Calls"]++;
        timing[key+"Ms"] += Math.round(performance.now() - start);
      }
    };
    syncBuiltinESMExports();
  }
  channel("worker_threads").subscribe(({worker}) => {
    if (timing.firstWorkerMs !== undefined) return;
    timing.firstWorkerMs = Math.round(performance.now());
    worker.once("message", () => { timing.firstReplyMs = Math.round(performance.now()); });
  });
  process.once("exit", () => {
    const r = process.resourceUsage();
    writeFileSync(process.env.LCA_TRIAL_METRICS, JSON.stringify({
      cpuMs: Math.round((r.userCPUTime + r.systemCPUTime) / 1000),
      peakMiB: Math.round(r.maxRSS / 1024),
      node: process.version, timing,
    }), { flag: "wx" });
  });
}
