// Native packaging has no access to user documents. Report only the failure
// identifier, source location and failing executable to the CI annotation API.
import { basename } from "node:path";
process.on("uncaughtExceptionMonitor", (err) => {
  const name = String(err?.message ?? "").match(/^portable_[a-z_]+(?::[a-zA-Z.]+:-?\d+)?/)?.[0];
  const code = /^[A-Z_]+$/.test(err?.code) ? err.code : "BUILD_FAILURE";
  const site = String(err?.stack ?? "").match(/([a-z-]+\.ts:\d+:\d+)/)?.[1] ?? "entry";
  const tool = basename(process.argv[1]).replace(/[^a-z.-]/g, "");
  console.log(`::error title=${tool}::${code} ${name ?? ""} ${site}`);
});
