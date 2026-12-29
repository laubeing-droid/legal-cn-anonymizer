// Run only in the CLI process under measurement, including its native threads.
import { isMainThread } from "node:worker_threads";
import { writeFileSync } from "node:fs";
if (isMainThread && process.env.LCA_TRIAL_METRICS) {
  process.once("exit", () => {
    const r = process.resourceUsage();
    writeFileSync(process.env.LCA_TRIAL_METRICS, JSON.stringify({
      cpuMs: Math.round((r.userCPUTime + r.systemCPUTime) / 1000),
      peakMiB: Math.round(r.maxRSS / 1024),
      node: process.version,
    }), { flag: "wx" });
  });
}
