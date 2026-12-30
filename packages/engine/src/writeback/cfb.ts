// Compound File Binary (CFB) container — the legacy-format base layer
// (station 5, aggregated ledger row B1 note: the reference mechanism reads
// legacy formats by direct binary parsing of the compound file, never via a
// document converter). TS self-implemented per the public CFB specification:
// header + FAT/DIFAT + directory tree + mini FAT/mini stream, v3 (512-byte
// sectors) and v4 (4096-byte sectors).
//
// Used by the word97 (.doc) and xls97 (.xls) modules: they locate their
// payload streams ("WordDocument"/"0Table"/"1Table", "Workbook"/"Book")
// inside the container and, on writeback, the whole container is re-emitted
// with the modified stream bytes — every other stream survives byte-exact,
// which is the module's structure-kept evidence.
//
// Fail-closed: bad magic, unsupported layout, cyclic FAT/directory chains
// and short chains are named errors — never a silent partial read.

export const CFB_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1] as const;

const NOSTREAM = 0xffffffff;
const FREESECT = 0xffffffff;
const ENDOFCHAIN = 0xfffffffe;
const FATSECT = 0xfffffffd;
const DIFSECT = 0xfffffffc;

const MINI_SECTOR = 64;
const MINI_STREAM_CUTOFF = 4096;

export interface CfbNode {
  name: string;
  kind: "storage" | "stream" | "root";
  /** Stream bytes (streams only). */
  data?: Uint8Array;
  children?: CfbNode[];
}

export interface CfbFile {
  root: CfbNode;
  /** 3 = 512-byte sectors, 4 = 4096-byte sectors. */
  version: 3 | 4;
}

const u16 = (b: Uint8Array, o: number): number => b[o]! | (b[o + 1]! << 8);
const u32 = (b: Uint8Array, o: number): number =>
  (b[o]! | (b[o + 1]! << 8) | (b[o + 2]! << 16) | (b[o + 3]! << 24)) >>> 0;

function isSpecialSector(v: number): boolean {
  return (
    v === NOSTREAM || v === FREESECT || v === ENDOFCHAIN || v === FATSECT || v === DIFSECT
  );
}

// ─── parse ───────────────────────────────────────────────────────────────────

/** Parse a CFB container into a node tree. Streams carry their full bytes;
 *  the root node is kind "root" with the mini stream as its (virtual) data
 *  seam — children are the top-level entries. */
export function parseCfb(input: Uint8Array): CfbFile {
  if (input.length < 512) throw new Error("cfb_too_short");
  for (let i = 0; i < 8; i += 1) {
    if (input[i] !== CFB_MAGIC[i]) throw new Error("cfb_bad_magic");
  }
  const major = u16(input, 0x1a);
  if (major !== 3 && major !== 4) throw new Error(`cfb_unsupported_version:${major}`);
  const sectorShift = u16(input, 0x1e);
  const expectedShift = major === 3 ? 9 : 12;
  if (sectorShift !== expectedShift) throw new Error(`cfb_bad_sector_shift:${sectorShift}`);
  if (u16(input, 0x20) !== 6) throw new Error("cfb_bad_mini_sector_shift");
  const sectorSize = 1 << sectorShift;
  if (input.length < sectorSize * 2) throw new Error("cfb_too_short");

  const sector = (n: number): Uint8Array => {
    const start = sectorSize + n * sectorSize;
    const out = input.subarray(start, start + sectorSize);
    if (out.length !== sectorSize) throw new Error(`cfb_sector_short:${n}`);
    return out;
  };

  const numFat = u32(input, 0x2c);
  const firstDir = u32(input, 0x30);
  const firstMiniFat = u32(input, 0x3c);
  const numMiniFat = u32(input, 0x40);
  const firstDifat = u32(input, 0x44);
  const numDifat = u32(input, 0x48);

  // DIFAT: 109 header slots, then a chain of DIFAT sectors
  // ((sectorSize/4 - 1) FAT sector ids each + next-DIFAT pointer).
  const fatSectors: number[] = [];
  for (let i = 0; i < 109; i += 1) {
    const v = u32(input, 0x4c + i * 4);
    if (!isSpecialSector(v)) fatSectors.push(v);
  }
  let difatCursor = firstDifat;
  let difatSeen = 0;
  const difatGuard = numDifat + 8;
  while (!isSpecialSector(difatCursor) && difatSeen < difatGuard) {
    const s = sector(difatCursor);
    for (let i = 0; i < sectorSize / 4 - 1; i += 1) {
      const v = u32(s, i * 4);
      if (!isSpecialSector(v)) fatSectors.push(v);
    }
    const next = u32(s, sectorSize - 4);
    if (!isSpecialSector(next) && next === difatCursor) throw new Error("cfb_difat_cycle");
    difatCursor = next;
    difatSeen += 1;
  }
  if (fatSectors.length !== numFat) {
    // Header count wins for validation: a mismatch means a broken container.
    if (fatSectors.length < numFat) throw new Error("cfb_fat_sector_count_mismatch");
  }

  // FAT.
  const fat: number[] = [];
  for (const fs of fatSectors) {
    const s = sector(fs);
    for (let i = 0; i < sectorSize / 4; i += 1) fat.push(u32(s, i * 4));
  }
  const readChain = (start: number, size?: number): Uint8Array => {
    const parts: Uint8Array[] = [];
    let s = start;
    let seen = 0;
    const guard = fat.length + 8;
    while (!isSpecialSector(s)) {
      if (s >= fat.length) throw new Error(`cfb_chain_bad_sector:${s}`);
      const startOffset=sectorSize+s*sectorSize;
      const available=input.subarray(startOffset,startOffset+sectorSize);
      // Word can omit unused EOF padding of its last data sector. Declared
      // stream bytes must all exist, and metadata/unterminated chains stay strict.
      if(available.length!==sectorSize && (size===undefined || fat[s]!==ENDOFCHAIN || seen*sectorSize+available.length<size)) {
        throw new Error(`cfb_sector_short:${s}`);
      }
      parts.push(available);
      s = fat[s]!;
      seen += 1;
      if (seen > guard) throw new Error("cfb_fat_cycle");
    }
    if (s !== ENDOFCHAIN) throw new Error("cfb_chain_unterminated");
    const all = concat(parts);
    if (size !== undefined) {
      if (all.length < size) throw new Error("cfb_chain_short");
      return all.subarray(0, size);
    }
    return all;
  };

  // Directory.
  const dirBytes = readChain(firstDir);
  interface RawEntry {
    name: string;
    type: number;
    left: number;
    right: number;
    child: number;
    start: number;
    size: number;
    id: number;
  }
  const raws: RawEntry[] = [];
  for (let o = 0; o + 128 <= dirBytes.length; o += 128) {
    const nameLen = u16(dirBytes, o + 0x40);
    if (nameLen < 2 || o + nameLen > dirBytes.length) continue;
    const nameBytes = dirBytes.subarray(o, o + nameLen - 2);
    raws.push({
      name: Buffer.from(nameBytes).toString("utf16le"),
      type: dirBytes[o + 0x42]!,
      left: u32(dirBytes, o + 0x44),
      right: u32(dirBytes, o + 0x48),
      child: u32(dirBytes, o + 0x4c),
      start: u32(dirBytes, o + 0x74),
      size: u32(dirBytes, o + 0x7c) * 0x100000000 + u32(dirBytes, o + 0x78),
      id: raws.length,
    });
  }
  if (raws.length === 0 || raws[0]!.type !== 5) throw new Error("cfb_no_root_entry");

  // Mini FAT + mini stream (root entry's regular-sector chain).
  const miniFatRaw = readChain(firstMiniFat, numMiniFat * sectorSize);
  const miniFat: number[] = [];
  for (let i = 0; i + 4 <= miniFatRaw.length; i += 4) miniFat.push(u32(miniFatRaw, i));
  const rootRaw = raws[0]!;
  const miniStream = rootRaw.size > 0 ? readChain(rootRaw.start, rootRaw.size) : new Uint8Array(0);
  const readMiniChain = (start: number, size: number): Uint8Array => {
    const parts: Uint8Array[] = [];
    let m = start;
    let seen = 0;
    const guard = miniFat.length + 8;
    while (!isSpecialSector(m)) {
      if (m >= miniFat.length) throw new Error(`cfb_minifat_bad_sector:${m}`);
      parts.push(miniStream.subarray(m * MINI_SECTOR, (m + 1) * MINI_SECTOR));
      m = miniFat[m]!;
      seen += 1;
      if (seen > guard) throw new Error("cfb_minifat_cycle");
    }
    if (m !== ENDOFCHAIN) throw new Error("cfb_minichain_unterminated");
    const all = concat(parts);
    if (all.length < size) throw new Error("cfb_minichain_short");
    return all.subarray(0, size);
  };

  // Tree walk (children of the root storage; nested storages recurse).
  const buildChildrenIds = (childId: number): number[] => {
    const ids: number[] = [];
    const seen = new Set<number>();
    const visit = (id: number, depth: number): void => {
      if (id === NOSTREAM) return;
      if (depth > 32) throw new Error("cfb_dir_too_deep");
      if (seen.has(id)) throw new Error("cfb_dir_cycle");
      seen.add(id);
      const raw = raws[id];
      if (raw === undefined) throw new Error(`cfb_dir_bad_id:${id}`);
      ids.push(id);
      visit(raw.left, depth + 1);
      visit(raw.right, depth + 1);
    };
    visit(childId, 0);
    return ids;
  };
  const buildNode = (id: number, depth: number): CfbNode => {
    const raw = raws[id]!;
    if (raw.type === 2) {
      const data =
        raw.size === 0
          ? new Uint8Array(0)
          : raw.size < MINI_STREAM_CUTOFF
            ? readMiniChain(raw.start, raw.size)
            : readChain(raw.start, raw.size);
      return { name: raw.name, kind: "stream", data };
    }
    if (raw.type === 1 || raw.type === 5) {
      if (depth > 32) throw new Error("cfb_dir_too_deep");
      const children = buildChildrenIds(raw.child).map((cid) => buildNode(cid, depth + 1));
      return { name: raw.name, kind: raw.type === 5 ? "root" : "storage", children };
    }
    throw new Error(`cfb_bad_entry_type:${raw.type}`);
  };

  const root = buildNode(0, 0);
  if (root.kind !== "root") throw new Error("cfb_no_root_entry");
  return { root, version: major as 3 | 4 };
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  if (parts.length === 1) return parts[0]!;
  const total = parts.reduce((a, p) => a + p.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** Find a stream by name among the root's direct children. */
export function rootStream(root: CfbNode, ...names: string[]): Uint8Array | null {
  for (const name of names) {
    const hit = root.children?.find((c) => c.name === name && c.kind === "stream");
    if (hit?.data !== undefined) return hit.data;
  }
  return null;
}

// ─── write ───────────────────────────────────────────────────────────────────

const ROOT_NAME = "Root Entry";

/** CFB directory name order: shorter names first, then case-insensitive
 *  UTF-16 code-unit comparison (the spec's name-ordering rule). */
function cfbNameCompare(a: string, b: string): number {
  if (a.length !== b.length) return a.length - b.length;
  const ua = a.toUpperCase();
  const ub = b.toUpperCase();
  for (let i = 0; i < ua.length; i += 1) {
    const ca = ua.charCodeAt(i);
    const cb = ub.charCodeAt(i);
    if (ca !== cb) return ca - cb;
  }
  return 0;
}

interface FlatEntry {
  name: string;
  kind: "storage" | "stream";
  data: Uint8Array | null;
  /** Indices into the flat array (per-storage children, name-sorted). */
  childIds: number[];
}

/** Re-emit a CFB container from a node tree (v3, 512-byte sectors). Small
 *  streams (< 4096 bytes) go into the mini stream per the spec; every other
 *  sector allocation is rebuilt fresh, so the output is self-consistent
 *  without depending on the input's original layout. */
export function writeCfb(root: CfbNode): Uint8Array {
  const sectorSize = 512;
  const entriesPerSector = sectorSize / 128;
  const fatEntriesPerSector = sectorSize / 4;

  // Flatten the tree: index 0 = root, then storages/streams depth-first.
  const flat: FlatEntry[] = [
    { name: root.name || ROOT_NAME, kind: "storage", data: null, childIds: [] },
  ];
  const flatten = (node: CfbNode, parentId: number): void => {
    const kids = [...(node.children ?? [])].sort((a, b) => cfbNameCompare(a.name, b.name));
    for (const kid of kids) {
      const id = flat.length;
      flat.push({
        name: kid.name,
        kind: kid.kind === "stream" ? "stream" : "storage",
        data: kid.kind === "stream" ? (kid.data ?? new Uint8Array(0)) : null,
        childIds: [],
      });
      flat[parentId]!.childIds.push(id);
      if (kid.kind !== "stream") flatten(kid, id);
    }
  };
  flatten(root, 0);

  // Streams: mini (< cutoff) vs regular.
  const miniStreams: number[] = []; // flat ids
  const bigStreams: number[] = [];
  for (let i = 1; i < flat.length; i += 1) {
    const e = flat[i]!;
    if (e.kind !== "stream") continue;
    (e.data!.length < MINI_STREAM_CUTOFF && e.data!.length > 0 ? miniStreams : bigStreams).push(i);
  }

  // Mini stream: concatenate the small streams (64-byte padded) + mini FAT.
  const miniChains = new Map<number, number[]>(); // flat id -> mini sector ids
  const miniFatValues: number[] = [];
  const miniChunks: Uint8Array[] = [];
  let miniSectors = 0;
  for (const id of miniStreams) {
    const data = flat[id]!.data!;
    const count = Math.ceil(data.length / MINI_SECTOR);
    const chain: number[] = [];
    for (let k = 0; k < count; k += 1) {
      chain.push(miniSectors + k);
      miniFatValues.push(k + 1 < count ? miniSectors + k + 1 : ENDOFCHAIN);
      miniChunks.push(data.subarray(k * MINI_SECTOR, Math.min((k + 1) * MINI_SECTOR, data.length)));
    }
    miniChains.set(id, chain);
    miniSectors += count;
  }
  const miniStreamBytes = new Uint8Array(miniSectors * MINI_SECTOR);
  {
    let o = 0;
    for (const chunk of miniChunks) {
      miniStreamBytes.set(chunk, o);
      o += MINI_SECTOR;
    }
  }
  const miniFatSectors = Math.ceil(miniFatValues.length / fatEntriesPerSector);
  // The mini stream rides REGULAR sectors (512/4096 bytes each) — the root
  // entry's stream. Mini sectors are packed: one regular sector holds
  // sectorSize/64 mini sectors.
  const miniStreamRegular =
    miniStreamBytes.length > 0 ? Math.ceil(miniStreamBytes.length / sectorSize) : 0;

  // Sector plan (iterative until the FAT count stabilizes):
  //   [directory][miniFAT][miniStream][big streams][DIFAT][FAT]
  const dirEntries = flat.length;
  const dirSectors = Math.ceil(dirEntries / entriesPerSector);
  const bigSectorCounts = bigStreams.map((id) =>
    Math.ceil(flat[id]!.data!.length / sectorSize),
  );
  const bigSectorsTotal = bigSectorCounts.reduce((a, b) => a + b, 0);
  const streamBase = dirSectors + miniFatSectors + miniStreamRegular;

  let difatCount = 0;
  let fatCount = 0;
  let totalSectors = streamBase + bigSectorsTotal;
  for (let round = 0; round < 16; round += 1) {
    const needFat = Math.ceil(totalSectors / fatEntriesPerSector);
    const needDifat =
      needFat > 109 ? Math.ceil((needFat - 109) / (fatEntriesPerSector - 1)) : 0;
    if (needFat === fatCount && needDifat === difatCount) break;
    fatCount = needFat;
    difatCount = needDifat;
    totalSectors = streamBase + bigSectorsTotal + difatCount + fatCount;
  }
  fatCount = Math.ceil(totalSectors / fatEntriesPerSector);
  difatCount = fatCount > 109 ? Math.ceil((fatCount - 109) / (fatEntriesPerSector - 1)) : 0;
  if (totalSectors !== streamBase + bigSectorsTotal + difatCount + fatCount) {
    totalSectors = streamBase + bigSectorsTotal + difatCount + fatCount;
    if (Math.ceil(totalSectors / fatEntriesPerSector) !== fatCount) {
      throw new Error("cfb_difat_overflow");
    }
  }

  // FAT: every allocated sector gets its chain value.
  const fat = new Array<number>(totalSectors).fill(FREESECT);
  const chainIn = (base: number, count: number): void => {
    for (let k = 0; k < count; k += 1) {
      fat[base + k] = k + 1 < count ? base + k + 1 : ENDOFCHAIN;
    }
  };
  chainIn(0, dirSectors); // directory sectors: sector ids 0..dirSectors-1
  chainIn(dirSectors, miniFatSectors);
  chainIn(dirSectors + miniFatSectors, miniStreamRegular);
  const bigChains = new Map<number, number[]>(); // flat id -> regular sector ids
  {
    let cursor = streamBase;
    for (const [k, id] of bigStreams.entries()) {
      const count = bigSectorCounts[k]!;
      if (count === 0) continue;
      const chain: number[] = [];
      for (let i = 0; i < count; i += 1) chain.push(cursor + i);
      bigChains.set(id, chain);
      chainIn(cursor, count);
      cursor += count;
    }
  }
  const fatSectorIds: number[] = [];
  {
    const cursor = streamBase + bigSectorsTotal;
    for (let k = 0; k < difatCount; k += 1) fat[cursor + k] = DIFSECT;
    for (let k = 0; k < fatCount; k += 1) {
      fat[cursor + difatCount + k] = FATSECT;
      fatSectorIds.push(cursor + difatCount + k);
    }
  }

  // Build the directory bytes.
  const dir = new Uint8Array(dirSectors * sectorSize);
  const setLink = (offset: number, value: number): void => {
    dir[offset] = value & 0xff;
    dir[offset + 1] = (value >>> 8) & 0xff;
    dir[offset + 2] = (value >>> 16) & 0xff;
    dir[offset + 3] = (value >>> 24) & 0xff;
  };
  const setSize = (offset: number, value: number): void => {
    const sizeBuf = Buffer.alloc(8);
    sizeBuf.writeBigUInt64LE(BigInt(value));
    dir.set(sizeBuf, offset);
  };
  for (let id = 0; id < flat.length; id += 1) {
    const e = flat[id]!;
    const o = id * 128;
    const nameBytes = Buffer.from(e.name, "utf16le");
    if (nameBytes.length > 62) throw new Error(`cfb_name_too_long:${e.name}`);
    dir.set(nameBytes, o);
    dir[o + 0x40] = nameBytes.length + 2;
    dir[o + 0x41] = 0;
    dir[o + 0x42] = id === 0 ? 5 : e.kind === "stream" ? 2 : 1;
    dir[o + 0x43] = 1; // black
    setLink(o + 0x44, NOSTREAM); // left (sibling pass fixes the chain)
    setLink(o + 0x48, NOSTREAM); // right
    const kids = e.childIds;
    setLink(o + 0x4c, kids.length > 0 ? kids[0]! : NOSTREAM); // child
    if (id === 0) {
      // Root: its stream is the mini stream.
      if (miniSectors > 0) {
        setLink(o + 0x74, dirSectors + miniFatSectors);
        setSize(o + 0x78, miniStreamBytes.length);
      } else {
        setLink(o + 0x74, ENDOFCHAIN);
        setSize(o + 0x78, 0);
      }
    } else if (e.kind === "stream") {
      const mini = miniChains.get(id);
      const big = bigChains.get(id);
      if (mini !== undefined || big !== undefined) {
        setLink(o + 0x74, mini !== undefined ? mini[0]! : big![0]!);
        setSize(o + 0x78, e.data!.length);
      } else {
        setLink(o + 0x74, ENDOFCHAIN); // zero-length stream
        setSize(o + 0x78, 0);
      }
    } else {
      setLink(o + 0x74, NOSTREAM); // storages have no stream
      setSize(o + 0x78, 0);
    }
  }
  // Sibling chains: each parent's child list is a right-leaning BST chain in
  // name order (left siblings all NOSTREAM).
  for (let i = 0; i < flat.length; i += 1) {
    const kids = flat[i]!.childIds;
    for (let k = 0; k < kids.length; k += 1) {
      const o = kids[k]! * 128;
      setLink(o + 0x44, NOSTREAM);
      setLink(o + 0x48, k + 1 < kids.length ? kids[k + 1]! : NOSTREAM);
    }
  }

  // Mini FAT bytes.
  const miniFatBytes = new Uint8Array(miniFatSectors * sectorSize);
  for (let i = 0; i < miniFatValues.length; i += 1) {
    const v = miniFatValues[i]!;
    const o = i * 4;
    miniFatBytes[o] = v & 0xff;
    miniFatBytes[o + 1] = (v >>> 8) & 0xff;
    miniFatBytes[o + 2] = (v >>> 16) & 0xff;
    miniFatBytes[o + 3] = (v >>> 24) & 0xff;
  }

  // Assemble sectors in plan order.
  const out = new Uint8Array(512 + totalSectors * sectorSize);
  const put = (sectorId: number, bytes: Uint8Array): void => {
    out.set(bytes, 512 + sectorId * sectorSize);
  };
  for (let s = 0; s < dirSectors; s += 1) put(s, dir.subarray(s * sectorSize, (s + 1) * sectorSize));
  for (let s = 0; s < miniFatSectors; s += 1) {
    put(dirSectors + s, miniFatBytes.subarray(s * sectorSize, (s + 1) * sectorSize));
  }
  for (let s = 0; s < miniStreamRegular; s += 1) {
    put(
      dirSectors + miniFatSectors + s,
      miniStreamBytes.subarray(s * sectorSize, Math.min((s + 1) * sectorSize, miniStreamBytes.length)),
    );
  }
  let cursor = streamBase;
  for (const id of bigStreams) {
    const data = flat[id]!.data!;
    for (let k = 0; k < Math.ceil(data.length / sectorSize); k += 1) {
      const chunk = data.subarray(k * sectorSize, Math.min((k + 1) * sectorSize, data.length));
      const padded = new Uint8Array(sectorSize);
      padded.set(chunk);
      put(cursor + k, padded);
    }
    cursor += Math.ceil(data.length / sectorSize);
  }
  // DIFAT + FAT sectors.
  const fatBytes = new Uint8Array(fatCount * sectorSize);
  for (let i = 0; i < fat.length; i += 1) {
    const v = fat[i]!;
    fatBytes[i * 4] = v & 0xff;
    fatBytes[i * 4 + 1] = (v >>> 8) & 0xff;
    fatBytes[i * 4 + 2] = (v >>> 16) & 0xff;
    fatBytes[i * 4 + 3] = (v >>> 24) & 0xff;
  }
  for (let s = 0; s < fatCount; s += 1) {
    put(cursor + difatCount + s, fatBytes.subarray(s * sectorSize, (s + 1) * sectorSize));
  }
  const difatExtra = fatSectorIds.slice(109);
  const difatBytes = new Uint8Array(difatCount * sectorSize);
  for (let d = 0; d < difatCount; d += 1) {
    const slots = fatEntriesPerSector - 1;
    for (let k = 0; k < slots; k += 1) {
      const idx = d * slots + k;
      const v = idx < difatExtra.length ? difatExtra[idx]! : FREESECT;
      const o = d * sectorSize + k * 4;
      difatBytes[o] = v & 0xff;
      difatBytes[o + 1] = (v >>> 8) & 0xff;
      difatBytes[o + 2] = (v >>> 16) & 0xff;
      difatBytes[o + 3] = (v >>> 24) & 0xff;
    }
    const next = d + 1 < difatCount ? cursor + d + 1 : ENDOFCHAIN;
    const o = d * sectorSize + slots * 4;
    difatBytes[o] = next & 0xff;
    difatBytes[o + 1] = (next >>> 8) & 0xff;
    difatBytes[o + 2] = (next >>> 16) & 0xff;
    difatBytes[o + 3] = (next >>> 24) & 0xff;
  }
  for (let d = 0; d < difatCount; d += 1) put(cursor + d, difatBytes.subarray(d * sectorSize, (d + 1) * sectorSize));

  // Header.
  const header = new Uint8Array(512);
  header.set(CFB_MAGIC, 0);
  const wr16 = (o: number, v: number): void => {
    header[o] = v & 0xff;
    header[o + 1] = (v >>> 8) & 0xff;
  };
  const wr32 = (o: number, v: number): void => {
    header[o] = v & 0xff;
    header[o + 1] = (v >>> 8) & 0xff;
    header[o + 2] = (v >>> 16) & 0xff;
    header[o + 3] = (v >>> 24) & 0xff;
  };
  wr16(0x18, 0x003e); // minor version
  wr16(0x1a, 3); // major version (512-byte sectors)
  wr16(0x1c, 0xfffe); // little-endian
  wr16(0x1e, 9); // sector shift
  wr16(0x20, 6); // mini sector shift
  wr32(0x28, 0); // num directory sectors (0 for v3)
  wr32(0x2c, fatCount);
  wr32(0x30, 0); // first directory sector
  wr32(0x34, 0); // transaction signature
  wr32(0x38, MINI_STREAM_CUTOFF);
  wr32(0x3c, miniFatSectors > 0 ? dirSectors : ENDOFCHAIN);
  wr32(0x40, miniFatSectors);
  wr32(0x44, difatCount > 0 ? cursor : ENDOFCHAIN);
  wr32(0x48, difatCount);
  for (let i = 0; i < 109; i += 1) {
    wr32(0x4c + i * 4, i < fatSectorIds.length ? fatSectorIds[i]! : FREESECT);
  }
  out.set(header, 0);
  return out;
}
