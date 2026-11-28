// Ticket 3 entity purity gate (absorbed mechanism: entity purity filter from
// the mechanism spec's self-contained tool classes; re-implemented from the
// mechanism-spec description only — no competitor code was read, thresholds
// are conservative defaults to be tuned against the v42 ruler, never
// owner-matched numbers).
//
// The gate drops model spans whose surface cannot be an entity of the claimed
// class: interior sentence punctuation (mis-spans), digits inside a person
// name, degenerate lengths. NER stays strictly on PER/ORG/address — no class
// expansion here (field-universe boundary).

export type NerEntityType = "PER" | "ORG" | "address";

export const NER_ENTITY_TYPES: readonly NerEntityType[] = ["PER", "ORG", "address"];

// Length bounds per class (characters, code points):
//   PER     — Chinese names 2-4 chars, compound/Uyghur/foreign names longer;
//   ORG     — long org names observed up to ~25 chars (AGY notes 8-25);
//   address — long addresses; generous cap, interior digits allowed.
export const ENTITY_LIMITS: Record<NerEntityType, { min: number; max: number }> = {
  PER: { min: 2, max: 25 },
  ORG: { min: 2, max: 30 },
  address: { min: 2, max: 60 },
};

// Interior characters that mark a mis-span. The middle dot (·) is allowed —
// Uyghur names carry it legitimately. Interior whitespace is allowed: wrapped
// lines put newlines inside entities and extraction artifacts put spaces
// between CJK chars, both invisible to the model (every CJK char is spaced).
const INTERIOR_FORBIDDEN_RE =
  /[，。！？；：、．,.:;!?！？（()）【】\[\]｛｝{}《》〈〉「」『』""''""''…—–|\\/@#%&*+=~`$^_<>\u3002\u3001]/u;

const DIGIT_RE = /[0-9０-９]/u;

export function isPureEntity(type: string, surface: string): boolean {
  const limits = ENTITY_LIMITS[type as NerEntityType];
  if (limits === undefined) return false;
  const length = [...surface].length;
  if (length < limits.min || length > limits.max) return false;
  if (INTERIOR_FORBIDDEN_RE.test(surface)) return false;
  if (type === "PER" && DIGIT_RE.test(surface)) return false;
  // Any class: a surface with no content-bearing characters is noise.
  if (!/\p{L}|\p{N}/u.test(surface)) return false;
  return true;
}
