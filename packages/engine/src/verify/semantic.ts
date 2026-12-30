import { createReadStream, readFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { Tokenizer } from "@huggingface/tokenizers";
import { loadOrt } from "../ner/inference.ts";

const LABELS = ["人名", "机构", "地点"] as const;
const TYPES = ["person", "org", "address"] as const;
const WIDTH = 12;
export interface SemanticSpan { start: number; end: number; type: typeof TYPES[number]; score: number }

/** Independent span architecture. Availability is not a quality qualification. */
export async function createSemanticVerifier(modelDir: string) {
  const manifest = JSON.parse(readFileSync(join(modelDir, "manifest.json"), "utf8")) as {
    modelId: string; sourceSha256: string; qualified: boolean;
    files: Record<string, { sha256: string; bytes: number }>;
  };
  for (const [name, spec] of Object.entries(manifest.files)) {
    const hash = createHash("sha256");
    let bytes = 0;
    for await (const chunk of createReadStream(join(modelDir, name))) { bytes += chunk.length; hash.update(chunk); }
    if (bytes !== spec.bytes || hash.digest("hex") !== spec.sha256) throw new Error("semantic_verifier_asset_mismatch");
  }
  const tokenizer = new Tokenizer(JSON.parse(readFileSync(join(modelDir, "tokenizer.json"), "utf8")), JSON.parse(readFileSync(join(modelDir, "tokenizer_config.json"), "utf8")));
  const ort = await loadOrt();
  const session = await ort.InferenceSession.create(join(modelDir, "model.onnx"), { executionProviders: ["cpu"], enableCpuMemArena: false, intraOpNumThreads: 2, interOpNumThreads: 1 });
  const cls = tokenizer.token_to_id("[CLS]")!, sep = tokenizer.token_to_id("[SEP]")!;
  const prompt = LABELS.flatMap(label => ["<<ENT>>", label]).concat("<<SEP>>");
  const encodeWord = (word: string): number[] => tokenizer.encode(word, { add_special_tokens: false }).ids;
  const promptIds = prompt.flatMap(encodeWord);
  const tensor = (values: readonly number[], dims: number[]) => new ort.Tensor("int64", BigInt64Array.from(values, BigInt), dims);
  const prepare = (words: string[]) => {
    const ids = [cls, ...promptIds], mask = ids.map(() => 0);
    for (let i = 0; i < words.length; i++) { const pieces = encodeWord(words[i]); ids.push(...pieces); mask.push(...pieces.map((_, j) => j === 0 ? i + 1 : 0)); }
    ids.push(sep); mask.push(0);
    const indices: number[] = [], valid: number[] = [];
    for (let i = 0; i < words.length; i++) for (let width = 0; width < WIDTH; width++) { indices.push(i, i + width); valid.push(Number(i + width < words.length)); }
    return { input_ids: tensor(ids, [1, ids.length]), attention_mask: tensor(ids.map(() => 1), [1, ids.length]), words_mask: tensor(mask, [1, ids.length]), text_lengths: tensor([words.length], [1, 1]), span_idx: tensor(indices, [1, words.length * WIDTH, 2]), span_mask: new ort.Tensor("bool", Uint8Array.from(valid), [1, valid.length]) };
  };
  const infer = async (words: string[]) => {
    const feeds = prepare(words);
    const output = await session.run(feeds);
    const logits = output.logits;
    if (logits.type !== "float32" || logits.dims.join(",") !== [1, words.length, WIDTH, LABELS.length].join(",")) throw new Error("semantic_verifier_output_contract");
    return { feeds, logits };
  };
  return {
    available: true as const,
    qualified: false as const,
    qualificationReason: "independent_blind_evaluation_not_passed",
    modelId: manifest.modelId,
    sourceSha256: manifest.sourceSha256,
    // Exposed for actual export/preprocessing parity tools; not an acceptance override.
    infer,
    async scan(text: string) {
      const words = [...text.matchAll(/\p{Script=Han}|[A-Za-z0-9_]+|[^\s]/gu)].map(match => ({ text: match[0], start: match.index, end: match.index + match[0].length }));
      const candidates: SemanticSpan[] = [];
      let windows = 0;
      for (let first = 0; first < words.length;) {
        let end = first, subtokens = promptIds.length + 2;
        while (end < words.length && end - first < 160) { const size = encodeWord(words[end].text).length; if (subtokens + size > 384) break; subtokens += size; end += 1; }
        if (end === first) throw new Error("semantic_verifier_token_too_long");
        const { logits } = await infer(words.slice(first, end).map(word => word.text)); windows += 1;
        const data = logits.data as Float32Array;
        for (let i = 0; i < end - first; i++) for (let width = 0; width < WIDTH && first + i + width < end; width++) for (let label = 0; label < LABELS.length; label++) {
          const score = 1 / (1 + Math.exp(-data[(i * WIDTH + width) * LABELS.length + label]));
          if (score >= 0.3) candidates.push({ start: words[first + i].start, end: words[first + i + width].end, type: TYPES[label], score });
        }
        if (end === words.length) break;
        first = Math.max(first + 1, end - (WIDTH - 1));
      }
      // Official flat-span decoding: strongest non-overlapping spans first.
      candidates.sort((a, b) => b.score - a.score || a.start - b.start || a.end - b.end);
      const spans: SemanticSpan[] = [];
      for (const candidate of candidates) if (!spans.some(span => span.start < candidate.end && candidate.start < span.end)) spans.push(candidate);
      spans.sort((a, b) => a.start - b.start);
      return { available: true as const, qualified: false as const, spans, residualCount: spans.length, windows, modelId: manifest.modelId, sourceSha256: manifest.sourceSha256 };
    },
    async dispose() { await session.release(); },
  };
}
