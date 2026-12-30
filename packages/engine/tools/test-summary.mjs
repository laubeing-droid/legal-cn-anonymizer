// Deliberately omit actual/expected values, worker output, paths and stack
// traces from remote CI. The file and line identify local repro commands.
import { basename } from "node:path";
export default async function* summary(events) {
  const failures = [];
  for await (const { type, data } of events) {
    if (type === "test:fail" || (type === "test:pass" && (data.skip || data.todo))) {
      if (type === "test:fail") {
        failures.push(basename(data.file ?? "unknown").replace(/[^a-zA-Z0-9_.-]/g,"") + ":" + Number(data.line ?? 0));
      }
      yield JSON.stringify({
        file: basename(data.file ?? "unknown"),
        line: data.line,
        status: type === "test:fail" ? "failed" : "skipped",
        code: data.details.error?.cause?.code,
      }) + "\n";
    } else if (type === "test:summary" && !data.file) {
      if (process.env.GITHUB_ACTIONS) {
        const { tests, passed, failed, cancelled, skipped } = data.counts;
        yield "::notice title=Engine results::" + [tests,passed,failed,cancelled,skipped].join("/") + " (total/pass/fail/cancel/skip) " + failures.join(" ") + "\n";
      }
      yield JSON.stringify({ success: data.success, counts: data.counts, duration_ms: data.duration_ms }) + "\n";
    }
  }
}
