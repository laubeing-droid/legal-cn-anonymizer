// Synthetic Mandarin speech, two synchronized PCM channels, no listening device.
// Timing and transcript revisions are controlled interventions, not ASR output.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { findProtectedLiterals } from "../../src/rules/literals.ts";
import { codec, distribution, ms } from "./codec.ts";
const start = performance.now(),
  cpu = process.cpuUsage();
const freq = 16000,
  samplesPerMs = freq / 1000,
  chunkMs = 40,
  stride = chunkMs * samplesPerMs;
function speak(text: string) {
  const args = process.env.ESPEAK_ROOT ? ["--path=" + process.env.ESPEAK_ROOT] : [];
  const wav = spawnSync(process.env.ESPEAK_BIN ?? "espeak-ng", [
    ...args,
    "-v",
    "cmn",
    "-s",
    "225",
    "--stdout",
    text,
  ]);
  if (wav.status !== 0) throw new Error("espeak_ng_mandarin_required");
  const pcm = codec(wav.stdout, "-i", "pipe:0", "-ar", String(freq), "-ac", "1", "-f", "s16le");
  let a = 0,
    b = pcm.length;
  while (a < b && Math.abs(pcm.readInt16LE(a)) < 100) a += 2;
  while (b > a && Math.abs(pcm.readInt16LE(b - 2)) < 100) b -= 2;
  assert.ok(b - a > freq / 4);
  return pcm.subarray(a, b);
}
const names = ["皇甫虚甲", "一三八一二三四五六七八"];
const channels = names.map((name, i) => {
  const lead = speak(i ? "来电" : "材料"),
    privateClip = speak(name),
    tail = speak(i ? "已结束" : "请放在这里");
  const onset = i ? 957 : 811,
    alertAfter = i ? 680 : 320;
  const a = onset * samplesPerMs,
    b = a + privateClip.length / 2;
  assert.ok(a > lead.length / 2);
  const mono = Buffer.alloc(2 * b + tail.length);
  lead.copy(mono, 2 * a - lead.length);
  privateClip.copy(mono, 2 * a);
  tail.copy(mono, 2 * b);
  return { mono, a, b, onset, alertAfter };
});
assert.ok(channels[0]!.b > channels[1]!.a);
const frames = Math.ceil(Math.max(...channels.map((c) => c.mono.length / 2)) / stride) * stride;
const pcm = Buffer.alloc(frames * 4);
for (const [c, { mono }] of channels.entries())
  for (let i = 0; i < mono.length / 2; i++) pcm.writeInt16LE(mono.readInt16LE(i * 2), i * 4 + 2 * c);
const variants = [
  { name: "raw", delay: 0 },
  { name: "late", delay: 0 },
  { name: "short", delay: 400 },
  { name: "long", delay: 800 },
  { name: "correctedAfterUtterance", delay: 800 },
  { name: "clockSkew", delay: 800 },
  { name: "systemUnobserved", delay: 800 },
  { name: "off", delay: 0 },
];
const results = [];
for (const { name, delay } of variants) {
  const copy = Buffer.from(pcm),
    timings: number[] = [];
  for (let i = 0; i < frames; i += stride) {
    const tick = performance.now();
    for (const [c, ch] of channels.entries()) {
      const skew = c && name === "clockSkew" ? 120 * samplesPerMs : 0;
      const arrival =
        name === "correctedAfterUtterance" ? ch.b / samplesPerMs + 250 : ch.onset + ch.alertAfter;
      const detected =
        (i + stride) / samplesPerMs + delay >= arrival && !(c === 1 && name === "systemUnobserved");
      const overlaps = i + stride > ch.a + skew && i < ch.b + skew;
      if (name === "off" || (name !== "raw" && detected && overlaps)) {
        for (let j = i; j < i + stride; j++) copy.writeInt16LE(0, j * 4 + c * 2);
      }
    }
    timings.push(ms(tick));
  }
  const encode = performance.now();
  const flac = codec(
    copy,
    "-f",
    "s16le",
    "-ar",
    String(freq),
    "-ac",
    "2",
    "-i",
    "pipe:0",
    "-c:a",
    "flac",
    "-f",
    "flac",
  );
  const encodeMs = ms(encode);
  const decode = performance.now();
  const received = codec(flac, "-i", "pipe:0", "-f", "s16le");
  const decodeMs = ms(decode);
  assert.ok(received.equals(copy));
  const stats = channels.map(({ a, b }, c) => {
    let first: number | null = null,
      exposed = 0,
      lostBenign = 0;
    const blocks = new Set<number>();
    for (let i = 0; i < frames; i++) {
      const at = i * 4 + c * 2;
      if (Math.abs(pcm.readInt16LE(at)) < 100) continue;
      if (i >= a && i < b) {
        if (received.readInt16LE(at) !== 0) {
          first ??= i;
          exposed++;
          blocks.add(Math.floor(i / stride));
        }
      } else if (received.readInt16LE(at) === 0) lostBenign++;
    }
    return {
      channel: c ? "system" : "mic",
      firstAtSourceMs: first === null ? null : first / samplesPerMs,
      exposedBlocks: blocks.size,
      exposedActiveMs: exposed / samplesPerMs,
      lostBenignActiveMs: lostBenign / samplesPerMs,
    };
  });
  if (name === "off" || name === "long") assert.ok(stats.every((s) => s.exposedBlocks === 0));
  if (name === "short") assert.ok(!stats[0]!.exposedBlocks && stats[1]!.exposedBlocks > 0);
  if (name === "clockSkew" || name === "correctedAfterUtterance") assert.ok(stats[1]!.exposedBlocks > 0);
  results.push({
    name,
    delay,
    stats,
    processMs: distribution(timings),
    flacBytes: flac.length,
    encodeMs,
    decodeMs,
  });
}
// Revised transcript segments can bridge chunk boundaries. A mock receiver
// normalizes independently and checks both the text and machine summary route.
function protect(text: string) {
  for (const hit of findProtectedLiterals(text, names).reverse())
    text = text.slice(0, hit.start) + "[已遮盖]" + text.slice(hit.end);
  return text;
}
const pieces = ["请联系皇甫", "虚甲，号码一三八一二", "三四五六七八。完成后继续。"];
const full = pieces.join("\n");
const partial = pieces.map(protect).join("");
const filtered = protect(full);
const transcripts = [
  { mode: "chunks", caption: partial, summary: partial },
  { mode: "unfilteredSummary", caption: filtered, summary: full },
  { mode: "final", caption: filtered, summary: filtered },
].map(({ mode, caption, summary }) => {
  const received = JSON.parse(Buffer.from(JSON.stringify({ caption, summary })).toString());
  const leaks = (s: string) => names.filter((n) => s.replace(/\s/g, "").includes(n)).length;
  assert.ok(received.caption.endsWith("完成后继续。"));
  return { mode, caption: leaks(received.caption), summary: leaks(received.summary) };
});
assert.deepEqual(
  transcripts.map((t) => [t.caption, t.summary]),
  [
    [2, 2],
    [0, 2],
    [0, 0],
  ],
);
const used = process.cpuUsage(cpu);
console.log(
  JSON.stringify(
    {
      synthetic: true,
      simulatedAlerts: true,
      freq,
      chunkMs,
      durationMs: frames / samplesPerMs,
      clips: channels.map(({ onset, b, alertAfter }) => ({ onset, end: b / samplesPerMs, alertAfter })),
      results,
      transcripts,
      wallMs: ms(start),
      parentCpuMs: (used.user + used.system) / 1000,
      peakParentKiB: process.resourceUsage().maxRSS,
    },
    null,
    2,
  ),
);
