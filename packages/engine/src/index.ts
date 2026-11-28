// Public surface of the engine package. Consumers require this module; the
// CLI (bin) and the DSH plugin face (later ticket) are separate entries on
// the same compiled output.

export { createEngine, mergeRuleAndNerSpans } from "./engine.ts";
export type {
  Engine,
  EngineOptions,
  NerEngineOptions,
  NerReceipt,
  ReceiptSpan,
  ScrubReceipt,
  ScrubResult,
} from "./engine.ts";
export { MODES, actionFor, isMode } from "./modes.ts";
export type { Action, Mode, Track } from "./modes.ts";
export {
  CODE_TABLE_SCHEMA,
  CodeLedger,
  letterSequence,
  matterLedgerPath,
  surfaceKeyId,
} from "./ledger/ledger.ts";
export type {
  CodeEntry,
  KeepRecord,
  LedgerRecord,
  LedgerStats,
  LedgerTrack,
  MaskRecord,
  RestoreResult,
  SurfaceKey,
} from "./ledger/ledger.ts";
export type { ReceiptLedgerStats } from "./engine.ts";
export { NerWorkerClient } from "./ner/client.ts";
export type { InferMeta, InferResult } from "./ner/client.ts";
export { BUDGET_TOKENS, RESCAN_OVERLAP_CHARS, runNerPipeline } from "./ner/pipeline.ts";
export { splitOverlong, splitSentences, slidingWindows } from "./ner/segment.ts";
export { ENTITY_LIMITS, isPureEntity, NER_ENTITY_TYPES } from "./ner/purity.ts";
export { mergeContinuations } from "./ner/continuation.ts";
export { NER_ASSET_ID, resolveNerModelSource } from "./ner/model-source.ts";
export { dedupeLongest, runRules, scanCanon } from "./rules/engine.ts";
export type { RuleEngine, RuleSpan } from "./rules/engine.ts";
export {
  assertFixedLookbehind,
  canonRulesPath,
  idCardChecksumValid,
  ipv4Valid,
  loadCanon,
  luhnValid,
  usccChecksumValid,
} from "./rules/canon.ts";
export type {
  Canon,
  CanonCategory,
  CanonLexicon,
  CanonLoadOptions,
  CanonRule,
  CanonUniverseEntry,
} from "./rules/canon.ts";
export { applyReplacements, renderMask } from "./writeback/text.ts";
export type { RenderedSpan } from "./writeback/text.ts";
export {
  applyInPlace,
  cleanDocumentXml,
  expandMaskVariants,
  extractDocxText,
  locateByText,
  scrubDocxBuffer,
  spansToChanges,
} from "./writeback/docx.ts";
export type {
  DocxChange,
  DocxCleanResult,
  DocxExtract,
  DocxStructureCounts,
  DocxWritebackReceipt,
  ScrubDocxOptions,
  ScrubDocxResult,
  TextRange,
  WritebackSpan,
  WtNode,
} from "./writeback/docx.ts";

export const VERSION = "0.0.0";
