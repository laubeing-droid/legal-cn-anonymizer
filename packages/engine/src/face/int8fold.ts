// Offline dequantization fold for the block-quantized YuNet export (ticket F9,
// owner ruling A6 "make it actually run"): the int8bq ONNX stores every
// weight/bias as an int8 initializer revived by a DequantizeLinear node with a
// block_size attribute (opset 21 blocked quantization). onnxruntime's CPU EP
// cannot execute blocked DequantizeLinear — verified: 1.23.2 rejects at session
// creation, 1.31.1 resolves the graph but the kernel fails at run time
// ("block_size must be 0 for per-tensor quantization"). Per the ticket route —
// no new language, no native sidecar — this module folds every blocked
// DequantizeLinear into a float32 initializer computed per the ONNX operator
// semantics (y = (x − x_zero_point) · x_scale, scale/zero_point replicated per
// block along `axis`: scale coordinate = floor(axisCoord / block_size)). The
// derived model differs from the source only on the fold surface: blocked DQ
// nodes removed, their consumed quantized/scale/zero-point initializers
// removed, their stale int8 value_info entries removed, one float initializer
// appended per fold (named after the DQ output). Everything else re-serializes
// byte-exactly through the minimal protobuf codec, so the derivation is
// deterministic: same source bytes → same derived bytes → same SHA256, which
// the manifest pin records and load time re-verifies.

import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  parseFields,
  parseTensor,
  parseIntNode,
  reassemble,
  wrapField,
  encodeFloatTensor,
  reencodeField,
  concatChunks,
  OnnxProtoError,
  ONNX_DTYPE_INT8,
  ONNX_DTYPE_UINT8,
  type ProtoField,
  type OnnxTensor,
} from "./onnx.ts";

export interface FoldedTensorReport {
  /** DQ output name — becomes the folded float initializer's name. */
  output: string;
  x: string;
  scale: string;
  zeroPoint: string | null;
  axis: number;
  blockSize: number;
  dims: number[];
}

export interface FoldResult {
  model: Uint8Array;
  folded: FoldedTensorReport[];
}

const MODEL_GRAPH_FIELD = 7;
const GRAPH_NODE_FIELD = 1;
const GRAPH_INIT_FIELD = 5;
const GRAPH_VALUE_INFO_FIELD = 13;
const GRAPH_INPUT_FIELD = 11;
const GRAPH_OUTPUT_FIELD = 12;

export class FoldError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FoldError";
  }
}

function dequantizeBlockwise(
  x: OnnxTensor,
  scale: OnnxTensor,
  zeroPoint: OnnxTensor | null,
  axis: number,
  blockSize: number,
  output: string,
): Float32Array {
  const rank = x.dims.length;
  if (rank < 1) throw new FoldError(`face_model_fold_bad_input:${output}:rank0`);
  const ax = axis < 0 ? rank + axis : axis;
  if (ax < 0 || ax >= rank) throw new FoldError(`face_model_fold_bad_axis:${output}`);
  if (blockSize < 1) throw new FoldError(`face_model_fold_bad_block:${output}`);
  if (x.raw === null || x.dataLocation !== 0) throw new FoldError(`face_model_fold_unsupported:${output}:external_data`);
  if (scale.raw === null || scale.dataLocation !== 0) throw new FoldError(`face_model_fold_unsupported:${output}:external_scale`);
  if (scale.dims.length !== rank) throw new FoldError(`face_model_fold_bad_scale_shape:${output}`);
  for (let d = 0; d < rank; d += 1) {
    if (d === ax) continue;
    if (scale.dims[d] !== x.dims[d]) throw new FoldError(`face_model_fold_bad_scale_shape:${output}`);
  }
  const axisDim = x.dims[ax]!;
  const scaleAxisDim = scale.dims[ax]!;
  if (scaleAxisDim < 1 || Math.floor((axisDim - 1) / blockSize) >= scaleAxisDim) {
    // blocked-quantization spec range: every axis coordinate must map to a
    // scale block; anything outside is a producer bug, never guessed around.
    throw new FoldError(`face_model_fold_bad_scale_shape:${output}`);
  }
  const n = x.dims.reduce((a, b) => a * b, 1);
  if (x.raw.byteLength !== n) throw new FoldError(`face_model_fold_bad_input:${output}:bytes`);
  if (scale.raw.byteLength !== scale.dims.reduce((a, b) => a * b, 1) * 4) {
    throw new FoldError(`face_model_fold_bad_scale_shape:${output}:bytes`);
  }
  const xVals =
    x.dataType === ONNX_DTYPE_INT8
      ? new Int8Array(x.raw.buffer, x.raw.byteOffset, n)
      : x.dataType === ONNX_DTYPE_UINT8
        ? new Uint8Array(x.raw.buffer, x.raw.byteOffset, n)
        : null;
  if (xVals === null) throw new FoldError(`face_model_fold_unsupported:${output}:dtype${x.dataType}`);
  const scaleVals = new Float32Array(scale.raw.buffer, scale.raw.byteOffset, scale.raw.byteLength / 4);
  let zpVals: Int8Array | Uint8Array | null = null;
  if (zeroPoint !== null) {
    if (zeroPoint.dataType !== x.dataType || zeroPoint.raw === null || zeroPoint.dataLocation !== 0) {
      throw new FoldError(`face_model_fold_bad_zero_point:${output}`);
    }
    zpVals =
      zeroPoint.dataType === ONNX_DTYPE_INT8
        ? new Int8Array(zeroPoint.raw.buffer, zeroPoint.raw.byteOffset, zeroPoint.raw.byteLength)
        : new Uint8Array(zeroPoint.raw.buffer, zeroPoint.raw.byteOffset, zeroPoint.raw.byteLength);
  }
  // scale/zero-point strides differ from x's wherever the blocked axis dim
  // shrank (e.g. x [10,9] → scale [10,1]) — index through their own strides,
  // never derived from x's flat offset.
  const scaleStrides = new Array<number>(rank);
  let acc = 1;
  for (let d = rank - 1; d >= 0; d -= 1) {
    scaleStrides[d] = acc;
    acc *= scale.dims[d]!;
  }
  const coords = new Array<number>(rank).fill(0);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    let sIdx = 0;
    for (let d = 0; d < rank; d += 1) {
      const c = d === ax ? Math.floor(coords[d]! / blockSize) : coords[d]!;
      sIdx += c * scaleStrides[d]!;
    }
    const zp = zpVals === null ? 0 : zpVals[sIdx]!;
    out[i] = Math.fround((xVals[i]! - zp) * scaleVals[sIdx]!);
    for (let d = rank - 1; d >= 0; d -= 1) {
      coords[d]! += 1;
      if (coords[d]! < x.dims[d]!) break;
      coords[d] = 0;
    }
  }
  return out;
}

const valueInfoName = (buf: Uint8Array): string => {
  const f = parseFields(buf).find((x) => x.field === 1);
  return f?.bytes === undefined ? "" : new TextDecoder().decode(f.bytes);
};

/** Fold every block-quantized DequantizeLinear in the model (deterministic).
 *  Throws OnnxProtoError/FoldError (named, fail-closed) on anything the fold
 *  contract does not cover — never silently passes a half-folded graph. */
export function foldBlockQuantizedOnnx(source: Uint8Array): FoldResult {
  if (source.length === 0) throw new OnnxProtoError("onnx_proto_truncated:empty");
  const modelFields = parseFields(source);
  const graphEntries = modelFields.filter((f) => f.field === MODEL_GRAPH_FIELD);
  if (graphEntries.length !== 1 || graphEntries[0]!.bytes === undefined) {
    throw new FoldError("face_model_fold_unsupported:graph_cardinality");
  }
  const graphEntry = graphEntries[0]!;
  const graphFields = parseFields(graphEntry.bytes!);

  const initializers = new Map<string, OnnxTensor>();
  for (const f of graphFields) {
    if (f.field === GRAPH_INIT_FIELD && f.bytes !== undefined) {
      const t = parseTensor(f.bytes);
      if (initializers.has(t.name)) throw new FoldError(`face_model_fold_bad_input:${t.name}:duplicate_initializer`);
      initializers.set(t.name, t);
    }
  }
  const graphIO = new Set<string>();
  for (const f of graphFields) {
    if ((f.field === GRAPH_INPUT_FIELD || f.field === GRAPH_OUTPUT_FIELD) && f.bytes !== undefined) {
      graphIO.add(valueInfoName(f.bytes));
    }
  }

  const folded: FoldedTensorReport[] = [];
  const foldNodes = new Set<ProtoField>();
  const consumedInits = new Set<string>();
  const foldedOutputs = new Set<string>();
  const newTensors: { name: string; dims: number[]; data: Float32Array }[] = [];
  for (const f of graphFields) {
    if (f.field !== GRAPH_NODE_FIELD || f.bytes === undefined) continue;
    const node = parseIntNode(f.bytes);
    if (node.opType !== "DequantizeLinear" || (node.intAttrs.block_size ?? 0) < 1) continue;
    const output = node.outputs[0] ?? "";
    if (output === "" || node.inputs.length < 2) throw new FoldError(`face_model_fold_bad_input:${output}:arity`);
    if (graphIO.has(output)) throw new FoldError(`face_model_fold_unsupported:${output}:graph_output`);
    if (foldedOutputs.has(output)) throw new FoldError(`face_model_fold_bad_input:${output}:duplicate`);
    const x = initializers.get(node.inputs[0]!);
    const scale = initializers.get(node.inputs[1]!);
    if (x === undefined || scale === undefined) {
      throw new FoldError(`face_model_fold_unsupported:${output}:dynamic_input`);
    }
    const zpName = node.inputs[2] ?? "";
    const zp: OnnxTensor | null = zpName === "" ? null : initializers.get(zpName) ?? null;
    if (zpName !== "" && zp === null) throw new FoldError(`face_model_fold_bad_zero_point:${output}`);
    const axis = node.intAttrs.axis ?? 1;
    const data = dequantizeBlockwise(x, scale, zp, axis, node.intAttrs.block_size!, output);
    folded.push({
      output,
      x: node.inputs[0]!,
      scale: node.inputs[1]!,
      zeroPoint: zpName === "" ? null : zpName,
      axis,
      blockSize: node.intAttrs.block_size!,
      dims: [...x.dims],
    });
    foldNodes.add(f);
    consumedInits.add(node.inputs[0]!);
    consumedInits.add(node.inputs[1]!);
    if (zpName !== "") consumedInits.add(zpName);
    foldedOutputs.add(output);
    newTensors.push({ name: output, dims: [...x.dims], data });
  }
  if (folded.length === 0) throw new FoldError("face_model_fold_unsupported:no_blocked_dequantize_linear");

  const rebuiltGraph = reassemble(
    graphFields,
    (f) => {
      if (foldNodes.has(f)) return null; // folded DQ node removed
      if (f.field === GRAPH_INIT_FIELD && f.bytes !== undefined && consumedInits.has(parseTensor(f.bytes).name)) {
        return null; // quantized/scale/zero-point initializer consumed by the fold
      }
      if (f.field === GRAPH_VALUE_INFO_FIELD && f.bytes !== undefined && foldedOutputs.has(valueInfoName(f.bytes))) {
        return null; // stale int8 type info for a name that is now a float initializer
      }
      return undefined; // byte-exact passthrough
    },
    newTensors.map((t) => wrapField(GRAPH_INIT_FIELD, encodeFloatTensor(t.name, t.dims, t.data))),
  );

  // model level: swap the graph entry, everything else byte-exact
  const chunks: Uint8Array[] = [];
  for (const f of modelFields) {
    chunks.push(f === graphEntry ? wrapField(MODEL_GRAPH_FIELD, rebuiltGraph) : reencodeField(f));
  }
  return { model: concatChunks(chunks), folded };
}

// ── derived-asset management (intake/load, manifest pins) ───────────────────

export interface FoldedPin {
  repoPath: string;
  sha256: string;
  sourceSha256: string;
  fold: string;
}

/** Fold algorithm version — bump when the fold semantics change; the manifest
 *  pin records it and load time refuses a stale derivation. */
export const FOLD_ALGORITHM = "dequantize-block-fold-v1";

export interface FoldedAsset {
  path: string;
  sha256: string;
  /** True when the file was recomputed this call (intake path); false when an
   *  existing file passed the pin verification (load path). */
  recomputed: boolean;
}

export function sha256Bytes(data: Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

/** Deterministically derived, pin-verified copy of the folded model next to
 *  its source: existing file → SHA256 must match the pin; missing file →
 *  recomputed fold must match the pin before it is written. Any disagreement
 *  is a named fail-closed error, never a silent substitution. */
export function ensureFoldedModel(
  modelsDir: string,
  sourceRepoPath: string,
  pin: FoldedPin,
): FoldedAsset {
  if (pin.fold !== FOLD_ALGORITHM) {
    throw new FoldError(`face_model_fold_stale:${pin.repoPath}:${pin.fold}`);
  }
  // resolve (not join): the source path may arrive absolute (models.ts
  // resolves the verified asset paths); pin.repoPath is always a bare filename
  const sourcePath = resolve(modelsDir, sourceRepoPath);
  const foldedPath = resolve(modelsDir, pin.repoPath);
  const source = readFileSync(sourcePath);
  const sourceSha = sha256Bytes(source);
  if (sourceSha !== pin.sourceSha256) {
    // bidirectional bind: the derivation record names the exact source bytes
    throw new FoldError(`face_model_fold_source_mismatch:${pin.repoPath}`);
  }
  if (existsSync(foldedPath)) {
    const existing = readFileSync(foldedPath);
    const sha = sha256Bytes(existing);
    if (sha !== pin.sha256) throw new FoldError(`face_model_fold_mismatch:${pin.repoPath}`);
    return { path: foldedPath, sha256: sha, recomputed: false };
  }
  const derived = foldBlockQuantizedOnnx(new Uint8Array(source.buffer, source.byteOffset, source.byteLength)).model;
  const derivedSha = sha256Bytes(derived);
  if (derivedSha !== pin.sha256) {
    // determinism contract broken: recorded pin vs recomputation disagree —
    // fail closed, never persist a differently-derived file under the pin.
    throw new FoldError(`face_model_fold_recompute_mismatch:${pin.repoPath}`);
  }
  writeFileSync(foldedPath, derived);
  return { path: foldedPath, sha256: derivedSha, recomputed: true };
}
