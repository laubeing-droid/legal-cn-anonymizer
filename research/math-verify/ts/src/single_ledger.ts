/**
 * SingleLedger TS 规格实现：严格镜像 `AnonMathVerify/SingleLedger.lean`（产出 4 §1.1 & §1.3 & §2.5 轴 4）。
 * 本文件属于数学验证套件，不是产品仓代码。
 */

export interface SurfaceKey {
  readonly surface: string;
  readonly splitTag: string | null;
}

export type UnknownId = string;

export type DocToken<T> =
  | { readonly kind: 'plain'; readonly text: string }
  | { readonly kind: 'slot'; readonly val: T };

export interface Ledger {
  readonly entries: ReadonlyArray<readonly [SurfaceKey, UnknownId]>;
}

export interface SameEntityLink {
  readonly lhsId: UnknownId;
  readonly rhsId: UnknownId;
  readonly evidence: string;
}

export function mkKey(surface: string, splitTag: string | null = null): SurfaceKey {
  return { surface, splitTag };
}

export function plain(text: string): DocToken<SurfaceKey> {
  return { kind: 'plain', text };
}

export function slot(val: SurfaceKey): DocToken<SurfaceKey> {
  return { kind: 'slot', val };
}

export function surfaceKeyEq(a: SurfaceKey, b: SurfaceKey): boolean {
  return a.surface === b.surface && a.splitTag === b.splitTag;
}

export function surfaceKeyId(k: SurfaceKey): string {
  return JSON.stringify([k.surface, k.splitTag]);
}

export function isReservedVar(u: UnknownId): boolean {
  return u === 'X' || u === 'Y' || u === 'Z';
}

export function ledgerKeys(L: Ledger): SurfaceKey[] {
  return L.entries.map(([k]) => k);
}

export function ledgerVals(L: Ledger): UnknownId[] {
  return L.entries.map(([, u]) => u);
}

export function ledgerFwd(L: Ledger, k: SurfaceKey): UnknownId | null {
  const hit = L.entries.find(([ek]) => surfaceKeyEq(ek, k));
  return hit ? hit[1] : null;
}

export function ledgerBwd(L: Ledger, u: UnknownId): SurfaceKey | null {
  const hit = L.entries.find(([, eu]) => eu === u);
  return hit ? hit[0] : null;
}

export function scrub(L: Ledger, doc: ReadonlyArray<DocToken<SurfaceKey>>): DocToken<string>[] {
  return doc.map((tok) => {
    if (tok.kind === 'plain') return { kind: 'plain', text: tok.text };
    const mapped = ledgerFwd(L, tok.val);
    return { kind: 'slot', val: mapped !== null ? mapped : tok.val.surface };
  });
}

export function restore(L: Ledger, san: ReadonlyArray<DocToken<string>>): DocToken<SurfaceKey>[] {
  return san.map((tok) => {
    if (tok.kind === 'plain') return { kind: 'plain', text: tok.text };
    const back = ledgerBwd(L, tok.val);
    return { kind: 'slot', val: back !== null ? back : { surface: tok.val, splitTag: null } };
  });
}

export function renderSurface(doc: ReadonlyArray<DocToken<SurfaceKey>>): string[] {
  return doc.map((tok) => (tok.kind === 'plain' ? tok.text : tok.val.surface));
}

export function sensitiveMentions(doc: ReadonlyArray<DocToken<SurfaceKey>>): SurfaceKey[] {
  const seen = new Set<string>();
  const out: SurfaceKey[] = [];
  for (const tok of doc) {
    if (tok.kind === 'slot') {
      const id = surfaceKeyId(tok.val);
      if (!seen.has(id)) {
        seen.add(id);
        out.push(tok.val);
      }
    }
  }
  return out;
}

export function sensitiveSurfaces(doc: ReadonlyArray<DocToken<SurfaceKey>>): Set<string> {
  const out = new Set<string>();
  for (const tok of doc) {
    if (tok.kind === 'slot') out.add(tok.val.surface);
  }
  return out;
}

export function plainTexts(doc: ReadonlyArray<DocToken<SurfaceKey>>): Set<string> {
  const out = new Set<string>();
  for (const tok of doc) {
    if (tok.kind === 'plain') out.add(tok.text);
  }
  return out;
}

export function hasNoDuplicateKeys(keys: ReadonlyArray<SurfaceKey>): boolean {
  const seen = new Set<string>();
  for (const k of keys) {
    const id = surfaceKeyId(k);
    if (seen.has(id)) return false;
    seen.add(id);
  }
  return true;
}

export function hasNoDuplicateStrings(vals: ReadonlyArray<string>): boolean {
  return new Set(vals).size === vals.length;
}

/** 性质 ① · 齐（Complete） */
export function isCompleteFor(L: Ledger, doc: ReadonlyArray<DocToken<SurfaceKey>>): boolean {
  const keySet = new Set(ledgerKeys(L).map(surfaceKeyId));
  return sensitiveMentions(doc).every((k) => keySet.has(surfaceKeyId(k)));
}

/** 性质 ② · 不撞（Injective & Fresh） */
export function isDisjointInjective(L: Ledger, doc: ReadonlyArray<DocToken<SurfaceKey>>): boolean {
  const keys = ledgerKeys(L);
  const vals = ledgerVals(L);
  if (!hasNoDuplicateKeys(keys)) return false;
  if (!hasNoDuplicateStrings(vals)) return false;
  const sens = sensitiveSurfaces(doc);
  const pln = plainTexts(doc);
  for (const u of vals) {
    if (isReservedVar(u)) return false;
    if (sens.has(u) || pln.has(u)) return false;
  }
  return true;
}

export function docTokensEqual(
  a: ReadonlyArray<DocToken<SurfaceKey>>,
  b: ReadonlyArray<DocToken<SurfaceKey>>,
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!;
    const y = b[i]!;
    if (x.kind !== y.kind) return false;
    if (x.kind === 'plain' && y.kind === 'plain') {
      if (x.text !== y.text) return false;
    } else if (x.kind === 'slot' && y.kind === 'slot') {
      if (!surfaceKeyEq(x.val, y.val)) return false;
    }
  }
  return true;
}

/** 性质 ③ · 词元级严格可逆 */
export function isReversibleOn(L: Ledger, doc: ReadonlyArray<DocToken<SurfaceKey>>): boolean {
  return docTokensEqual(restore(L, scrub(L, doc)), doc);
}

/** 表面文本往返恒等 */
export function isSurfaceReversibleOn(L: Ledger, doc: ReadonlyArray<DocToken<SurfaceKey>>): boolean {
  const got = renderSurface(restore(L, scrub(L, doc)));
  const exp = renderSurface(doc);
  return got.length === exp.length && got.every((s, idx) => s === exp[idx]);
}

/** 性质 ④ · 净（Clean） */
export function isCleanOn(L: Ledger, doc: ReadonlyArray<DocToken<SurfaceKey>>): boolean {
  const valSet = new Set(ledgerVals(L));
  const sens = sensitiveSurfaces(doc);
  for (const tok of scrub(L, doc)) {
    if (tok.kind === 'slot') {
      if (!valSet.has(tok.val) || sens.has(tok.val)) return false;
    }
  }
  return true;
}

/** 账本键封闭：所有脱敏后 slot 皆在 L.vals 中，且 L.bwd 必命中 L.keys 内元素 */
export function isLedgerKeyClosed(L: Ledger, doc: ReadonlyArray<DocToken<SurfaceKey>>): boolean {
  const valSet = new Set(ledgerVals(L));
  const keySet = new Set(ledgerKeys(L).map(surfaceKeyId));
  for (const tok of scrub(L, doc)) {
    if (tok.kind === 'slot') {
      if (!valSet.has(tok.val)) return false;
      const back = ledgerBwd(L, tok.val);
      if (back === null || !keySet.has(surfaceKeyId(back))) return false;
    }
  }
  return true;
}

/** 增量按写法登记（绝不自动并槽） */
export function registerFresh(L: Ledger, k: SurfaceKey, u: UnknownId): Ledger {
  return { entries: [[k, u], ...L.entries] };
}

/* ---------------- Locally Nameless 表示（产出 4 §1.3） ---------------- */

export type LNDoc =
  | { readonly kind: 'keepLit'; readonly s: string }
  | { readonly kind: 'bvar'; readonly slotIdx: number }
  | { readonly kind: 'fvar'; readonly residue: string }
  | { readonly kind: 'seq'; readonly d1: LNDoc; readonly d2: LNDoc }
  | { readonly kind: 'rel'; readonly tag: string; readonly slots: readonly number[]; readonly vals: readonly string[] };

export function lnDocIsClosed(ledgerLen: number, d: LNDoc): boolean {
  switch (d.kind) {
    case 'keepLit':
      return true;
    case 'bvar':
      return Number.isInteger(d.slotIdx) && d.slotIdx >= 0 && d.slotIdx < ledgerLen;
    case 'fvar':
      return false;
    case 'seq':
      return lnDocIsClosed(ledgerLen, d.d1) && lnDocIsClosed(ledgerLen, d.d2);
    case 'rel':
      return d.slots.every((i) => Number.isInteger(i) && i >= 0 && i < ledgerLen);
  }
}

export function lnDocInstantiate(L: Ledger, d: LNDoc): string | null {
  switch (d.kind) {
    case 'keepLit':
      return d.s;
    case 'bvar': {
      const entry = L.entries[d.slotIdx];
      return entry ? entry[0].surface : null;
    }
    case 'fvar':
      return d.residue;
    case 'seq': {
      const a = lnDocInstantiate(L, d.d1);
      if (a === null) return null;
      const b = lnDocInstantiate(L, d.d2);
      if (b === null) return null;
      return a + b;
    }
    case 'rel': {
      const ns: string[] = [];
      for (const i of d.slots) {
        const entry = L.entries[i];
        if (!entry) return null;
        ns.push(entry[0].surface);
      }
      return `${d.tag}(${ns.join(',')})`;
    }
  }
}

export function lnDocRenderNominal(L: Ledger, d: LNDoc): string | null {
  switch (d.kind) {
    case 'keepLit':
      return d.s;
    case 'bvar': {
      const entry = L.entries[d.slotIdx];
      return entry ? entry[1] : null;
    }
    case 'fvar':
      return null;
    case 'seq': {
      const a = lnDocRenderNominal(L, d.d1);
      if (a === null) return null;
      const b = lnDocRenderNominal(L, d.d2);
      if (b === null) return null;
      return a + b;
    }
    case 'rel': {
      const us: string[] = [];
      for (const i of d.slots) {
        const entry = L.entries[i];
        if (!entry) return null;
        us.push(entry[1]);
      }
      return `${d.tag}(${us.join(',')})`;
    }
  }
}

/* ---------------- 双账本隔离（产出 4 §2.5 轴 4） ---------------- */

export type EntrySourceTag = 'rawOriginal' | 'lossySource';

export interface SeparatedAnonymizationLedgers {
  readonly localReversible: Ledger;
  readonly upstreamAnon: ReadonlyArray<readonly [string, UnknownId, 'lossySource']>;
}

export function checkSeparatedValid(S: SeparatedAnonymizationLedgers): boolean {
  const localVals = new Set(ledgerVals(S.localReversible));
  const localSurfs = new Set(ledgerKeys(S.localReversible).map((k) => k.surface));
  const upVals = new Set<string>();
  for (const [surf, u, tag] of S.upstreamAnon) {
    if (tag !== 'lossySource') return false;
    if (localVals.has(u) || upVals.has(u)) return false;
    if (localSurfs.has(surf)) return false;
    upVals.add(u);
  }
  return true;
}

export function restoreSeparated(
  S: SeparatedAnonymizationLedgers,
  u: UnknownId,
): readonly [string, EntrySourceTag] | null {
  const loc = ledgerBwd(S.localReversible, u);
  if (loc !== null) return [loc.surface, 'rawOriginal'];
  const up = S.upstreamAnon.find(([, eu]) => eu === u);
  return up ? [up[0], up[2]] : null;
}
