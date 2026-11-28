// Ticket-0 smoke run ("light up"): one synthetic sentence in, label tensor out.
// Synthetic material only — never real case data. Reports timings as plain
// observations; accuracy gates belong to later tickets.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BertWordPieceTokenizer } from "./tokenizer.ts";
import {
  classifyTokens,
  createNerSession,
  decodeSpans,
  verifyModelFiles,
  type NerManifest,
} from "./inference.ts";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..", "..", "..", "..");
const modelDir =
  process.argv[2] ?? join(repoRoot, "models", "ner-cn-v3");

const manifest: NerManifest = JSON.parse(
  readFileSync(join(modelDir, "manifest.json"), "utf8"),
);

const tVerify0 = performance.now();
verifyModelFiles(modelDir, manifest);
const verifyMs = Math.round(performance.now() - tVerify0);

const tokenizer = new BertWordPieceTokenizer(join(modelDir, "vocab.txt"), {
  doLowerCase: true,
  tokenizeChineseChars: true,
});

const tLoad0 = performance.now();
const session = await createNerSession(modelDir);
const sessionLoadMs = Math.round(performance.now() - tLoad0);

// Synthetic sentence: person names, an address, an organization — all invented.
const sentence = "原告张三与被告李四在北京市海淀区签订房屋租赁合同，后因租金纠纷诉至人民法院。";
const encoded = tokenizer.encode(sentence, 256);

const tRun0 = performance.now();
const result = await classifyTokens(session, encoded, manifest.labels.id2label);
const inferMs = Math.round(performance.now() - tRun0);

const tokenLabels = encoded.tokens.map((token, i) => ({
  token,
  label: result.labels[i],
}));

console.log(
  JSON.stringify(
    {
      sentence,
      modelDir,
      inputNames: session.inputNames,
      outputNames: session.outputNames,
      verifyMs,
      sessionLoadMs,
      inferMs,
      tokenCount: encoded.inputIds.length,
      logitsDims: result.logitsDims,
      labelIds: result.labelIds,
      tokenLabels,
      spans: decodeSpans(encoded.tokens, result.labels),
    },
    null,
    2,
  ),
);
