// Offline lossless container round-trips. Never open a capture source or URL.
import { spawnSync } from "node:child_process";
export function codec(input: Buffer, ...args: string[]) {
  const proc = spawnSync(
    "ffmpeg",
    ["-hide_banner", "-loglevel", "error", "-filter_threads", "1", "-threads", "1", ...args, "pipe:1"],
    { input, maxBuffer: 128 * 1024 * 1024 },
  );
  if (proc.status !== 0) throw new Error("local_codec_unavailable");
  return proc.stdout;
}
export const ms = (start: number) => +(performance.now() - start).toFixed(3);
export const distribution = (samples: number[]) => {
  const sorted = [...samples].sort((a, b) => a - b);
  return {
    n: sorted.length,
    p50: sorted[Math.ceil(sorted.length * 0.5) - 1],
    p95: sorted[Math.ceil(sorted.length * 0.95) - 1],
  };
};
