// Local host boundary. Accepts plain JSON from final request assembly.
// This module does not send anything, grant file access or sign user decisions.
import { randomBytes } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { findProtectedLiterals, literalKey } from "./rules/literals.ts";
import { remainingLiterals, verificationKey } from "./verify/literals.ts";
import { verifyUtilityConservation } from "./verify/facts.ts";
import { approvalPath } from "./review/approval.ts";
import { plain, uuid } from "./review/edition.ts";
import { editionStore, decode } from "./review/edition-store.ts";

export interface OutboundRequest {
  channel: string;
  request: unknown;
  signal?: AbortSignal;
}
export interface OutboundScope {
  matter: string;
  version: string;
  recipient: string;
  task: string;
  rules: string;
  threadId: string;
  /** Must check the active matter, endpoint/model, task, revision and revocation.
   * A session lives only in the trusted host process. Never populate this policy
   * with a request, a model response or model-supplied settings. */
  isCurrent: () => boolean;
  required: readonly string[];
  tools?: readonly { tool: string; field: string; value: string }[];
  constants?: readonly string[]; // exact, authored protocol & template literals
  reviewed?: readonly { original: string; copy: string }[];
  images?: readonly { original: Uint8Array; copy: Uint8Array }[];
}
const protocol = new Set(
  "role system developer user assistant tool toolResult toolCall toolUse stop text image image_url input_text input_image output_text function object string number integer boolean array null json_schema web_search web_search_call.action.sources image/png image/jpeg openai-completions openai-responses anthropic-messages google-generative-ai openai-codex-responses juscite-pi auto required none".split(
    " ",
  ),
);
const fields = new Set(
  "context messages sessionId responseSchema role content data text toolsAdded tools type name description parameters properties path required additionalProperties strict schema timestamp id arguments toolName toolCallId stopReason usage input output totalTokens cacheRead cacheWrite model provider api isError mimeType image_url url tool_calls tool_call_id function stream stream_options include_usage store max_completion_tokens max_tokens max_output_tokens response_format json_schema prompt_cache_key include questions instructions choices value query documents top_n temperature tool_choice input_schema items enum additionalProperties format title default anyOf oneOf minItems maxItems parallel_tool_calls reasoning effort summary metadata headers user".split(
    " ",
  ),
);
const aliases = new Set(["id", "sessionId", "toolCallId", "tool_call_id", "prompt_cache_key"]);
const numbers = new Set([
  "max_completion_tokens",
  "max_tokens",
  "max_output_tokens",
  "top_n",
  "temperature",
  "minItems",
  "maxItems",
]);
const channels = new Set(["pi", "pi-payload", "decision", "rerank", "vision"]);
const omit = new Set([
  "headers",
  "metadata",
  "user",
  "baggage",
  "tracestate",
  "traceparent",
  "stack",
  "telemetry",
  "usage",
  "identity",
]);
const token = () => randomBytes(16).toString("hex");
const stop = (reason: string): never => {
  throw new Error("outbound_" + reason);
};

// Closed language of case-independent operations. Never admit a substring,
// suffix, path or arbitrary named entity merely because a verb matched.
const instruction =
  /^(?:继续|(?:请)?(?:按(?:日期|时间顺序)(?:梳理|排列|列成表格)|(?:把(?:上一条|这段|上文))?(?:压缩到(?:[一二三五十百]{1,4}|[1-9]\d{0,2})字|改成(?:表格|正式的律师函)|列成表格)|(?:付款|签订|交付)日期是哪天|只列(?:违约责任|付款条款|争议焦点)|给出对应页码|比较两版(?:付款|违约|管辖)条款|从(?:被告|原告)的角度改写|列出还缺哪些证据|总结(?:上文|要点)|重新生成|再简短一点|翻译成(?:中文|英文)))[。？?！!]?$/u;
function cleanFacts(original: string, copy: string, terms: string[]) {
  if (remainingLiterals(copy, terms)) stop("required_remaining");
  if (
    /(?:1[3-9]\d{9}|[\w.+-]+@[\w.-]+\.\w+|[A-Za-z]:[\\/]|(?:file|https?):\/\/|\/(?:Users|home|tmp|workspace)\/|(?:cookie|bearer|authorization)\s*[:= ]|\d{17}[\dXx])/i.test(
      literalKey(copy),
    )
  )
    stop("sensitive_remaining");
  if (verifyUtilityConservation(original, copy).utility !== "pass") stop("fact_changed");
}

// Reopen only an image that is actually requested, once per immutable pair.
// Keep the exact signed bytes. Reject trailing bytes, text/EXIF, non-opaque
// pixels and copies whose only change was removal of a file property.
async function checkPixels(src: string, dst: string) {
  try {
    const { default: sharp } = await import("sharp");
    const png = Buffer.from(dst, "base64");
    let end = false;
    for (let at = 8; at < png.length;) {
      const type = png.toString("latin1", at + 4, at + 8);
      at += 12 + png.readUInt32BE(at);
      if (!["IHDR", "sBIT", "sRGB", "pHYs", "IDAT", "IEND"].includes(type)) stop("image_properties");
      if (type === "IEND") {
        end = at === png.length;
        break;
      }
    }
    if (!end) stop("image_trailing");
    const reopen = (buf: Buffer) =>
      sharp(buf, { limitInputPixels: 32_000_000, failOn: "warning" })
        .autoOrient()
        .toColourspace("srgb")
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
    const output = await reopen(png);
    for (let i = 3; i < output.data.length; i += 4) if (output.data[i] !== 255) stop("image_alpha");
    const input = await reopen(Buffer.from(src, "base64"));
    if (
      input.info.width !== output.info.width ||
      input.info.height !== output.info.height ||
      input.data.equals(output.data)
    )
      stop("image_pixels");
  } catch {
    return stop("image_pixels");
  }
}

export function createOutboundSession(scope: OutboundScope) {
  const { matter, version, recipient, task, rules, threadId, isCurrent } = scope;
  if (
    ![matter, version, recipient, task, rules, threadId].every(
      (s) => typeof s === "string" && s.trim().length,
    ) ||
    typeof isCurrent !== "function"
  )
    stop("missing_scope");
  const known = new Map<string, string>(),
    reverse = new Map<string, string>(),
    ids = new Map<string, string>();
  const paths = new Map<string, string>();
  const approved = new Map<string, string>(),
    safe = new Set<string>(),
    pictures = new Map<string, { bytes: string; check: () => Promise<void> }>();
  const folded = new Map<string, string | null>();
  const ambiguous = new Set<string>();
  const constants = new Set(scope.constants);
  const terms = [...new Set([...scope.required, threadId, ...(scope.tools ?? []).map((t) => t.value)])].filter(
    (s) => literalKey(s),
  );
  // These belong to this recipient, task and version only. A required
  // literal crossing any join can use at most length-1 units on either side.
  const keys = [...new Set(terms.map(verificationKey))].filter(Boolean);
  const edge = keys.reduce((max, key) => Math.max(max, key.length - 1), 0);
  const edges = new Map<string, { first: string; last: string }>();
  const checkedFields = new Set<string>();
  const residual = (text: string) => keys.some(key => text.includes(key));
  // Only remove layout gaps inside explicitly protected Chinese company
  // names. Spaces in the rest of the question (including numbers) matter.
  const companies = scope.required.map(literalKey).filter(k =>
    /^[\p{Script=Han}]{2,}(?:有限公司|合伙企业|律师事务所)$/u.test(k) && k !== literalKey(threadId) &&
    !scope.tools?.some(t => literalKey(t.value) === k));
  function companyLayout(text: string) {
    const trimmed = text.trimEnd();
    const hits = findProtectedLiterals(trimmed, companies);
    if (hits.length !== 1) return;
    const { start, end } = hits[0]!;
    const name = literalKey(trimmed.slice(start, end));
    if (!companies.includes(name)) return;
    const before = trimmed.slice(0, start);
    return { key: before + name + trimmed.slice(end), name, before, after: text.slice(end) };
  }
  let revoked = false;
  function revoke() {
    revoked = true;
    for (const m of [known, reverse, approved, folded, ambiguous, safe, pictures, paths, ids, constants, edges, checkedFields]) m.clear();
    companies.length = 0;
    keys.length = 0;
    terms.length = 0;
  }
  function current() {
    if (!revoked) {
      try {
        if (isCurrent() === true) return;
      } catch {}
      revoke();
    }
    stop("stale");
  }
  current();
  for (const item of scope.tools ?? []) {
    if (!item.tool || !item.field || !item.value) stop("invalid_tool");
    const ref = "file_" + token();
    const key = literalKey(item.value);
    if (known.has(key)) stop("ambiguous_tool");
    known.set(key, ref);
    paths.set(item.value, ref);
    reverse.set(JSON.stringify([item.tool, item.field, ref]), item.value);
    constants.add(item.tool);
    constants.add(item.field);
  }
  for (const t of terms) {
    const k = literalKey(t);
    if (!known.has(k)) known.set(k, "〔对象" + token().slice(0, 16) + "〕");
  }
  function redact(text: string) {
    let at = 0,
      out = "";
    for (const hit of findProtectedLiterals(text, terms)) {
      const name = literalKey(text.slice(hit.start, hit.end));
      if (ambiguous.has(name)) stop("review_new_text");
      out += text.slice(at, hit.start) + (known.get(name) ?? "〔已遮盖〕");
      at = hit.end;
    }
    return out + text.slice(at);
  }
  function admit(original: string, candidate: string) {
    const value = redact(candidate);
    cleanFacts(original, value, terms);
    if (approved.has(original) && approved.get(original) !== value) stop("ambiguous_copy");
    // cleanFacts checked the entire immutable copy, including its middle.
    // Fold before slicing: a name can contain arbitrary runs of separators.
    if (value.length > 2 * edge) {
      const folded = verificationKey(value);
      if (folded.length > 2 * edge) {
        edges.set(value, { first: folded.slice(0, edge), last: folded.slice(folded.length - edge) });
      }
    }
    approved.set(original, value);
    safe.add(value);
  }
  for (const { original, copy } of scope.reviewed ?? []) admit(original, copy);
  // Reuse only an unambiguous, single role substitution. Do not infer
  // identity from an edited summary, multiple changes or a partial match.
  const roles = new Map<string, string>(), owners = new Map<string, string>();
  for (const [original, copy] of approved) {
    if (!companies.length) break;
    const layout = companyLayout(original);
    if (!layout) continue;
    const { key, name, before, after } = layout;
    folded.set(key, !folded.has(key) || folded.get(key) === copy ? copy : null);
    if (!copy.startsWith(before) || !copy.endsWith(after) || before.length + after.length >= copy.length) continue;
    const alias = copy.slice(before.length, copy.length - after.length);
    if (!/^(?:(?:原告|被告|承租方|出租方|企业|公司|机构|委托人|申请人|被申请人)[甲乙丙丁戊己庚辛壬癸]|<[\p{Script=Han}]{1,10}·[A-Za-z0-9_-]{6,32}>)$/u.test(alias)) continue;
    if (roles.has(name) && roles.get(name) !== alias) ambiguous.add(name);
    const previous = owners.get(alias);
    if (previous && previous !== name) { ambiguous.add(previous); ambiguous.add(name); }
    owners.set(alias, name);
    roles.set(name, alias);
    known.set(name, alias);
  }
  for (const value of constants) admit(value, value);
  for (const { original, copy } of scope.images ?? []) {
    const src = Buffer.from(original).toString("base64"),
      dst = Buffer.from(copy).toString("base64");
    if (!src || src === dst || !dst.startsWith("iVBORw0KGgo") || pictures.has(src)) stop("image_mismatch");
    let checked: Promise<void> | undefined;
    const item = { bytes: dst, check: () => (checked ??= checkPixels(src, dst)) };
    pictures.set(src, item);
    pictures.set(dst, item);
  }
  function resolveTool(input: { threadId: string; tool: string; args: Record<string, unknown> }) {
    current();
    if (input.threadId !== threadId || !Object.keys(input.args).length) stop("tool_scope");
    const result: Record<string, string> = Object.create(null);
    for (const [field, alias] of Object.entries(input.args)) {
      const value = typeof alias === "string" && reverse.get(JSON.stringify([input.tool, field, alias]));
      if (!value) return stop("tool_reference");
      result[field] = value;
    }
    return result;
  }
  async function prepareOutbound({ channel, request, signal }: OutboundRequest): Promise<unknown> {
    signal?.throwIfAborted();
    current();
    if (!channels.has(channel) || !request || typeof request !== "object" || Array.isArray(request))
      stop("channel");
    let joined = "";
    function append(output: string) {
      const ends = edges.get(output);
      if (ends) {
        if (residual(joined + ends.first)) stop("joined_residual");
        joined = ends.last;
      } else {
        joined += verificationKey(output);
      }
    }
    const verifyImages = new Set<() => Promise<void>>();
    function walk(value: unknown, key: string, depth: number): unknown {
      if (depth > 48) stop("shape");
      if (value === null || typeof value === "boolean") return value;
      if (key === "timestamp" && typeof value === "number") return 0;
      if (typeof value === "number" && Number.isFinite(value) && numbers.has(key)) return value;
      if (Array.isArray(value)) return value.map((v) => walk(v, key, depth + 1));
      if (value && typeof value === "object") {
        const out: Record<string, unknown> = Object.create(null);
        for (const [field, item] of Object.entries(value)) {
          if (omit.has(field)) continue;
          if (!checkedFields.has(field)) {
            if (
              (!fields.has(field) && !constants.has(field)) ||
              residual(verificationKey(field)) ||
              ["__proto__", "prototype", "constructor"].includes(field)
            )
              stop("unknown_field");
            checkedFields.add(field);
          }
          out[field] = walk(item, field, depth + 1);
        }
        if (out.type === "image" && out.data) out.mimeType = "image/png";
        return out;
      }
      if (typeof value !== "string") return stop("unreviewed_value");
      if (aliases.has(key)) {
        if (!value) stop("invalid_id");
        const domain = key === "sessionId" || key === "prompt_cache_key" ? "thread:" : "call:";
        if (ids.has(domain + value)) return ids.get(domain + value);
        const alias = "ref_" + token();
        ids.set(domain + value, alias);
        ids.set(domain + alias, alias);
        return alias;
      }
      if (key === "arguments") {
        let args: unknown;
        try {
          args = JSON.parse(value);
        } catch {
          return stop("tool_arguments");
        }
        return JSON.stringify(walk(args, key, depth + 1));
      }
      if (key === "data" || key === "url" || key === "image_url") {
        const raw =
          key === "data" ? value : value.match(/^data:image\/(?:png|jpeg);base64,([a-zA-Z0-9+/=]+)$/)?.[1];
        const image = raw && pictures.get(raw);
        if (!image) return stop("image_review");
        verifyImages.add(image.check);
        return key === "data" ? image.bytes : "data:image/png;base64," + image.bytes;
      }
      const mapped = key === "path" ? paths.get(value) : undefined;
      if (key === "path" && !mapped && !safe.has(value)) stop("tool_reference");
      let output = mapped ?? approved.get(value);
      if (output === undefined && folded.size && !safe.has(value) && !protocol.has(value) &&
          ["text", "content", "input", "query", "documents"].includes(key)) {
        const layout = companyLayout(value);
        const reviewed = layout && folded.get(layout.key);
        if (reviewed === null) return stop("review_new_text");
        if (reviewed !== undefined) {
          cleanFacts(value, reviewed, terms);
          output = reviewed;
        }
      }
      if (output === undefined) {
        if (!value || safe.has(value) || protocol.has(value)) output = value;
        else if (instruction.test(value.trim()) || known.has(literalKey(value))) output = redact(value);
        else {
          const hits = findProtectedLiterals(value, terms);
          if (hits.length !== 1) return stop("review_new_text");
          const { start, end } = hits[0]!;
          const form = literalKey(value.slice(0, start) + "□" + value.slice(end));
          if (
            !/^(?:这笔款是付给□的|按时间顺序列成表格,抬头写□|列出□的(?:付款|交付|违约)记录|查看□)[。?？]?$/.test(
              form,
            )
          )
            return stop("review_new_text");
          output = redact(value);
        }
        if (!protocol.has(value) && !safe.has(value)) cleanFacts(value, output, terms);
        if (output !== value) safe.add(output);
      }
      if (mapped) safe.add(mapped);
      if (
        !protocol.has(output) ||
        ["content", "text", "description", "instructions", "value", "input", "query", "documents"].includes(key)
      )
        append(output);
      return output;
    }
    const copy = walk(request, "", 0);
    // Recheck joins, including terms split between an argument and a tool result.
    if (residual(joined)) stop("joined_residual");
    for (const check of verifyImages) {
      signal?.throwIfAborted();
      await check();
    }
    signal?.throwIfAborted();
    current();
    return copy;
  }
  // The host may supply fewer routing fields for a background job. Compare
  // every identity it does have without exposing private scope values.
  function matchesRoute(route: {
    recipient: string; threadId?: string; matter?: string; version?: string; task?: string;
  }) {
    return !revoked && route.recipient === recipient &&
      (route.threadId === undefined || route.threadId === threadId) &&
      (route.matter === undefined || route.matter === matter) &&
      (route.version === undefined || route.version === version) &&
      (route.task === undefined || route.task === task);
  }
  return { prepareOutbound, resolveTool, revoke, matchesRoute };
}

// Studio bridge for active, signed text and PNG copies. The local record binds
// original, output, rules and audience. Provider, purpose and active source
// generation still have to be authorized by Juscite at the moment of sending.
export function createStudioOutboundSession(
  vaultRoot: string,
  editionId: string,
  scope: Omit<OutboundScope, "version" | "reviewed" | "images">,
) {
  if (!uuid.test(editionId)) stop("edition");
  const store = editionStore(vaultRoot);
  const job = store.load().get(editionId);
  if (!job || job.legacy || job.archivedId || job.retired || job.hidden || job.recipient !== "AI")
    return stop("edition");
  const text = plain.has(job.ext);
  if (!text && ![".jpg", ".jpeg", ".png"].includes(job.ext)) return stop("unsupported_edition");
  const { input, output } = store.verified(job);
  const original = text ? decode(input) : input;
  const copy = text ? new TextDecoder("utf8", { fatal: true, ignoreBOM: true }).decode(output) : output;
  const paths = [
    store.checked(job.id, "item.json"),
    store.source(job),
    store.result(job),
    approvalPath(vaultRoot, job.id, original, copy),
  ];
  const stamp = () =>
    paths
      .map((p) => {
        const s = statSync(p, { bigint: true });
        return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join("/");
      })
      .join("|");
  const initial = stamp();
  return createOutboundSession({
    ...scope,
    version: job.id,
    required: [...scope.required, ...job.terms],
    reviewed: typeof original === "string" && typeof copy === "string" ? [{ original, copy }] : [],
    images: typeof original !== "string" && typeof copy !== "string" ? [{ original, copy }] : [],
    isCurrent: () =>
      scope.isCurrent() === true &&
      !existsSync(store.checked(job.id, "hidden")) &&
      !existsSync(store.checked(job.id, "retired")) &&
      stamp() === initial,
  });
}
