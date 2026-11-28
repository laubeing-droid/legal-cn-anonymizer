// Minimal placeholder ledger for the skeleton: allocates per-type sequential
// codes for alias mode and holds the surface -> code mapping in memory only.
// The mapping never leaves the anonymizer process; the vault directory is the
// boundary. The production code table (cross-file consistency, rename sync,
// export/import, restore round-trip identity) is ticket 5; the final code
// writing style is subject to the owner's pending call, so this module only
// guarantees fresh, per-type, sequential codes.

export class PlaceholderLedger {
  private counters = new Map<string, number>();

  // `<电话号码A>`, `<电话号码B>`, ... — per-type alphabetical sequence.
  allocate(typeLabel: string): string {
    const next = (this.counters.get(typeLabel) ?? 0) + 1;
    this.counters.set(typeLabel, next);
    return `<${typeLabel}${letterSequence(next)}>`;
  }

  count(typeLabel: string): number {
    return this.counters.get(typeLabel) ?? 0;
  }
}

// 1 -> A, 2 -> B, ... 27 -> AA (spreadsheet-style sequence, no zero padding).
export function letterSequence(n: number): string {
  if (!Number.isInteger(n) || n < 1) throw new Error(`bad sequence index: ${n}`);
  let out = "";
  let rest = n;
  do {
    out = String.fromCharCode(65 + ((rest - 1) % 26)) + out;
    rest = Math.floor((rest - 1) / 26);
  } while (rest > 0);
  return out;
}
