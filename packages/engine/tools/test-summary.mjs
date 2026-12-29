// Deliberately omit actual/expected values, worker output, paths and stack
// traces from remote CI. The file and line identify local repro commands.
import { basename } from "node:path";
export default async function* summary(events) {
  for await (const { type, data } of events) {
    if (type === "test:fail" || (type === "test:pass" && (data.skip || data.todo))) {
      yield JSON.stringify({
        file: basename(data.file ?? "unknown"),
        line: data.line,
        status: type === "test:fail" ? "failed" : "skipped",
        code: data.details.error?.cause?.code,
      }) + "\n";
    } else if (type === "test:summary" && !data.file) {
      yield JSON.stringify({ success: data.success, counts: data.counts, duration_ms: data.duration_ms }) + "\n";
    }
  }
}
