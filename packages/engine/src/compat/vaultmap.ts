// Old vault-engine reverse map (ticket 24, 旧仓融合): field-compatible port
// of the old repo's mapping.py Vault — the token namespace (EMAIL_1/PHONE_1/
// P-n1/ORG_1/...), the per-policy redaction set, longest-surface-first
// replacement, the *.map.json persistence format and the boundary-anchored
// rehydrate pass. This is the DSH face contract the old dsh-bundle and
// probe-b10 pin: tokens keep their old shape and the map keeps its old
// schema so downstream consumers need zero changes.
//
// Token-like strings in the input are never re-tokenized (idempotence); the
// reverse pass only rewrites token-boundaried occurrences.

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

export const MAP_VERSION = 1;

export type Policy = "light" | "balanced" | "max";

export type Category = "person" | "org" | "location" | "role" | "project" | "date" | "contact" | "id" | "other";

export const CATEGORY_LABELS: Record<Category, string> = {
  person: "人物 / person",
  org: "机构 / organization",
  location: "地点 / location",
  role: "职务角色 / role",
  project: "项目产品 / project",
  date: "日期 / date",
  contact: "联系方式 / contact",
  id: "证件账号 / identifier",
  other: "其他标识 / other",
};

const PREFIX: Record<string, string> = {
  org: "ORG", location: "LOC", role: "ROLE", project: "PROJ",
  date: "DATE", id: "ID", other: "X",
};
const CONTACT_PREFIX: Record<string, string> = {
  email: "EMAIL", url: "URL", handle: "HANDLE",
  "cn-mobile": "PHONE", "phone-e164": "PHONE",
};
const PERSON_NEW_PREFIX = "P-n";
const OPAQUE_PREFIX = "R";

const TOKEN_BODY = "P-n?\\d+|ORG_\\d+|LOC_\\d+|ROLE_\\d+|PROJ_\\d+|DATE_\\d+|ID_\\d+|X_\\d+|"
  + "EMAIL_\\d+|URL_\\d+|HANDLE_\\d+|PHONE_\\d+|CONTACT_\\d+|R_\\d+";
const TOKEN_LIKE = new RegExp(`^(?:${TOKEN_BODY})$`);
const TOKEN_LIKE_GLOBAL = new RegExp(`(?<![A-Za-z0-9_])(?:${TOKEN_BODY})(?![A-Za-z0-9_])`, "g");

export function isTokenLike(surface: string): boolean {
  return TOKEN_LIKE.test((surface ?? "").trim());
}

interface TokenEntry {
  surface: string;
  category: Category;
  kind: string;
  count: number;
  aliases: string[];
}

export interface MapDoc {
  vaultengine_map_version: number;
  policy: Policy;
  tokens: Record<string, TokenEntry>;
}

/** One span the caller wants tokenized (already detection output). */
export interface RedactSpan {
  surface: string;
  category: Category;
  kind?: string;
  aliases?: string[];
}

export class VaultMap {
  readonly policy: Policy;
  private readonly byNorm = new Map<string, string>();
  private readonly tokens = new Map<string, TokenEntry>();
  private readonly counters = new Map<string, number>();
  private readonly reserved: Set<string>;

  constructor(policy: Policy = "balanced", reserved: Iterable<string> = []) {
    this.policy = policy;
    this.reserved = new Set(reserved);
  }

  private static norm(surface: string): string {
    return (surface ?? "").split(/\s+/).join(" ").trim().toLowerCase();
  }

  private prefixFor(category: Category, kind: string): string {
    if (this.policy === "max") return OPAQUE_PREFIX;
    if (category === "person") return PERSON_NEW_PREFIX;
    if (category === "contact") return CONTACT_PREFIX[kind] ?? "CONTACT";
    return PREFIX[category] ?? "X";
  }

  private newToken(category: Category, kind: string): string {
    const prefix = this.prefixFor(category, kind);
    let next = this.counters.get(prefix) ?? 0;
    const sep = prefix === PERSON_NEW_PREFIX ? "" : "_";
    let token: string;
    do { next++; token = `${prefix}${sep}${next}`; } while (this.reserved.has(token));
    this.counters.set(prefix, next);
    return token;
  }

  /** Stable token for one surface (aliases register to the same token). */
  tokenFor(surface: string, category: Category, kind: string = "", aliases: string[] = []): string | null {
    const trimmed = (surface ?? "").trim();
    if (trimmed.length < 2 || isTokenLike(trimmed) || this.reserved.has(trimmed)) {
      return null;
    }
    const norm = VaultMap.norm(trimmed);
    let token: string;
    if (this.byNorm.has(norm)) {
      token = this.byNorm.get(norm)!;
    } else {
      token = this.newToken(category, kind);
      this.byNorm.set(norm, token);
      this.tokens.set(token, {
        surface: trimmed, category, kind, count: 0, aliases: [],
      });
    }
    for (const alias of aliases) {
      const clean = (alias ?? "").trim();
      if (clean.length >= 2 && !isTokenLike(clean)) {
        if (!this.byNorm.has(VaultMap.norm(clean))) {
          this.byNorm.set(VaultMap.norm(clean), token);
        }
        const rec = this.tokens.get(token)!;
        if (clean !== trimmed && !rec.aliases.includes(clean)) rec.aliases.push(clean);
      }
    }
    return token;
  }

  /** Old per-policy redaction decision (mapping.py semantics verbatim). */
  redacts(span: RedactSpan): boolean {
    if (span.category === "person") return true; // persons: every policy
    if (this.policy === "light") {
      return span.category === "contact" || span.category === "id";
    }
    if (span.category === "date") return this.policy === "max";
    if (span.category === "id" && span.kind === "digits") return this.policy === "max";
    return true; // balanced/max: everything else
  }

  /** Allocate tokens for redactable spans; returns surface -> token. */
  assign(spans: readonly RedactSpan[]): Record<string, string> {
    const pairs: Record<string, string> = {};
    const sorted = [...spans].sort((a, b) => (b.surface?.length ?? 0) - (a.surface?.length ?? 0));
    for (const span of sorted) {
      if (!this.redacts(span)) continue;
      const token = this.tokenFor(span.surface, span.category, span.kind ?? "", span.aliases ?? []);
      if (token !== null) {
        pairs[span.surface] = token;
        for (const alias of span.aliases ?? []) {
          if ((alias ?? "").trim().length >= 2) pairs[alias] = token;
        }
      }
    }
    return pairs;
  }

  /** Replace every known surface with its token (longest surface first). */
  apply(text: string, pairs?: Record<string, string>): string {
    if (!text) return text;
    const map = pairs ?? this.replacementPairs();
    for (const surface of Object.keys(map).sort((a, b) => b.length - a.length)) {
      if (surface && text.includes(surface)) {
        text = text.split(surface).join(map[surface]);
      }
    }
    return text;
  }

  replacementPairs(): Record<string, string> {
    const pairs: Record<string, string> = {};
    for (const [token, entry] of this.tokens) {
      pairs[entry.surface] = token;
      for (const alias of entry.aliases) pairs[alias] = token;
    }
    return pairs;
  }

  /** Record how often each token now appears in the sanitized text. */
  countHits(text: string): void {
    for (const [token, entry] of this.tokens) {
      entry.count = text.split(token).length - 1;
    }
  }

  get tokenCount(): number {
    return this.tokens.size;
  }

  categoryCounts(): Record<string, number> {
    const counts: Record<string, number> = {};
    for (const entry of this.tokens.values()) {
      counts[entry.category] = (counts[entry.category] ?? 0) + 1;
    }
    return counts;
  }

  get personTotal(): number {
    let n = 0;
    for (const entry of this.tokens.values()) {
      if (entry.category === "person") n += 1;
    }
    return n;
  }

  get occurrenceTotal(): number {
    let n = 0;
    for (const entry of this.tokens.values()) n += entry.count;
    return n;
  }

  /** Pseudonym tokens still present in text that did NOT restore (partial
   *  rehydrate, old exit-6 face): known map tokens plus anything shaped like
   *  the old token namespace. */
  leftoverTokens(text: string): string[] {
    const leftover: string[] = [];
    for (const [match] of text.matchAll(TOKEN_LIKE_GLOBAL)) {
      if (!leftover.includes(match)) leftover.push(match);
    }
    return leftover;
  }

  // ── rehydrate ─────────────────────────────────────────────────────────────

  private reverseRegex(): RegExp | null {
    const toks = [...this.tokens.keys()].sort((a, b) => b.length - a.length);
    if (toks.length === 0) return null;
    const alt = toks.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
    return new RegExp(`(?<![A-Za-z0-9_])(?:${alt})(?![A-Za-z0-9_])`, "g");
  }

  rehydrateText(text: string): string {
    const rx = this.reverseRegex();
    if (rx === null || !text) return text;
    return text.replace(rx, (token) => this.tokens.get(token)!.surface);
  }

  // ── persistence (old map.json schema, verbatim) ───────────────────────────

  toMap(): MapDoc {
    return {
      vaultengine_map_version: MAP_VERSION,
      policy: this.policy,
      tokens: Object.fromEntries(this.tokens),
    };
  }

  save(path: string): void {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify(this.toMap(), null, 2)}\n`, "utf8");
  }

  static fromMap(data: MapDoc): VaultMap {
    const vault = new VaultMap(data.policy ?? "balanced");
    const tokens = data.tokens ?? {};
    for (const [token, entry] of Object.entries(tokens)) {
      vault.tokens.set(token, {
        surface: entry.surface,
        category: entry.category,
        kind: entry.kind ?? "",
        count: entry.count ?? 0,
        aliases: Array.isArray(entry.aliases) ? entry.aliases : [],
      });
      vault.byNorm.set(VaultMap.norm(entry.surface), token);
      for (const alias of entry.aliases ?? []) {
        if (!vault.byNorm.has(VaultMap.norm(alias))) {
          vault.byNorm.set(VaultMap.norm(alias), token);
        }
      }
    }
    return vault;
  }

  static load(path: string): VaultMap {
    const data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(readFileSync(path))) as MapDoc;
    if(data?.vaultengine_map_version!==MAP_VERSION||!['light','balanced','max'].includes(data.policy)||!data.tokens||typeof data.tokens!=='object'||Array.isArray(data.tokens))throw new Error('vault_map_invalid');
    return VaultMap.fromMap(data);
  }
}

// Engine rule-class key → old vault category/kind (token prefix face).
export const CATEGORY_OF_TYPE: Record<string, { category: Category; kind: string }> = {
  name: { category: "person", kind: "" },
  org: { category: "org", kind: "" },
  address: { category: "location", kind: "" },
  id_card: { category: "id", kind: "idcard" },
  passport: { category: "id", kind: "passport" },
  hk_macau_permit: { category: "id", kind: "permit" },
  other_cert: { category: "id", kind: "cert" },
  uscc: { category: "id", kind: "uscc" },
  bank_account: { category: "id", kind: "bank" },
  bank_card: { category: "id", kind: "bankcard" },
  payment_account: { category: "id", kind: "payment" },
  invoice_no: { category: "id", kind: "invoice" },
  policy_no: { category: "id", kind: "policy" },
  stock_code: { category: "id", kind: "stock" },
  contract_no: { category: "id", kind: "contract" },
  registration_no: { category: "id", kind: "registration" },
  standard_no: { category: "id", kind: "standard" },
  plate: { category: "id", kind: "plate" },
  vin: { category: "id", kind: "vin" },
  engine_no: { category: "id", kind: "engine" },
  real_estate_cert: { category: "id", kind: "realestate" },
  phone: { category: "contact", kind: "cn-mobile" },
  landline: { category: "contact", kind: "cn-mobile" },
  hotline: { category: "contact", kind: "cn-mobile" },
  phone_intl: { category: "contact", kind: "phone-e164" },
  fax: { category: "contact", kind: "phone-e164" },
  email: { category: "contact", kind: "email" },
  url: { category: "contact", kind: "url" },
  weixin: { category: "contact", kind: "handle" },
  qq: { category: "contact", kind: "handle" },
  social_handle: { category: "contact", kind: "handle" },
  address_label: { category: "location", kind: "" },
  org_suffix: { category: "org", kind: "" },
  org_law_firm: { category: "org", kind: "" },
  org_accounting: { category: "org", kind: "" },
  org_insurance: { category: "org", kind: "" },
  org_securities: { category: "org", kind: "" },
  org_bank: { category: "org", kind: "" },
  org_medical: { category: "org", kind: "" },
  org_school: { category: "org", kind: "" },
  org_rep: { category: "person", kind: "" },
};
