/**
 * 确定性伪随机数生成器（Mulberry32）与轻量属性测试器（零外部依赖，Node 26 原生运行）。
 */

export interface Prng {
  next(): number; // [0, 1)
  int(minInclusive: number, maxInclusive: number): number;
  bool(probTrue?: number): boolean;
  pick<T>(items: readonly T[]): T;
  shuffle<T>(items: readonly T[]): T[];
}

export function createPrng(seed: number): Prng {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (minInclusive: number, maxInclusive: number): number => {
    if (maxInclusive < minInclusive) {
      throw new Error(`invalid int range [${minInclusive}, ${maxInclusive}]`);
    }
    return minInclusive + Math.floor(next() * (maxInclusive - minInclusive + 1));
  };
  const bool = (probTrue = 0.5): boolean => next() < probTrue;
  const pick = <T>(items: readonly T[]): T => {
    if (items.length === 0) throw new Error('cannot pick from empty array');
    return items[int(0, items.length - 1)]!;
  };
  const shuffle = <T>(items: readonly T[]): T[] => {
    const out = [...items];
    for (let i = out.length - 1; i > 0; i--) {
      const j = int(0, i);
      const tmp = out[i]!;
      out[i] = out[j]!;
      out[j] = tmp;
    }
    return out;
  };
  return { next, int, bool, pick, shuffle };
}

export interface PropertyReport {
  name: string;
  seed: number;
  trials: number;
  passed: boolean;
  failedTrial?: number;
  counterexample?: unknown;
  reason?: string;
}

export function runProperty<T>(
  name: string,
  seed: number,
  trials: number,
  gen: (rng: Prng, trial: number) => T,
  predicate: (sample: T) => true | string,
): PropertyReport {
  const rng = createPrng(seed);
  for (let i = 0; i < trials; i++) {
    const sample = gen(rng, i);
    const verdict = predicate(sample);
    if (verdict !== true) {
      return {
        name,
        seed,
        trials,
        passed: false,
        failedTrial: i,
        counterexample: sample,
        reason: verdict,
      };
    }
  }
  return { name, seed, trials, passed: true };
}
