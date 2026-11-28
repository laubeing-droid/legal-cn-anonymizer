// DSH plugin face (ticket 25, 双形态定版): the npm package IS the plugin —
// 仓库/npm 拉取即是插件. The host (runtime/src/host/dsh) resolves this entry
// through exports["./dsh"] (priority over main), passes the channel gate
// (package.json dsh.channel — no declaration = named refusal, fail-closed),
// stages the tree, and calls apply(ctx, config). Same shape as the four-piece
// bundle: name + inject + apply(ctx, config) + ctx.tools.register(defineTool).
//
// This layer is the ONLY place that touches host-side pieces
// (@deepseek-ai/dsh-tools — provided by the host as a staged shim junction at
// mount; a plain npm consumer never imports it). Tool names stay the old
// contract names (pii_scrub_text / pii_rehydrate_text) so downstream faces
// keep working unchanged. The mapping never leaves the vault directory
// (安全边界 #2) and the honest rules-only notice travels with every result.

import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createLocalAnonymizerService, type DshService, type DshServiceConfig } from "./compat/dsh-service.ts";
import { PACKAGE_NAME, identityTriple } from "./identity.ts";

/** Stable Cordis plugin name (matches the patch row id). */
export const name = PACKAGE_NAME;

/** Juscite 宿主服务键闭集只收 tools（connection 面按需在 apply 内探测）。 */
export const inject = ["tools"];

/** Plugin status() face (ticket 25 版本漂移机制 #1): the identity triple,
 *  same source as the CLI --version face. */
export async function status(): Promise<{
  package: string;
  version: string;
  modelReleaseTag: string;
  channel: string;
}> {
  return identityTriple();
}

/** Map vault dir: config → env → the per-user default (same default as the
 *  four-piece bundle face). Created on demand; containment stays here. */
function resolveVaultDir(config: Record<string, unknown> | undefined): string {
  const configured = String(config?.vaultDir ?? process.env.JUSCITE_ANONYMIZER_VAULT ?? "").trim();
  const dir = configured.length > 0 ? configured : join(homedir(), ".legal-cn-anonymizer", "dsh-vault");
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** Same service contract as the bundle face (old token surface + map/report
 *  handles + honest notice), backed directly by this engine package. */
export function createService(config: Record<string, unknown> | undefined): DshService {
  const serviceConfig: DshServiceConfig = { vaultDir: resolveVaultDir(config) };
  const policy = config?.policy;
  if (typeof policy === "string" && policy.length > 0) {
    serviceConfig.policy = policy as DshServiceConfig["policy"];
  }
  return createLocalAnonymizerService(serviceConfig);
}

/** Host mount entry: register the two contract tools through ctx.tools.
 *  A tool registration failure surfaces as a named mount failure (fail-closed)
 *  — never a half-mounted plugin. */
export async function apply(
  ctx: { tools: { register: (definition: unknown) => unknown } },
  config: Record<string, unknown> | undefined,
): Promise<void> {
  // Host-side piece, lazy: present when mounted (the host stages the shim);
  // a direct non-host import that reaches apply() gets a named refusal.
  const dshTools = await import("@deepseek-ai/dsh-tools").catch((error: unknown) => {
    throw new Error(
      `dsh_tools_absent: @deepseek-ai/dsh-tools is host-provided (mount through the DSH host); ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  });
  const service = createService(config);

  ctx.tools.register(
    dshTools.defineTool({
      name: "pii_scrub_text",
      description:
        "对一段文本做本地脱敏（legal-cn-anonymizer 正则层离线兜底）：身份证号/手机号/银行卡/邮箱等" +
        "结构化实体替换为假名，反向映射只写本机 vault（永不出 anonymizer 侧）。注意：姓名等 NER 实体" +
        "不保证命中（未拉取模型或未装可选推理运行时，姓名覆盖=人工复核兜底）；脱敏结果使用前须人工确认。" +
        "回填用 pii_rehydrate_text + 返回的 mapHandle。",
      parameters: {
        text: { type: "string", required: true, description: "要脱敏的文本（上限 200000 字符）" },
      },
      execute(args: Record<string, unknown>) {
        return service.scrub({ text: args?.text });
      },
    }),
  );

  ctx.tools.register(
    dshTools.defineTool({
      name: "pii_rehydrate_text",
      description:
        "用之前 pii_scrub_text 产出的映射（mapHandle）把假名文本回填为真实文本。mapHandle 来自" +
        " pii_scrub_text 的返回值。映射只在本机 vault 中查找（闭集句柄 + 目录 containment）。",
      parameters: {
        text: { type: "string", required: true, description: "含假名的文本" },
        mapHandle: {
          type: "string",
          required: true,
          description: "pii_scrub_text 返回的 mapHandle（<jobId>.map.json）",
        },
      },
      execute(args: Record<string, unknown>) {
        return service.rehydrate({ text: args?.text, mapHandle: args?.mapHandle });
      },
    }),
  );
}
