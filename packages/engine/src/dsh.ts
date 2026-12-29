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
// (安全边界 #2). Completion requires the shared persistent signed review.

import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createLocalAnonymizerService, type DshService, type DshServiceConfig } from "./compat/dsh-service.ts";
import { PACKAGE_NAME, identityTriple } from "./identity.ts";

// The DSH SDK requires an output schema and a model-facing renderer.
// The local viewer tokens belong solely to the client cards.
const localOutput = {
  schema: { type: 'object', additionalProperties: true },
  render(_args: unknown, value: unknown) {
    const text = JSON.stringify(value, ['status', 'exitCode', 'jobId', 'deliveryAvailable', 'sanitizedText',
      'mapHandle', 'reportHandle', 'restoredChars', 'leftoverCount', 'notice', 'error']);
    return [{ type: 'text', text }];
  },
};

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
  ctx: { tools: { register: (definition: unknown) => unknown }; effect: (setup:()=>()=>Promise<void>)=>unknown },
  config: Record<string, unknown> | undefined,
): Promise<void> {
  // Host-side piece, lazy: present when mounted (the host stages the shim);
  // a direct non-host import that reaches apply() gets a named refusal.
  const dshTools = await import("@deepseek-ai/dsh-tools").catch(() => {
    throw new Error("dsh_tools_absent");
  });
  const service = createService(config);
  ctx.effect(()=>()=>service.close());

  ctx.tools.register(
    dshTools.defineTool({
      output: localOutput,
      name: "pii_scrub_text",
      description:
        "提交文本，取得本地复核链接；完成逐项复核并签署后，用同一工具传 jobId 领取脱敏稿。" +
        "未复核或验证失败时不交付文本。映射只保存在本机。",
      parameters: {
        text: { type: "string", description: "首次提交的文本（上限 200000 字符）" },
        jobId: { type: "string", description: "复核任务标识，用于继续复核或领取签署稿" },
      },
      execute(args: Record<string, unknown>) {
        return service.scrub({ text: args?.text, jobId: args?.jobId });
      },
    }),
  );

  ctx.tools.register(
    dshTools.defineTool({
      output: localOutput,
      name: "pii_rehydrate_text",
      description:
        "用本机映射还原代号，返回只在本机打开的还原稿链接与计数；原值不进入工具返回。",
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
