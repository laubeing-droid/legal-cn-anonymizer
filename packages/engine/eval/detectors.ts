// Detector adapters for the TS v42 ruler (ticket 7b).
//
// 1. Legacy stack (`cnrules`): a 1:1 port of the old repo's deterministic
//    cn-rules recognizer + overlap resolution, the exact stack the Python
//    ruler measures. This is the对拍 basis: both rulers must produce identical
//    numbers over the frozen dataset with this stack.
// 2. Engine stack (`engine`): the deployed TypeScript engine (merged-canon
//    rules + ner-cn-v3 model, station-3 minimal merge) — the v42 baseline
//    record. NER=猫模直顶已裁: numbers are a baseline record, not a model
//    selection decision.
//
// Synthetic dataset only; no real case material ever enters this module.

import { createEngine, type Engine } from "../src/engine.ts";
import type { DetectionStack, PredSpan, ScoredCategory } from "./ruler.ts";
import { SCORED } from "./ruler.ts";

// ---------------------------------------------------------------------------
// 1. Legacy deterministic recognizer (1:1 port of the old repo cn_rules)
// ---------------------------------------------------------------------------

export type LegacySeverity = "critical" | "high" | "normal";

export interface LegacyDetection {
  surface: string;
  entityType: string;
  start: number;
  end: number;
  severity: LegacySeverity;
  ruleId: string;
}

// --- checksums (ported verbatim; pinned in test against Python outputs) ------

const ID_WEIGHTS = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
const ID_CODES = "10X98765432";

export function idCardChecksumValid(value: string): boolean {
  if (value.length !== 18) return false;
  let total = 0;
  for (let i = 0; i < 17; i += 1) total += Number(value[i]) * ID_WEIGHTS[i]!;
  return ID_CODES[total % 11] === value[17]!.toUpperCase();
}

const USCC_CHARS = "0123456789ABCDEFGHJKLMNPQRTUWXY";
const USCC_WEIGHTS = [1, 3, 9, 27, 19, 26, 16, 17, 20, 29, 25, 13, 8, 24, 10, 30, 28];

export function usccChecksumValid(value: string): boolean {
  if (value.length !== 18) return false;
  let total = 0;
  for (let i = 0; i < 17; i += 1) {
    const idx = USCC_CHARS.indexOf(value[i]!);
    if (idx < 0) return false;
    total += idx * USCC_WEIGHTS[i]!;
  }
  return USCC_CHARS[(31 - (total % 31)) % 31] === value[17];
}

export function luhnValid(value: string): boolean {
  if (!/^\d+$/.test(value)) return false;
  const digits = [...value].map(Number);
  const parity = digits.length % 2;
  let checksum = 0;
  for (let i = 0; i < digits.length; i += 1) {
    let d = digits[i]!;
    if (i % 2 === parity) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    checksum += d;
  }
  return checksum % 10 === 0;
}

export function ipv4OctetsValid(value: string): boolean {
  return value.split(".").every((p) => {
    const n = Number(p);
    return Number.isInteger(n) && n >= 0 && n <= 255;
  });
}

// --- rule table (patterns carried over verbatim; checksums re-validated) -----

interface LegacyRule {
  ruleId: string;
  re: RegExp;
  entityType: string;
  severity: LegacySeverity;
  checksum?: (value: string) => boolean;
  context?: RegExp;
}

// Guide-word context window: characters before/after the match (Python used
// the same 24-character window; dataset text is BMP-only so offsets agree).
const CONTEXT_WINDOW = 24;

const LEGACY_RULES: LegacyRule[] = [
  {
    ruleId: "cn.id.18",
    re: new RegExp(String.raw`[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[0-9Xx]`, "g"),
    entityType: "IDENTIFIER:id_card",
    severity: "critical",
    checksum: idCardChecksumValid,
  },
  {
    ruleId: "cn.phone.mobile",
    re: new RegExp(String.raw`(?<!\d)1[3-9]\d{9}(?!\d)`, "g"),
    entityType: "IDENTIFIER:phone",
    severity: "critical",
  },
  {
    ruleId: "cn.phone.landline",
    re: new RegExp(String.raw`(?<!\d)0\d{2,3}-\d{7,8}(?!\d)`, "g"),
    entityType: "IDENTIFIER:phone",
    severity: "critical",
  },
  {
    ruleId: "cn.email",
    re: new RegExp(String.raw`[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}`, "g"),
    entityType: "IDENTIFIER:email",
    severity: "critical",
  },
  {
    ruleId: "cn.credit.uscc",
    re: new RegExp(String.raw`[0-9A-HJ-NPQRTUWXY]{2}\d{6}[0-9A-HJ-NPQRTUWXY]{10}`, "g"),
    entityType: "IDENTIFIER:credit_code",
    severity: "critical",
    checksum: usccChecksumValid,
  },
  {
    ruleId: "cn.bank.card",
    re: new RegExp(String.raw`(?<!\d)\d{16,19}(?!\d)`, "g"),
    entityType: "IDENTIFIER:bank_account",
    severity: "critical",
    checksum: luhnValid,
    context: new RegExp(String.raw`(?:银行卡|卡号|账号|账户|储蓄卡|借记卡|信用卡)`),
  },
  {
    ruleId: "cn.weixin",
    re: new RegExp(String.raw`(?:微信号|微信)\s*[:：]\s*[A-Za-z][-_A-Za-z0-9]{5,19}`, "g"),
    entityType: "IDENTIFIER:weixin",
    severity: "critical",
  },
  {
    ruleId: "cn.plate",
    re: new RegExp(
      String.raw`[京津沪渝冀豫云辽黑湘皖鲁新苏浙赣鄂桂甘晋蒙陕吉闽贵粤青藏川宁琼使领][A-HJ-NP-Z][A-HJ-NP-Z0-9]{4,5}[A-HJ-NP-Z0-9挂学警港澳]`,
      "g",
    ),
    entityType: "IDENTIFIER:plate",
    severity: "high",
  },
  {
    ruleId: "cn.case.number",
    re: new RegExp(String.raw`[\u4e00-\u9fa5]{0,12}[（〔\[]\d{4}[）〕\]][\u4e00-\u9fa5\d初终再字第]{1,14}号`, "g"),
    entityType: "IDENTIFIER:case_number",
    severity: "high",
  },
  {
    ruleId: "cn.url",
    re: new RegExp(String.raw`https?://[^\s，。；、）)"]+`, "g"),
    entityType: "IDENTIFIER:url",
    severity: "high",
  },
  {
    ruleId: "cn.ip.v4",
    re: new RegExp(String.raw`(?<!\d)(?:\d{1,3}\.){3}\d{1,3}(?!\d)`, "g"),
    entityType: "IDENTIFIER:ip",
    severity: "high",
    checksum: ipv4OctetsValid,
  },
  // classification only: money and legal event dates are NEVER scored
  // predictions (the frozen ruler maps them to a null category).
  {
    ruleId: "cn.money.classify",
    re: new RegExp(
      String.raw`(?:人民币|￥|¥)\s*[0-9][0-9,，]*(?:\.[0-9]+)?\s*(?:万元|亿元|元)|[0-9][0-9,，]*(?:\.[0-9]+)?\s*(?:万元|亿元|元整|元)|[零一二三四五六七八九十百千万亿]+元整`,
      "g",
    ),
    entityType: "MONEY",
    severity: "normal",
  },
  {
    ruleId: "cn.date.classify",
    re: new RegExp(String.raw`\d{4}\s*年\s*\d{1,2}\s*月\s*\d{1,2}\s*日`, "g"),
    entityType: "LEGAL_DATE",
    severity: "normal",
  },
];

/** Raw rule hits for one text, in rule order (concatenated, unresolved). */
export function legacyCnRulesDetect(text: string): LegacyDetection[] {
  const out: LegacyDetection[] = [];
  for (const rule of LEGACY_RULES) {
    rule.re.lastIndex = 0;
    for (let m = rule.re.exec(text); m !== null; m = rule.re.exec(text)) {
      const value = m[0];
      if (value.length === 0) {
        rule.re.lastIndex += 1; // zero-width guard (none of the rules can fire it)
        continue;
      }
      if (rule.checksum && !rule.checksum(value)) continue;
      if (rule.context) {
        const window = text.slice(
          Math.max(0, m.index - CONTEXT_WINDOW),
          Math.min(text.length, m.index + value.length + CONTEXT_WINDOW),
        );
        if (!rule.context.test(window)) continue;
      }
      out.push({
        surface: value,
        entityType: rule.entityType,
        start: m.index,
        end: m.index + value.length,
        severity: rule.severity,
        ruleId: rule.ruleId,
      });
    }
  }
  return out;
}

/** Deterministic overlap resolution: longest span wins, then higher severity,
 *  then earlier rule id, then earlier start (ported sort key). */
export function resolveOverlaps(detections: readonly LegacyDetection[]): LegacyDetection[] {
  const SEVERITY_RANK: Record<string, number> = { critical: 0, high: 1, normal: 2 };
  const ordered = [...detections].sort(
    (a, b) =>
      b.end - b.start - (a.end - a.start) ||
      (SEVERITY_RANK[a.severity] ?? 3) - (SEVERITY_RANK[b.severity] ?? 3) ||
      (a.ruleId < b.ruleId ? -1 : a.ruleId > b.ruleId ? 1 : 0) ||
      a.start - b.start,
  );
  const selected: LegacyDetection[] = [];
  for (const det of ordered) {
    if (selected.some((s) => det.start < s.end && s.start < det.end)) continue;
    selected.push(det);
  }
  return selected.sort((a, b) => a.start - b.start);
}

// --- frozen-ruler category mapping (detection_category port) -----------------

const ORG_TYPES = new Set([
  "LEGAL_PERSON",
  "UNINCORPORATED_ORG",
  "PUBLIC_AUTHORITY",
  "COURT",
  "LAW_FIRM",
  "PROJECT_DEPARTMENT",
]);
const CONTACT_KINDS = new Set(["phone", "email", "weixin", "url"]);
const ID_KINDS = new Set(["id_card", "bank_account", "credit_code", "case_number", "plate", "ip"]);

/** Mirror of the frozen ruler's detection_category: null = not a scored
 *  prediction (classify-only MONEY/LEGAL_DATE land here). */
export function detectionCategory(entityType: string): ScoredCategory | null {
  if (entityType === "PERSON") return "person";
  if (ORG_TYPES.has(entityType)) return "org";
  if (entityType === "LOCATION") return "location";
  if (entityType === "PROJECT") return "project";
  if (entityType.startsWith("IDENTIFIER:")) {
    const kind = entityType.slice("IDENTIFIER:".length);
    if (CONTACT_KINDS.has(kind)) return "contact";
    if (ID_KINDS.has(kind)) return "id";
  }
  return null;
}

export function legacyPredSpans(detections: readonly LegacyDetection[], scope: readonly ScoredCategory[]): PredSpan[] {
  const preds: PredSpan[] = [];
  for (const det of detections) {
    const category = detectionCategory(det.entityType);
    if (category !== null && scope.includes(category)) {
      preds.push({ category, start: det.start, end: det.end });
    }
  }
  return preds;
}

/** Legacy detector stack: concat rules + resolve overlaps (Engine.detect). */
export function createLegacyStack(): DetectionStack {
  return {
    detect: async (text: string) => legacyPredSpans(resolveOverlaps(legacyCnRulesDetect(text)), SCORED),
    stackDescriptor: () => [{ mechanism: "deterministic-regex", modelId: "cn-rules", modelVersion: "1.0" }],
    dispose: async () => {},
  };
}

// ---------------------------------------------------------------------------
// 2. Deployed TS engine stack (merged-canon rules + ner-cn-v3)
// ---------------------------------------------------------------------------

// Field-universe categories -> frozen scored buckets. Names/orgs/addresses
// come from the model (NER守 PER/ORG/address 三类); rule categories extend
// the contact/id buckets (same mapping as the ticket-2 contact/id scorer) and
// the org-nature groups mirror ORG_TYPES. Categories outside these sets are
// not scored predictions (null, like the frozen ruler's detection_category).
const ENGINE_ORG_TYPES = new Set([
  "org_suffix",
  "org_rep",
  "org_court",
  "org_procuratorate",
  "org_police",
  "org_public_authority",
  "org_notary",
  "org_arbitration",
  "org_appraisal",
  "org_law_firm",
  "org_accounting",
  "org_insurance",
  "org_securities",
  "org_bank",
  "org_medical",
  "org_school",
]);
const ENGINE_LOCATION_TYPES = new Set(["address_label"]);
const ENGINE_CONTACT_TYPES = new Set([
  "phone", "landline", "hotline", "phone_intl", "fax",
  "email", "url", "weixin", "qq", "social_handle",
]);
const ENGINE_ID_TYPES = new Set([
  "id_card", "passport", "hk_macau_permit", "other_cert", "hk_id", "ssn",
  "bank_account", "bank_card", "uscc", "invoice_no", "policy_no", "stock_code",
  "registration_no", "case_no", "case_no_en", "plate", "vin", "ip_v4", "ip_v6",
  "mac", "employee_no",
]);

export function engineCategoryBucket(type: string): ScoredCategory | null {
  if (type === "name") return "person";
  if (ENGINE_ORG_TYPES.has(type)) return "org";
  if (ENGINE_LOCATION_TYPES.has(type)) return "location";
  if (ENGINE_CONTACT_TYPES.has(type)) return "contact";
  if (ENGINE_ID_TYPES.has(type)) return "id";
  if (type === "project") return "project";
  return null; // keep-track facts excluded
}

export type NerReceiptInfo =
  | { available: true; modelSource: string; modelReleaseTag: string }
  | { available: false; reason: string };

export interface EngineStack extends DetectionStack {
  ner: NerReceiptInfo | null; // set after the first detect
}

export function createEngineStack(): EngineStack {
  const engine: Engine = createEngine({ ner: true });
  const stack: EngineStack = {
    ner: null,
    async detect(text: string): Promise<PredSpan[]> {
      const detection = await engine.detectText(text);
      if (stack.ner === null) {
        stack.ner = detection.ner.available
          ? {
              available: true,
              modelSource: detection.ner.modelSource,
              modelReleaseTag: detection.ner.modelReleaseTag,
            }
          : { available: false, reason: detection.ner.reason };
      }
      const preds: PredSpan[] = [];
      for (const span of detection.spans) {
        const category = engineCategoryBucket(span.type);
        if (category !== null && SCORED.includes(category)) {
          preds.push({ category, start: span.start, end: span.end });
        }
      }
      return preds;
    },
    stackDescriptor() {
      const modelRow =
        stack.ner !== null && stack.ner.available
          ? {
              mechanism: "onnxruntime-node-token-classification",
              modelId: "ner-cn-v3",
              modelVersion: stack.ner.modelReleaseTag,
            }
          : {
              mechanism: "onnxruntime-node-token-classification",
              modelId: "ner-cn-v3",
              modelVersion: "unavailable",
            };
      return [
        { mechanism: "deterministic-canon-rules", modelId: "cn-canon-v1", modelVersion: "1" },
        modelRow,
      ];
    },
    dispose: async () => {
      await engine.dispose();
    },
  };
  return stack;
}
