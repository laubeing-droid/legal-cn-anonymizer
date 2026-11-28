// Public surface of the engine package. Consumers require this module; the
// CLI (bin) and the DSH plugin face (later ticket) are separate entries on
// the same compiled output.

export { createEngine } from "./engine.ts";
export type {
  Engine,
  EngineOptions,
  ReceiptSpan,
  ScrubReceipt,
  ScrubResult,
} from "./engine.ts";
export { MODES, actionFor, isMode } from "./modes.ts";
export type { Action, Mode, Track } from "./modes.ts";
export { PlaceholderLedger, letterSequence } from "./ledger/ledger.ts";
export { NerWorkerClient } from "./ner/client.ts";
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
export { applyReplacements, renderReplacement } from "./writeback/text.ts";
export type { RenderedSpan } from "./writeback/text.ts";

export const VERSION = "0.0.0";
