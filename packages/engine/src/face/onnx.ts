// Minimal ONNX protobuf reader/writer (ticket F9). Field numbers are the
// public ONNX spec (github.com/onnx/onnx onnx.proto: ModelProto/GraphProto/
// NodeProto/AttributeProto/TensorProto/ValueInfoProto) — no vendor code, no
// ONNX dependency. Scope: exactly what the offline dequantization fold needs —
// walk a serialized model, read initializers (dims/dtype/raw bytes), read node
// attributes (ints), and re-emit a model that differs only in the fold surface
// (dropped nodes/initializers/value_infos + appended float tensors). Unknown
// fields are copied through byte-exactly so the rewritten model stays
// semantically the original outside the fold.

export const ONNX_DTYPE_FLOAT = 1;
export const ONNX_DTYPE_UINT8 = 2;
export const ONNX_DTYPE_INT8 = 3;

/** One protobuf wire-format field occurrence. */
export interface ProtoField {
  field: number;
  wire: number;
  varint?: bigint;
  bytes?: Uint8Array;
}

export class OnnxProtoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OnnxProtoError";
  }
}

function readVarint(buf: Uint8Array, p: number, end: number): { value: bigint; next: number } {
  let value = 0n;
  let shift = 0n;
  while (p < end) {
    const b = buf[p]!;
    value |= BigInt(b & 0x7f) << shift;
    p += 1;
    if ((b & 0x80) === 0) return { value, next: p };
    shift += 7n;
    if (shift > 70n) throw new OnnxProtoError("onnx_proto_truncated:varint");
  }
  throw new OnnxProtoError("onnx_proto_truncated:varint");
}

/** Walk length-delimited bytes as protobuf fields; wire types 1/5 skip fixed
 *  widths; groups (3/4) are rejected — deprecated and absent from ONNX. */
export function parseFields(buf: Uint8Array, start = 0, end = buf.length): ProtoField[] {
  const out: ProtoField[] = [];
  let p = start;
  while (p < end) {
    const tag = readVarint(buf, p, end);
    p = tag.next;
    const field = Number(tag.value >> 3n);
    const wire = Number(tag.value & 7n);
    if (field === 0) throw new OnnxProtoError("onnx_proto_invalid:field_zero");
    if (wire === 0) {
      const v = readVarint(buf, p, end);
      p = v.next;
      out.push({ field, wire, varint: v.value });
    } else if (wire === 1) {
      if (p + 8 > end) throw new OnnxProtoError("onnx_proto_truncated:fixed64");
      out.push({ field, wire, bytes: buf.slice(p, p + 8) });
      p += 8;
    } else if (wire === 2) {
      const len = readVarint(buf, p, end);
      p = len.next;
      const n = Number(len.value);
      if (p + n > end) throw new OnnxProtoError("onnx_proto_truncated:bytes");
      out.push({ field, wire, bytes: buf.slice(p, p + n) });
      p += n;
    } else if (wire === 5) {
      if (p + 4 > end) throw new OnnxProtoError("onnx_proto_truncated:fixed32");
      out.push({ field, wire, bytes: buf.slice(p, p + 4) });
      p += 4;
    } else {
      throw new OnnxProtoError(`onnx_proto_unsupported:wire_${wire}`);
    }
  }
  return out;
}

const text = new TextDecoder();

export function fieldString(f: ProtoField | undefined): string {
  return f === undefined || f.bytes === undefined ? "" : text.decode(f.bytes);
}

export function fieldInt(f: ProtoField | undefined): number {
  return f === undefined || f.varint === undefined ? 0 : Number(f.varint);
}

/** Packed or plain repeated varint reader (TensorProto dims, INTS attrs). */
export function unpackVarints(f: ProtoField): number[] {
  const out: number[] = [];
  if (f.varint !== undefined) {
    out.push(Number(f.varint));
  } else if (f.bytes !== undefined) {
    const b = f.bytes;
    let p = 0;
    while (p < b.length) {
      const v = readVarint(b, p, b.length);
      p = v.next;
      out.push(Number(v.value));
    }
  }
  return out;
}

/** TensorProto view: name/dims/dataType + the raw payload. External data
 *  (data_location != 0) is rejected — this engine's assets are inline. */
export interface OnnxTensor {
  name: string;
  dataType: number;
  dims: number[];
  raw: Uint8Array | null;
  dataLocation: number;
}

export function parseTensor(buf: Uint8Array): OnnxTensor {
  const fields = parseFields(buf);
  const name = fieldString(fields.find((f) => f.field === 8));
  const dataType = fieldInt(fields.find((f) => f.field === 2));
  const dataLocation = fieldInt(fields.find((f) => f.field === 14));
  let dims: number[] = [];
  for (const f of fields) {
    if (f.field === 1) dims = dims.concat(unpackVarints(f));
  }
  // copy into a standalone (offset-0, aligned) buffer — typed-array views on
  // protobuf slices are otherwise alignment-hostile
  const src = fields.find((f) => f.field === 9)?.bytes;
  const raw = src === undefined ? null : Uint8Array.from(src);
  return { name, dataType, dims, raw, dataLocation };
}

/** NodeProto view (op_type/inputs/outputs/attrs). */
export interface OnnxNodeView {
  opType: string;
  name: string;
  inputs: string[];
  outputs: string[];
  /** INT attributes only (the fold needs axis/block_size). */
  intAttrs: Record<string, number>;
}

export function parseIntNode(buf: Uint8Array): OnnxNodeView {
  const fields = parseFields(buf);
  const opType = fieldString(fields.find((f) => f.field === 4));
  const name = fieldString(fields.find((f) => f.field === 3));
  const inputs: string[] = [];
  const outputs: string[] = [];
  const intAttrs: Record<string, number> = {};
  for (const f of fields) {
    if (f.field === 1) inputs.push(fieldString(f));
    if (f.field === 2) outputs.push(fieldString(f));
    if (f.field === 5 && f.bytes !== undefined) {
      const a = parseFields(f.bytes);
      const attrName = fieldString(a.find((x) => x.field === 1));
      const attrType = fieldInt(a.find((x) => x.field === 20));
      // AttributeProto.AttrType INT = 2
      if (attrType === 2) intAttrs[attrName] = fieldInt(a.find((x) => x.field === 3));
    }
  }
  return { opType, name, inputs, outputs, intAttrs };
}

// ── serialization ────────────────────────────────────────────────────────────

export function encodeVarint(value: number | bigint): number[] {
  let v = BigInt(value);
  if (v < 0n) throw new OnnxProtoError("onnx_proto_unsupported:negative_varint");
  const out: number[] = [];
  do {
    let byte = Number(v & 0x7fn);
    v >>= 7n;
    if (v > 0n) byte |= 0x80;
    out.push(byte);
  } while (v > 0n);
  return out;
}

/** Concatenate Uint8Array chunks without per-byte or per-chunk spreading. */
export function concatChunks(chunks: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let p = 0;
  for (const c of chunks) {
    out.set(c, p);
    p += c.length;
  }
  return out;
}

function tagU8(field: number, wire: number, payload: Uint8Array): Uint8Array {
  const tag = encodeVarint((field << 3) | wire);
  const len = encodeVarint(payload.length);
  const out = new Uint8Array(tag.length + len.length + payload.length);
  let p = 0;
  for (const arr of [tag, len]) {
    out.set(arr, p);
    p += arr.length;
  }
  out.set(payload, p);
  return out;
}

function varintU8(field: number, value: number | bigint): Uint8Array {
  const tag = encodeVarint((field << 3) | 0);
  const v = encodeVarint(value);
  const out = new Uint8Array(tag.length + v.length);
  out.set(tag, 0);
  out.set(v, tag.length);
  return out;
}

export function encodeVarintField(field: number, value: number | bigint): number[] {
  return [...encodeVarint((field << 3) | 0), ...encodeVarint(value)];
}

/** TensorProto with inline raw float32 data (the fold's output form). */
export function encodeFloatTensor(name: string, dims: number[], floatData: Float32Array): Uint8Array {
  const packed: number[] = [];
  for (const d of dims) packed.push(...encodeVarint(d));
  const dimsPayload = new Uint8Array(packed);
  const namePayload = new TextEncoder().encode(name);
  return concatChunks([
    tagU8(1, 2, dimsPayload), // packed dims (field 1)
    varintU8(2, ONNX_DTYPE_FLOAT), // data_type = FLOAT
    tagU8(8, 2, namePayload), // name
    tagU8(9, 2, new Uint8Array(floatData.buffer, floatData.byteOffset, floatData.byteLength)), // raw_data
  ]);
}

/** Re-encode one parsed field occurrence byte-exactly (tag + payload). */
export function reencodeField(f: ProtoField): Uint8Array {
  if (f.wire === 0) {
    const v = encodeVarint(f.varint!);
    const tag = encodeVarint((f.field << 3) | 0);
    return concatChunks([new Uint8Array(tag), new Uint8Array(v)]);
  }
  if (f.wire === 1) return tagU8(f.field, 1, f.bytes ?? new Uint8Array(8));
  if (f.wire === 5) return tagU8(f.field, 5, f.bytes ?? new Uint8Array(4));
  return tagU8(f.field, 2, f.bytes ?? new Uint8Array(0));
}

/** Re-emit parsed fields in order — dropped entries skipped (null), replaced
 *  entries substituted (Uint8Array), everything else byte-exact — then append
 *  the postlude entries (deterministic). */
export function reassemble(
  fields: ProtoField[],
  entry: (f: ProtoField) => Uint8Array | null | undefined,
  postlude: Uint8Array[] = [],
): Uint8Array {
  const chunks: Uint8Array[] = [];
  for (const f of fields) {
    const rebuilt = entry(f);
    if (rebuilt === null) continue; // dropped
    chunks.push(rebuilt instanceof Uint8Array ? rebuilt : reencodeField(f));
  }
  chunks.push(...postlude);
  return concatChunks(chunks);
}

export function wrapField(field: number, payload: Uint8Array): Uint8Array {
  return tagU8(field, 2, payload);
}
