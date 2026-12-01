// In-process DSH service (ticket 24, 旧仓融合): the same service shape the
// dsh-bundle exposes (createAnonymizerService: status/scrub/rehydrate with
// mapHandle containment), backed DIRECTLY by this engine — no Python
// subprocess, no CLI spawn. The old-repo face contract is preserved so the
// bundle, probe-b10 and every downstream consumer keep working unchanged:
//   - old vault-engine tokens (EMAIL_1/PHONE_1/P-n1/...) via the VaultMap port
//   - map files in the old *.map.json schema, written ONLY inside the vault
//     directory (安全边界 #2: the mapping never leaves the anonymizer side)
//   - markdown risk report per the old report.py layout at <jobId>.report.md
//   - exit-code contract: scrub 0 (the old --no-llm path: every requested
//     layer ran) / rehydrate 0 or 6 (6 = tokens left unrestored)
//
// Production delivery requires the full detector and independent verification.
// An incomplete run never returns a successful result containing the draft.

import { resolve, sep } from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import { createEngine, assessDelivery, type Engine } from "../engine.ts";
import { verifyDelivery } from "../verify/verify.ts";
import { applyReplacements } from "../writeback/text.ts";
import { CATEGORY_LABELS, VaultMap, type Category, type Policy } from "./vaultmap.ts";
import { ReviewArchive, reviewEventsPath } from "../review/archive.ts";

export const DSH_SERVICE_NOTICE =
  "本地规则与NER识别；必须通过完整交付检查，需要复核的材料完成复核前不交付。";

/** map handle closure: <jobId>.map.json (the old bundle contract). */
const MAP_HANDLE_RE = /^[A-Za-z0-9_-]+\.map\.json$/;

export class DshServiceError extends Error {
  readonly anonymizerStatus: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "DshServiceError";
    this.anonymizerStatus = status;
  }
}

// Engine rule-class key → old vault category/kind (token prefix face).
const CATEGORY_OF_TYPE: Record<string, { category: Category; kind: string }> = {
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

export interface DshServiceConfig {
  /** Vault directory: the ONLY place map/report files may land. */
  vaultDir: string;
  /** Old scrub policy (default balanced — the old CLI default). */
  policy?: Policy;
  /** Old --allow-degraded switch (kept for contract parity; this face never
   *  degrades: the rules layer always runs). */
  allowDegraded?: boolean;
  /** Text length cap (the old bundle guard). */
  maxChars?: number;
}

export interface DshScrubResult {
  status: "done";
  jobId: string;
  mapHandle: string;
  reportHandle: string;
  exitCode: 0;
  sanitizedText: string;
  notice: string;
}

export interface DshRehydrateResult {
  status: "done" | "partial";
  exitCode: 0 | 6;
  restoredText: string;
  /** Present when tokens survived the restore (mapping incomplete). */
  error?: string;
}

export interface DshService {
  status(): {
    configured: true;
    engine: "local";
    policy: Policy;
    notice: string;
  };
  scrub(input: { text?: unknown }): Promise<DshScrubResult>;
  rehydrate(input: { text?: unknown; mapHandle?: unknown }): Promise<DshRehydrateResult>;
}

function nowJobId(): string {
  return `dsh-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** map handle → vault-contained path (containment: resolved path must stay
 *  inside the vault dir; the mapping never leaves the anonymizer side). */
function mapPathInVault(vaultDir: string, handle: unknown): string {
  if (typeof handle !== "string" || !MAP_HANDLE_RE.test(handle)) {
    throw new DshServiceError(
      `mapHandle 形如 <jobId>.map.json（闭集），收到: ${JSON.stringify(handle ?? null)}`,
    );
  }
  const full = resolve(vaultDir, handle);
  const root = resolve(vaultDir);
  const rootWithSep = root.endsWith(sep) ? root : root + sep;
  if (!full.startsWith(rootWithSep)) {
    throw new DshServiceError("mapHandle 越界（vault 目录 containment）");
  }
  return full;
}

function requireText(input: { text?: unknown }): string {
  if (typeof input?.text !== "string" || input.text.length === 0) {
    throw new DshServiceError("text 必须是非空字符串");
  }
  return input.text;
}

/** The old report.py markdown, recomputed from the token map. */
function renderReportMarkdown(
  vault: VaultMap,
  spanTotal: number,
  policy: Policy,
): string {
  const lines: string[] = ["# vault-engine 脱敏报告", ""];
  lines.push(
    "## ⚠️ 告警",
    "- regex-only 模式：未启用模型语义检测，仅覆盖结构化 PII，"
      + "人名/机构/地点等需模型才能识别的项可能残留。",
    "",
  );
  lines.push(
    "## 概况",
    `- 力度 policy：\`${policy}\``,
    "- 检测模型：`legal-cn-anonymizer` / `rules-canon-v1`",
    `- 假名化实体：**${vault.tokenCount}** 个（其中人物 ${vault.personTotal} 个），`
      + `全文替换 ${vault.occurrenceTotal} 处`,
    `- 检测来源：正则命中 ${spanTotal} 项，模型命中 0 项`,
    "",
    "## 分类统计",
  );
  const counts = vault.categoryCounts();
  const keys = Object.keys(counts).sort((a, b) => counts[b] - counts[a] || a.localeCompare(b));
  if (keys.length === 0) {
    lines.push("-（无）");
  } else {
    for (const key of keys) {
      lines.push(`- ${CATEGORY_LABELS[key as Category] ?? key}：${counts[key]}`);
    }
  }
  lines.push(
    "",
    "## 残留风险复审（critic）",
    "- 未运行（regex-only 模式）。",
    "",
    "## 说明（务必阅读）",
    "- 模型检测属**尽力而为**，非身份不可识别的数学保证；越罕见的语境组合越可能反推。",
    "- 反向映射表（`*.map.json`）就是身份本身，**只存本地、严禁出云、勿入库提交**。",
    "",
  );
  return lines.join("\n");
}

export function createLocalAnonymizerService(config: DshServiceConfig): DshService {
  const vaultDir = resolve(String(config?.vaultDir ?? "").trim());
  if (vaultDir.length === 0) {
    throw new DshServiceError("vaultDir 未配置", 503);
  }
  mkdirSync(vaultDir, { recursive: true });
  const policy = config.policy ?? "balanced";
  const maxChars = config.maxChars ?? 200_000;
  return {
    status() {
      return { configured: true, engine: "local", policy, notice: DSH_SERVICE_NOTICE };
    },

    async scrub(input): Promise<DshScrubResult> {
      const text = requireText(input);
      if (text.length > maxChars) {
        throw new DshServiceError(`文本超过 ${maxChars} 字符上限，请分段`);
      }
      const engine = createEngine({ mode: "alias" });
      let result: Awaited<ReturnType<Engine["scrubText"]>>;
      try { result = await engine.scrubText(text); }
      finally { await engine.dispose(); }
      const detection = { spans: result.receipt.spans.map(span => ({ ...span, track: span.action === "keep" ? "keep" : "code" })) };
      const vault = new VaultMap(policy);
      const redactable = detection.spans
        .filter((span) => span.track !== "keep")
        .map((span) => ({
          surface: text.slice(span.start, span.end),
          ...(CATEGORY_OF_TYPE[span.type] ?? { category: "other" as Category, kind: "" }),
        }));
      const pairs = vault.assign(redactable);
      const spans = result.receipt.spans.map(span => ({ ...span,
        action: span.action === "keep" ? "keep" as const : "code" as const,
        code: span.action === "keep" ? undefined : pairs[text.slice(span.start, span.end)],
      }));
      const sanitized = applyReplacements(text, spans.map(span => ({ ...span,
        replacement: span.action === "keep" ? text.slice(span.start, span.end) : span.code!,
      })));
      const verify = verifyDelivery({ inputText: text, outputText: sanitized, spans, ledger: result.ledger });
      const decision = assessDelivery({ ...result.receipt, spans, verify });
      if (decision.status !== "ready") {
        throw new DshServiceError(`delivery_${decision.status}: ${decision.reasons.join(",")}`, 503);
      }
      vault.countHits(sanitized);

      const jobId = nowJobId();
      const mapHandle = `${jobId}.map.json`;
      const reportHandle = `${jobId}.report.md`;
      const archive = ReviewArchive.loadOrCreate(reviewEventsPath(vaultDir, jobId), jobId);
      for (const span of detection.spans) {
        archive.append("confirm", { start: span.start, end: span.end, type: span.type },
          { disposition: span.track === "keep" ? "keep" : "replace", source: "dsh_rules", humanReviewed: false }, "engine");
      }
      archive.append("apply", undefined, { spans: detection.spans.length, source: "pii_scrub_text" }, "engine");
      archive.save();
      vault.save(resolve(vaultDir, mapHandle)); // mapping: vault dir only
      writeFileSync(
        resolve(vaultDir, reportHandle),
        renderReportMarkdown(vault, redactable.length, policy),
        "utf8",
      );
      return {
        status: "done",
        jobId,
        mapHandle,
        reportHandle,
        exitCode: 0,
        sanitizedText: sanitized,
        notice: DSH_SERVICE_NOTICE,
      };
    },

    async rehydrate(input): Promise<DshRehydrateResult> {
      const text = requireText(input);
      const mapPath = mapPathInVault(vaultDir, input?.mapHandle);
      let vault: VaultMap;
      try {
        vault = VaultMap.load(mapPath);
      } catch {
        throw new DshServiceError("映射文件不可读（mapHandle 不存在或损坏）", 404);
      }
      let restored: string;
      // Old rehydrate contract: structured replies are rehydrated in place.
      let structured: unknown;
      let isStructured = false;
      try {
        structured = JSON.parse(text) as unknown;
        isStructured = typeof structured === "object" || Array.isArray(structured);
      } catch {
        isStructured = false;
      }
      const rehydrateValue = (value: unknown): unknown => {
        if (typeof value === "string") return vault.rehydrateText(value);
        if (Array.isArray(value)) return value.map(rehydrateValue);
        if (typeof value === "object" && value !== null) {
          return Object.fromEntries(
            Object.entries(value as Record<string, unknown>).map(([key, item]) => [
              key,
              rehydrateValue(item),
            ]),
          );
        }
        return value;
      };
      if (isStructured) {
        restored = JSON.stringify(rehydrateValue(structured), null, 2);
      } else {
        restored = vault.rehydrateText(text);
      }
      const leftover = vault.leftoverTokens(restored);
      const partial = leftover.length > 0;
      return {
        status: partial ? "partial" : "done",
        exitCode: partial ? 6 : 0,
        restoredText: restored,
        ...(partial ? { error: "存在未回填假名（映射不完整）" } : {}),
      };
    },
  };
}
