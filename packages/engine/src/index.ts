// Public surface of the engine package. Consumers require this module; the
// CLI (bin) and the DSH plugin face (later ticket) are separate entries on
// the same compiled output.

export { createEngine, assessDelivery, mergeRuleAndNerSpans, modelSpanTier, propagateWritings, roleTagFor, CONFIDENT_ENTROPY_MAX, HESITANT_ENTROPY_MAX, WRITING_PROPAGATION_CONFLICT_REASON } from "./engine.ts";
export type {
  DetectResult,
  DetectedSpan,
  Engine,
  EngineOptions,
  NerEngineOptions,
  NerReceipt,
  PropagateWritingsOptions,
  ReceiptSpan,
  RenderPlan,
  RenderPlanSpan,
  ScrubReceipt,
  ScrubResult,
  ScrubTextOptions,
  SpanProvenance,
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
export {
  acquireMatterLock,
  MATTER_LOCK_SCHEMA,
  matterLockPath,
  releaseMatterLock,
  MatterBusyError,
} from "./ledger/matterlock.ts";
export { verifyDelivery, scanSurfaceResiduals } from "./verify/verify.ts";
export type {
  VerifyCoverage,
  VerifyReport,
  VerifyResiduals,
  VerifySpan,
} from "./verify/verify.ts";
export type { ReceiptLedgerStats } from "./engine.ts";
export { NerWorkerClient } from "./ner/client.ts";
export type { InferMeta, InferResult } from "./ner/client.ts";
export { BUDGET_TOKENS, RESCAN_NEIGHBORHOOD_CHARS, runNerPipeline } from "./ner/pipeline.ts";
export {
  boundaryNeighborhoodWindows,
  sentenceBoundaryOffsets,
  splitOverlong,
  splitSentences,
} from "./ner/segment.ts";
export { ENTITY_LIMITS, isPureEntity, NER_ENTITY_TYPES } from "./ner/purity.ts";
export { mergeContinuations } from "./ner/continuation.ts";
export {
  NER_ASSET_ID,
  ModelUnavailableError,
  currentModelReleaseTag,
  resolveNerModelSource,
} from "./ner/model-source.ts";
export {
  CHECKSUM_CANDIDATE_REASON,
  dedupeConfirmedFirst,
  dedupeLongest,
  isChecksumCandidate,
  runRules,
  scanCanon,
  scanCategoryStructural,
} from "./rules/engine.ts";
export type { RuleEngine, RuleSpan, ScanCanonOptions } from "./rules/engine.ts";
export {
  CUSTOM_RULES_SCHEMA,
  DEFAULT_RULE_LABEL,
  RulesStoreError,
  applyRulesChange,
  compileCustomRules,
  defaultRulesStorePath,
  emptyRulesStore,
  filterWhitelist,
  loadRulesStore,
  parseRulesStore,
  saveRulesStore,
  scanBlacklist,
  scanCustomRules,
} from "./rules/custom.ts";
export type {
  CompiledCustomRule,
  CompiledCustomRules,
  CustomRuleRecord,
  CustomRulesStore,
  RulesChangeDoc,
  RulesChangeSummary,
} from "./rules/custom.ts";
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
export { applyReplacements, renderMask, spliceChanges } from "./writeback/text.ts";
export type { RenderedSpan, TextChange } from "./writeback/text.ts";
export {
  HEADER_FIELD_KEYWORDS,
  matchHeaderCategory,
} from "./writeback/table-header.ts";
export type { TableHeaderColumnReceipt } from "./writeback/table-header.ts";
export {
  assertPlainXlsxContainer,
  cellValueInfo,
  scanSharedStrings,
  scrubXlsxBuffer,
} from "./writeback/spreadsheet.ts";
export type {
  ScrubXlsxOptions,
  ScrubXlsxResult,
  SharedStringsScan,
  SpreadsheetSpanSource,
  XlsxWritebackReceipt,
} from "./writeback/spreadsheet.ts";
export { ReviewArchive, reviewEventsPath } from "./review/archive.ts";
export {
  REVIEW_ACTIONS,
  ReviewSession,
} from "./review/session.ts";
export type {
  CodeTableRow,
  PatchSpan,
  ReviewGroup,
  ReviewSessionOptions,
  ReviewSnapshot,
  ReviewSpanView,
  SpanStatus,
  TypeOption,
} from "./review/session.ts";
export { startReviewServer } from "./review/server.ts";
export type { ReviewServerHandle, ReviewServerOptions } from "./review/server.ts";
export {
  REVIEW_APPLY_SCHEMA,
  REVIEW_EVENTS_SCHEMA,
  REVIEW_STATE_SCHEMA,
} from "./review/types.ts";
export type {
  ReviewDecisionEvent,
  ReviewDecisionKind,
  WhitelistEntry,
} from "./review/types.ts";
export type { GateResult } from "./verify/verify.ts";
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
  DocxTableCell,
  DocxWritebackReceipt,
  ScrubDocxOptions,
  ScrubDocxResult,
  TextRange,
  WritebackSpan,
  WtNode,
} from "./writeback/docx.ts";
export {
  cleanPdfHiddenInfo,
  inspectPdfHidden,
  scrubPdfBuffer,
} from "./writeback/pdf.ts";
export type {
  PdfHiddenInfo,
  PdfOutputMode,
  PdfWritebackOptions,
  PdfWritebackReceipt,
  ScrubPdfResult,
} from "./writeback/pdf.ts";
// Ticket F10: vector in-place replacement primitives (default-off mode;
// these exports are the tooling/face for the content-stream rewriter).
export { buildWidthLookup, parseToUnicode, rewritePdfContentStreams } from "./writeback/pdf-replace.ts";
export type { FontCodeMaps, PdfReplaceDetail, WidthLookup } from "./writeback/pdf-replace.ts";
// Ticket F7: the PDF font rides the model-release distribution channel, not
// the npm package — the export face resolves it from the vault (three states,
// fail-closed) and the distribution primitives stay exported for tooling.
export {
  PDF_FONT_ASSET_ID,
  PDF_FONT_FILE_NAME,
  PdfFontAbsentError,
  resolvePdfFontBytes,
} from "./dist/font.ts";
export type { PdfFontResolution } from "./dist/font.ts";
export { openPdf, spanBoxes, spanItemRanges } from "./writeback/pdf-read.ts";
export type {
  PdfOpenOptions,
  PdfPageInfo,
  PdfSource,
  PdfTextItem,
  RedactionBox,
  RasterOptions,
  SpanItemRange,
} from "./writeback/pdf-read.ts";
export { scrubImageBuffer } from "./writeback/image.ts";
export type {
  ImageMaskBox,
  ImageMaskOptions,
  ImageMaskReceipt,
  ImageMaskShape,
  ScrubImageResult,
} from "./writeback/image.ts";
export {
  deliverMd,
  mdFenceDelimiters,
  MdDeliveryBlockedError,
  nearestSafeAnchorOffset,
  restoreMd,
  scanMdFences,
  scanMdInlineUnsafeZones,
  scrubMd,
  verifyMdExport,
} from "./writeback/md.ts";
export type {
  MdAnchor,
  MdDelivery,
  MdDeliveryDraft,
  MdDeliveryOptions,
  MdFenceSegment,
  MdResidualReport,
  MdRestoreResult,
  MdScrubOptions,
  MdScrubResult,
  MdSpan,
  MdUnsafeZone,
} from "./writeback/md.ts";
export { parseCfb, rootStream, writeCfb } from "./writeback/cfb.ts";
export type { CfbFile, CfbNode } from "./writeback/cfb.ts";
export {
  extractCellText,
  parseBiffGlobals,
  scrubXls97Buffer,
} from "./writeback/xls97.ts";
export type {
  BiffGlobals,
  BiffSheet,
  ScrubXls97Options,
  ScrubXls97Result,
  Xls97SpanSource,
  Xls97WritebackReceipt,
} from "./writeback/xls97.ts";
export {
  extractDocText,
  parseClx,
  parseFib,
  scrubDoc97Buffer,
} from "./writeback/word97.ts";
export type {
  ClxParse,
  Doc97SpanSource,
  Doc97WritebackReceipt,
  DocText,
  FibLayout,
  Piece,
  ScrubDoc97Options,
  ScrubDoc97Result,
} from "./writeback/word97.ts";

export {
  FILENAME_MASK_FILLER,
  loadFilenameRenameMap,
  matterRenameMapPath,
  restoreTreeNames,
  rulesNameDetector,
  sanitizeTreeNames,
  scanTreeNames,
  splitStemExt,
} from "./writeback/filenames.ts";
export type {
  FilenameChangeRecord,
  FilenameChangeSpanRecord,
  FilenameRenameMap,
  FilenameRenameMapEntry,
  FilenameRestoreOptions,
  FilenameRestoreReceipt,
  FilenameRestoreResult,
  FilenameSanitizeOptions,
  FilenameSanitizeReceipt,
  FilenameSanitizeResult,
  NameDetectedSpan,
  NameDetector,
  NameProvenance,
  TreeNameEntry,
  TreeScan,
} from "./writeback/filenames.ts";

export { OcrSession, ocrSpanBoxes } from "./ocr/pipeline.ts";
export type { OcrImageResult, OcrLine, OcrOptions } from "./ocr/pipeline.ts";
export { resolveOcrModels, OcrModelUnavailableError } from "./ocr/models.ts";
export type { OcrModelFiles, OcrModelSource } from "./ocr/models.ts";
export {
  applyManualCorrection,
  applyProjectCorrections,
  autoCorrect,
  autoCorrectConfusables,
  autoCorrectLexicon,
  autoCorrectRepeatDigits,
  CORRECTION_CHAIN_FILENAME,
  CORRECTION_CHAIN_SCHEMA,
  DEFAULT_CORRECTION_LEXICON,
  emptyCorrectionChain,
  loadCorrectionChain,
  ProjectCorrectionStore,
  saveCorrectionChain,
  stripCorrectionSurfaces,
} from "./ocr/correction.ts";
export type {
  AutoCorrectInput,
  CorrectionEvidenceKind,
  CorrectionScope,
  ManualCorrectionOutput,
  ManualCorrectionRequest,
  OcrCorrectionChain,
  OcrCorrectionEntry,
  ProjectCorrectionRule,
  StrippedCorrectionEntry,
} from "./ocr/correction.ts";
export {
  CHECKPOINT_FILENAME,
  CHECKPOINT_SCHEMA,
  OcrCheckpointError,
  OcrCheckpointStore,
  runWithCheckpoint,
} from "./ocr/checkpoint.ts";
export type { OcrCheckpointEntry, CheckpointRunReport } from "./ocr/checkpoint.ts";
export { scrubImageOcr } from "./ocr/redact.ts";
export type { OcrRedactOptions, OcrRedactReceipt, OcrRedactResult, OcrRedactSpan } from "./ocr/redact.ts";
export { FaceSession, FACE_DETECT_DEFAULTS } from "./face/yunet.ts";
export type {
  FaceBox,
  FaceDetectOptions,
  FaceDetectResult,
  FaceLandmark,
  FaceModelVariant,
} from "./face/yunet.ts";
export { resolveFaceModels, FaceModelUnavailableError } from "./face/models.ts";
export type { FaceModelFiles, FaceModelSource } from "./face/models.ts";
export { scrubImageFaces } from "./face/redact.ts";
export type { FaceRedactOptions, FaceRedactReceipt, FaceRedactResult, FaceRedactSpan } from "./face/redact.ts";
export { SignatureSession, SIGNATURE_DETECT_DEFAULTS } from "./signature/detect.ts";
export type { SignatureBox, SignatureDetectOptions, SignatureDetectResult } from "./signature/detect.ts";
export { resolveSignatureModel, SignatureModelUnavailableError } from "./signature/models.ts";
export type { SignatureModelSource } from "./signature/models.ts";
export { scrubImageSignatures } from "./signature/redact.ts";
export type { SignatureRedactOptions, SignatureRedactReceipt, SignatureRedactResult, SignatureRedactSpan } from "./signature/redact.ts";
export { SealSession, SEAL_DETECT_DEFAULTS } from "./seal/detect.ts";
export type { Point as SealPoint, SealDetectOptions, SealDetectResult, SealRegion } from "./seal/detect.ts";
export { resolveSealModel, SealModelUnavailableError } from "./seal/models.ts";
export type { SealModelSource } from "./seal/models.ts";
export { scrubImageSeals, SEAL_REDACT_MODES } from "./seal/redact.ts";
export type {
  SealRedactEntitySpan,
  SealRedactLineSpan,
  SealRedactMode,
  SealRedactOptions,
  SealRedactReceipt,
  SealRedactRegionSpan,
  SealRedactResult,
  SealRedactSpan,
} from "./seal/redact.ts";
export { BARCODE_DETECT_DEFAULTS, detectBarcodes } from "./barcode/detect.ts";
export type {
  BarcodeBbox,
  BarcodeDetectOptions,
  BarcodeDetectResult,
  BarcodePoint,
  BarcodePosition,
  BarcodeSymbol,
} from "./barcode/detect.ts";
export {
  BARCODE_REDACT_DEFAULT_MARGIN,
  scrubImageBarcodes,
} from "./barcode/redact.ts";
export type {
  BarcodeRedactOptions,
  BarcodeRedactReceipt,
  BarcodeRedactResult,
  BarcodeRedactSpan,
} from "./barcode/redact.ts";

// MCP face (tickets 21 + F14 + F15): the 13-tool pii_* capability set as a stdio
// MCP server over the official @modelcontextprotocol/sdk wire (spawnable
// entry: dist/mcp/stdio.js) plus the in-process core for embedders. The
// privacy discipline travels with the tool handlers; the protocol layer is
// the single SDK-backed point.
export { createMcpCore, toolNames } from "./mcp/tools.ts";
export type { McpCore, McpCoreOptions, McpToolDef, McpToolResult } from "./mcp/tools.ts";
export { McpToolError, MCP_JOB_SCHEMA } from "./mcp/jobs.ts";
export type { McpJobEvent, McpJobRecord, McpJobState } from "./mcp/jobs.ts";
export {
  imageHandleFor,
  resolveWorkspaceImage,
  scanWorkspaceImages,
} from "./mcp/jobs.ts";
export type { WorkspaceImage } from "./mcp/jobs.ts";
export { PerceptionPool, scrubImageChain, writeImageArtifacts } from "./mcp/image.ts";
export type { ImageChainOutcome, ImageChainOptions, ImagePassReport, ResolvedPerception } from "./mcp/image.ts";
export { SERVER_INSTRUCTIONS, createProtocolServer, serveStdio } from "./mcp/protocol.ts";

// AI collaboration gateway (ticket 22): named-pipe gateway on the
// application side, discovery records (pipeName + 64-hex sessionSecret + pid
// liveness) inside the vault, connector side with the gateway_ping handshake
// and the three adapter identities (cli/mcp/dsh) — identity mismatch and
// wrong secrets are rejected at initialize; key rotation is app-side only.
// Ticket F17 (连接器常驻+MCP走管道): the pii_* MCP tool face rides the pipe
// behind the same handshake gate (mcpCore on startGateway), the connector
// entry gains the resident daemon mode (stdio↔pipe relay + reconnect), and
// clients can carry the official SDK Client transport over the pipe.
export { startGateway, pipeAddress, createLineSplitter } from "./gateway/gateway.ts";
export type { GatewayHandle, GatewayOptions, GatewayStatus } from "./gateway/gateway.ts";
export { connectGateway, handshakeOnPipe } from "./gateway/connector.ts";
export type { ConnectGatewayOptions, GatewayConnection, GatewayHello } from "./gateway/connector.ts";
export { attachMcpFace, connectMcpOverPipe, isJsonRpcMessage, GatewayPipeServerTransport } from "./gateway/mcppipe.ts";
export type { McpPipeClient } from "./gateway/mcppipe.ts";
export { runConnectorDaemon } from "./gateway/daemon.ts";
export type { ConnectorDaemonHandle, ConnectorDaemonOptions } from "./gateway/daemon.ts";
export {
  GATEWAY_ADAPTERS,
  GATEWAY_DISCOVERY_SCHEMA,
  GATEWAY_PROTOCOL_VERSION,
  GatewayError,
  assertDiscoveryAlive,
  discoveryPath,
  gatewayDir,
  isGatewayAdapter,
  isPipeNameShape,
  isSessionSecretShape,
  pidAlive,
  readDiscovery,
  writeDiscovery,
} from "./gateway/discovery.ts";
export type { GatewayAdapter, GatewayDiscovery } from "./gateway/discovery.ts";

// Old-repo contract compatibility (ticket 24, 旧仓融合): canonical JSON,
// .lapx portable envelope (unseal/migrate), field-by-field
// sanitization-report-v1 / sanitization-receipt-v1 builders with the old
// Ed25519 signing scheme, the old vault-engine token map, and the in-process
// DSH service (old service shape, direct engine calls — no CLI spawn).
export {
  CanonicalizationError,
  canonicalHash,
  canonicalJson,
  canonicalJsonBytes,
  hmacSha256Hex,
} from "./compat/canonical.ts";
export {
  LAPX_SCRYPT,
  LAPX_SCHEMA_VERSION,
  PortableError,
  lapxNow,
  exportCodeTableToLapx,
  migrateLapxPrivateToCodeTable,
  sealLapx,
  unsealLapx,
} from "./compat/lapx.ts";
export type { LapxEnvelope, MigratedMatter } from "./compat/lapx.ts";
export {
  CompatReceiptIdentity,
  ReceiptIdentityError,
  buildSanitizationReceiptV1Body,
  providerBuildDigest,
  signSanitizationReceiptV1,
  statusFromScrubReceipt,
  toSanitizationReportV1,
} from "./compat/receipt-v1.ts";
export type {
  OldStatus,
  ReportV1Input,
  ReceiptV1Input,
  SanitizationReceiptV1Body,
  SanitizationReportV1,
  SignatureBlock,
} from "./compat/receipt-v1.ts";
export {
  CATEGORY_LABELS,
  MAP_VERSION,
  VaultMap,
  isTokenLike,
} from "./compat/vaultmap.ts";
export type { Category, MapDoc, Policy, RedactSpan } from "./compat/vaultmap.ts";
export {
  DSH_SERVICE_NOTICE,
  DshServiceError,
  createLocalAnonymizerService,
} from "./compat/dsh-service.ts";
export type {
  DshRehydrateResult,
  DshScrubResult,
  DshService,
  DshServiceConfig,
} from "./compat/dsh-service.ts";

// Release-face identity (ticket 25): package.json is the single version
// source; VERSION keeps its historical export name (the old-repo receipt
// face imports it through this module).
export {
  PACKAGE_NAME,
  VERSION,
  DSH_CHANNEL,
  ENGINES_NODE,
  creatorTag,
  identityTriple,
} from "./identity.ts";
export type { IdentityTriple } from "./identity.ts";
export { RuntimeDependencyError, loadOrt } from "./ner/inference.ts";

export { createOutboundSession, createStudioOutboundSession } from "./outbound.ts";
export type { OutboundScope, OutboundRequest } from "./outbound.ts";
export { findProtectedLiterals, literalKey, literalPieces } from "./rules/literals.ts";
export { remainingLiterals } from "./verify/literals.ts";
