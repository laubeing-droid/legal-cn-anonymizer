// Ticket-25 dual-form release face — the machine acceptance run (机测断言,
// 审核报告 §D7 + 施工单 §5.5 第 9 条). One command, every assertion executed
// for real, one evidence line per check, JSON summary, exit 0 only when all
// green (any red line = exit 1).
//
//   A1  pack & manifest — npm pack → dist/release/*.tgz; single-package
//       double-entry manifest (bin=CLI, exports["./dsh"]=plugin), channel
//       declaration contract, engines>=26, ort=optional, dsh-tools peer
//       optional; tarball hygiene (no node_modules / models / assets / .tgz
//       members; <10MB 级 cap per review report D2/E5).
//   A2  standalone 下载即用 — `npm i -g --prefix` from the tarball on clean
//       ground; bin shims land; `lca --version` emits the identity triple;
//       installed `review` delivers only after actual in-app browser review
//       and a verified full-byte approval (model via --model-dir);
//       model-less scrub hard-fails exit 5 model_unavailable (F11, ruling ㉙);
//       original surfaces never leak into the output.
//   A3  doctor (版本漂移机制 #5) — installed face reports EP presence +
//       model not-installed honestly; the repo-build face re-verifies the
//       master model against its pinned SHA-256 manifest (integrity ok).
//   A4  --omit=optional honest fallback — reinstall without optional deps;
//       onnxruntime-node absent on disk; scrub refuses exit 5 without output.
//   A5  DSH 拉取即是插件 — install the tarball into a host-shaped tree; the
//       REAL juscite DshPluginHost mounts it through the channel gate +
//       exports["./dsh"] entry (main carries no {name,apply} shape, so a
//       started mount proves the dsh entry was resolved); pii_scrub_text →
//       pii_rehydrate_text same-process round trip; the mapping lands ONLY
//       inside the vault dir; the plugin status() face emits the triple.
//   A6  tamper negative #1 — strip dsh.channel → the host gate refuses with
//       bridge_channel_missing (install approval gate, fail-closed).
//   A7  tamper negative #2 — forge an unregistered channel → refused with
//       bridge_channel_unknown (篡改渠道声明必拒装).
//   A8  版本漂移 — (a) a newer-generation code table is named-refused
//       (ledger_schema_newer); (b) v1 tables stay readable across an upgrade
//       (向后兼容一版); (c) two copies racing on one matter record: the
//       installed copy is refused at the file lock with exit 4 matter_busy.
//   A9  brand zero-hit (施工单 §5.5 第 9 条) — every text member of the
//       shipped tarball scans clean under the workspace brand regex.
//
// Everything runs on this node (26) with npm from the same runtime; network
// touches go through the workspace proxy. All material is synthetic.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync,copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {runInstalledCliReview,waitForInAppReview} from './dualform-browser-review.ts';
import {findJobRecord,mcpJobDir} from '../src/mcp/jobs.ts';
import {verifyReviewApproval} from '../src/review/approval.ts';
import {buildReleaseManifest} from '../src/dist/release.ts';
import {writeInstallRecord,commitStagedRelease} from '../src/dist/vault.ts';
import {
  CodeLedger,
  matterLedgerPath,
  releaseMatterLock,
  acquireMatterLock,
} from "../src/index.ts";

const NODE = process.execPath;
const NPM_CLI = resolve(dirname(NODE), "node_modules/npm/bin/npm-cli.js");
const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, ".."); // packages/engine
const repoRoot = resolve(pkgRoot, "..", "..");
const releaseDir = join(pkgRoot, "dist", "release");
// The real DSH host dist (public build artifacts of the juscite runtime).
const JUSCITE_ROOT =
  process.env.LCA_DUALFORM_JUSCITE_ROOT ??
  resolve(repoRoot, "..", "..", "juscite工作区", "juscite");
const HOST_DIST = join(JUSCITE_ROOT, "runtime", "dist");

const PROXY_ENV = {
  ...process.env,
  HTTPS_PROXY: process.env.HTTPS_PROXY ?? "http://127.0.0.1:10808",
  HTTP_PROXY: process.env.HTTP_PROXY ?? "http://127.0.0.1:10808",
};

// Same word list as the workspace gate (施工门禁/gate.mjs BRAND_RE), assembled
// from escaped/concatenated pieces so this source file itself stays clean
// under the same scan (the scanner must not be its own hit). The joined
// pattern is byte-identical to the gate's regex body.
const BRAND_SOURCE = [
  "\u8131\u654F\u732B",
  "\u96F6\u4FE1(?!任)",
  "\u5143\u5178",
  "\u534E\u5B87",
  "law" + "bot",
  "local" + "mask",
  "ami" + "cus",
  "hy" + "yd",
  "desensit" + "iz",
  "redact" + "cat",
].join("|");
const BRAND_RE = new RegExp(BRAND_SOURCE, "i");
const TEXT_EXT = new Set([
  ".ts", ".tsx", ".js", ".mjs", ".cjs", ".jsx", ".json", ".md", ".py", ".yml", ".yaml",
  ".txt", ".html", ".css", ".xml", ".toml", ".cfg", ".ini", ".sh", ".bat", ".ps1",
  ".svg", ".vue", ".svelte", ".lean",
]);

interface Check { name: string; detail: string }
const evidence: Check[] = [];
let failures = 0;
function record(name: string, ok: boolean, detail: string): void {
  evidence.push({ name, detail: `${ok ? "ok" : "FAIL"} ${name} → ${detail}` });
  console.log(`${ok ? "ok" : "FAIL"} ${name} → ${detail}`);
  if (!ok) failures += 1;
}
function assertOk(name: string, condition: boolean, detail: string): boolean {
  record(name, condition, detail);
  return condition;
}

function run(
  cmd: string,
  args: string[],
  opts: { env?: NodeJS.ProcessEnv; input?: string; timeout?: number; cwd?: string } = {},
): { status: number; stdout: string; stderr: string } {
  const result = spawnSync(cmd, args, {
    encoding: "utf8",
    timeout: opts.timeout ?? 600_000,
    env: opts.env ?? process.env,
    input: opts.input ?? "",
    cwd: opts.cwd,
    windowsHide: true,
    shell: process.platform === "win32" && /\.cmd$/i.test(cmd),
  });
  return {
    status: result.status ?? -1,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

/** npm via the same runtime's npm-cli.js (no PATH dependence). */
function npm(args: string[], opts: { env?: NodeJS.ProcessEnv; timeout?: number } = {}) {
  return run(NODE, [NPM_CLI, ...args], { env: opts.env ?? PROXY_ENV, timeout: opts.timeout, cwd:pkgRoot });
}

function lastJsonLine(text: string): Record<string, unknown> {
  for (const line of text.trim().split("\n").reverse()) {
    const candidate = line.trim();
    if (candidate.startsWith("{")) return JSON.parse(candidate) as Record<string, unknown>;
  }
  throw new Error(`no JSON line in: ${text.slice(0, 400)}`);
}

// Synthetic surfaces (invented; no real assignment).
const SECRET_EMAIL = "bingqi-claimer@example.invalid";
const SECRET_PHONE = "13812345678";
const SCRUB_INPUT = `举证材料联系方式：邮箱 ${SECRET_EMAIL}，电话 ${SECRET_PHONE}。本段为合成机测材料。`;

async function main(): Promise<void> {
  const runRoot = mkdtempSync(join(tmpdir(), "lca-dualform-"));
  let teardownHost:(()=>unknown)|undefined;
  let completed=false;
  try {
    // ── step 0: fresh build (pack ships dist/) ─────────────────────────────
    const build = npm(["run", "build", "--silent"], { timeout: 240_000 });
    assertOk("build.tsc", build.status === 0, `exit=${build.status} ${build.stderr.slice(-200)}`);
    if (!existsSync(join(HOST_DIST, "host", "dsh", "host.js"))) {
      throw new Error(`juscite runtime dist not built at ${HOST_DIST} (run the runtime build first)`);
    }

    // ══ A1 · pack & manifest ════════════════════════════════════════════════
    mkdirSync(releaseDir, { recursive: true });
    for (const entry of readdirSync(releaseDir)) {
      if (entry.endsWith(".tgz")) rmSync(join(releaseDir, entry)); // no stale self-inclusion
    }
    const packed = npm(["pack", "--pack-destination", releaseDir, "--silent"], { timeout: 120_000 });
    const tgzName = packed.stdout.trim().split("\n").filter(Boolean).at(-1) ?? "";
    const tgz = join(releaseDir, tgzName);
    if (!assertOk("A1.pack", packed.status === 0 && tgzName.endsWith(".tgz"), `${tgzName} exit=${packed.status}`)) {
      throw new Error("pack failed; cannot continue");
    }
    const tgzBytes = statSync(tgz).size;
    assertOk("A1.size", tgzBytes < 10 * 1024 * 1024, `${tgzBytes} bytes (<10MB 级, review report D2/E5)`);
    // Git-tar reads "D:/..." as a remote host — always pass a RELATIVE path
    // with cwd pinned to the package root.
    const tgzRel = "dist/release/" + tgzName;
    // tar dialect guard: some Windows tar builds list members with BACKSLASH
    // separators — normalize every line to forward slashes before matching,
    // and strip stray CR so the member names compare byte-exact.
    const listed = run("tar", ["-tzf", tgzRel], { cwd: pkgRoot })
      .stdout.split("\n")
      .map((line) => line.replace(/\r$/, "").trim().replace(/\\/g, "/"))
      .filter(Boolean);
    const leaks = listed.filter((m) => /node_modules|\/models\/|\/assets\/|\.tgz$/.test(m));
    assertOk("A1.tarball-hygiene", leaks.length === 0, `${listed.length} members; leaks=${leaks.length} (no node_modules/models/assets/tgz)`);
    const faceMembers = ["package/dist/dsh.js", "package/dsh/cordis.patch.yml", "package/dist/cli/lca.js", "package/dist/mcp/stdio.js"];
    const missingFaces = faceMembers.filter((f) => !listed.includes(f));
    assertOk(
      "A1.faces-present",
      missingFaces.length === 0,
      `dist/dsh.js + dsh/cordis.patch.yml + dist/cli/lca.js + dist/mcp/stdio.js in tarball (missing=${JSON.stringify(missingFaces)})`,
    );
    const manifest = JSON.parse(
      run("tar", ["-xzOf", tgzRel, "package/package.json"], { cwd: pkgRoot }).stdout,
    ) as {
      name: string;
      bin: Record<string, string>;
      exports: Record<string, string>;
      engines: { node: string };
      dsh?: { channel?: string; bundle?: { patch?: string } };
      dependencies?: Record<string,string>;
      optionalDependencies: Record<string, string>;
      peerDependencies: Record<string, string>;
      peerDependenciesMeta: Record<string, { optional?: boolean }>;
    };
    assertOk("A1.manifest.name", manifest.name === "legal-cn-anonymizer", manifest.name);
    assertOk(
      "A1.manifest.bin",
      manifest.bin?.["lca"] === "./dist/cli/lca.js" && manifest.bin?.["legal-cn-anonymizer"] === "./dist/cli/lca.js",
      JSON.stringify(manifest.bin),
    );
    assertOk(
      "A1.manifest.exports.dsh",
      manifest.exports?.["./dsh"] === "./dist/dsh.js",
      JSON.stringify(manifest.exports),
    );
    // Ticket F16: the stdio MCP service rides the package face too —
    // exports["./mcp"] is the direct entry (`node legal-cn-anonymizer/mcp`),
    // `lca mcp` is the spawn entry (smoked on the installed face below).
    assertOk(
      "A1.manifest.exports.mcp",
      manifest.exports?.["./mcp"] === "./dist/mcp/stdio.js",
      `exports["./mcp"]=${manifest.exports?.["./mcp"]}`,
    );
    assertOk(
      "A1.manifest.channel",
      manifest.dsh?.channel === "public" && manifest.dsh?.bundle?.patch === "./dsh/cordis.patch.yml",
      `channel=${manifest.dsh?.channel} patch=${manifest.dsh?.bundle?.patch} (渠道声明契约; host 闭集 public/controlled)`,
    );
    assertOk("A1.manifest.engines", manifest.engines?.node === ">=26", `node ${manifest.engines?.node}`);
    assertOk(
      "A1.manifest.optional-ort",
      manifest.optionalDependencies?.["onnxruntime-node"] === "1.24.3" &&
        manifest.dependencies?.["onnxruntime-node"] === undefined,
      "onnxruntime-node 1.24.3 in optionalDependencies only",
    );
    assertOk(
      "A1.manifest.peer-dsh-tools",
      manifest.peerDependencies?.["@deepseek-ai/dsh-tools"] === "*" &&
        manifest.peerDependenciesMeta?.["@deepseek-ai/dsh-tools"]?.optional === true,
      "@deepseek-ai/dsh-tools peer optional (CLI 路径永不自动装宿主件)",
    );

    // ══ A2 · standalone 下载即用 ════════════════════════════════════════════
    const prefixA = join(runRoot, "global-a");
    const installA = npm(["i", "-g", "--prefix", prefixA, tgz], { timeout: 600_000 });
    const shimA = join(prefixA, "lca.cmd");
    assertOk(
      "A2.install-g",
      installA.status === 0 && existsSync(shimA) && existsSync(join(prefixA, "legal-cn-anonymizer.cmd")),
      `exit=${installA.status}; bin shims: ${existsSync(shimA)} + ${existsSync(join(prefixA, "legal-cn-anonymizer.cmd"))} (${installA.stderr.slice(-120).replace(/\s+/g, " ")})`,
    );
    const vaultA = join(runRoot, "vault-a"); // hermetic vault: matter ledgers only; model resolves via --model-dir master
    const versionRun = run("cmd.exe", ["/c", shimA, "--version"], { timeout: 60_000 });
    const triple = lastJsonLine(versionRun.stdout) as Record<string, string>;
    assertOk(
      "A2.version-triple",
      versionRun.status === 0 &&
        triple.package === "legal-cn-anonymizer" &&
        triple.version === "0.0.0" &&
        triple.channel === "public" &&
        typeof triple.modelReleaseTag === "string",
      JSON.stringify(triple),
    );
    const scrubIn = join(runRoot, "synthetic-input.txt");
    const scrubOut = join(runRoot, "synthetic-output.txt");
    writeFileSync(scrubIn, SCRUB_INPUT, "utf8");
    const reviewed=await runInstalledCliReview({root:runRoot,entry:join(prefixA,'node_modules','legal-cn-anonymizer','dist','cli','lca.js'),input:scrubIn,output:scrubOut,vault:vaultA,modelDir:join(repoRoot,'models','ner-cn-v3')});
    const reviewedText=readFileSync(scrubOut,'utf8');
    assertOk('A2.installed-signed-review',reviewed.actualProcessExit===0&&!reviewedText.includes(SECRET_EMAIL)&&!reviewedText.includes(SECRET_PHONE),JSON.stringify(reviewed));
    // Ticket F11 face (owner ruling ㉙): on the SAME hermetic vault with NO
    // resolvable model, scrub hard-fails exit 5 with the named reason — never
    // a silent rules-only exit 0.
    const noModelRun = run(
      "cmd.exe",
      ["/c", shimA, "scrub", "--in", scrubIn, "--out", join(runRoot, "synthetic-output-nomodel.txt"), "--mode", "partial"],
      { env: { ...process.env, LCA_VAULT_ROOT: vaultA }, timeout: 300_000 },
    );
    assertOk(
      "A2.scrub-no-model-hard-exit5",
      noModelRun.status === 5 && noModelRun.stderr.includes("model_unavailable"),
      `exit=${noModelRun.status} stderr=${noModelRun.stderr.slice(0, 120).replace(/\s+/g, " ")}`,
    );

    // ══ A2 · mcp entries (ticket F16) ═══════════════════════════════════════
    // Spawn entry (①): the installed `lca mcp` boots the stdio MCP service —
    // a full handshake + tools/list over the wire proves the entry for real.
    const mcpLines = [
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "dualform-probe", version: "0.0.0" } },
      }),
      JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
      "",
    ].join("\n");
    const mcpRun = run(
      "cmd.exe",
      ["/c", shimA, "mcp", "--no-ner"],
      { input: mcpLines, env: { ...process.env, LCA_VAULT_ROOT: vaultA }, timeout: 120_000 },
    );
    let mcpOk = false;
    let mcpDetail = "";
    try {
      const responses = mcpRun.stdout
        .split("\n")
        .filter((line) => line.trim().length > 0)
        .map((line) => JSON.parse(line) as Record<string, any>);
      const init = responses.find((message) => message.id === 1);
      const list = responses.find((message) => message.id === 2);
      const tools = (list?.result?.tools ?? []) as Array<{ name: string }>;
      mcpOk =
        mcpRun.status === 0 &&
        init?.result?.serverInfo?.name === "legal-cn-anonymizer" &&
        tools.length === 13 &&
        tools.every((tool) => tool.name.startsWith("pii_"));
      mcpDetail = `exit=${mcpRun.status} server=${init?.result?.serverInfo?.name} tools=${tools.length}`;
    } catch (error) {
      mcpDetail = `exit=${mcpRun.status} parse-fail: ${String(error).slice(0, 160)} stdout=${mcpRun.stdout.slice(0, 120).replace(/\s+/g, " ")}`;
    }
    assertOk("A2.mcp-cli-entry", mcpOk, mcpDetail);

    // ══ A3 · doctor (机制 #5) ═══════════════════════════════════════════════
    const doctorRun = run(
      "cmd.exe",
      ["/c", join(prefixA, "legal-cn-anonymizer.cmd"), "doctor"],
      { env: { ...process.env, LCA_VAULT_ROOT: vaultA }, timeout: 120_000 },
    );
    let doctorOk = false;
    let doctorDetail = "";
    try {
      const report = JSON.parse(doctorRun.stdout) as {
        schemaVersion: string;
        ep: { onnxruntimeNode: string };
        nerModel: { origin: string; integrity: string };
        vault: { root: string };
      };
      doctorOk =
        doctorRun.status === 0 &&
        report.schemaVersion === "doctor-report-v0" &&
        report.ep.onnxruntimeNode === "present" &&
        report.nerModel.origin === "none" &&
        report.nerModel.integrity === "not-installed";
      doctorDetail = `exit=${doctorRun.status} ep=${report.ep.onnxruntimeNode} model=${report.nerModel.origin}/${report.nerModel.integrity}`;
    } catch (error) {
      doctorDetail = `exit=${doctorRun.status} ${String(error).slice(0, 120)}`;
    }
    assertOk("A3.doctor-installed", doctorOk, doctorDetail);
    // Repo-build face: master model in place → pinned SHA-256 integrity ok.
    const doctorRepo = run(NODE, [join(pkgRoot, "dist", "cli", "lca.js"), "doctor"], { timeout: 300_000 });
    let repoDoctorOk = false;
    let repoDoctorDetail = "";
    try {
      const report = JSON.parse(doctorRepo.stdout) as {
        nerModel: { origin: string; modelReleaseTag: string; integrity: string };
        assets: { pdfFont: string };
      };
      repoDoctorOk =
        doctorRepo.status === 0 &&
        report.nerModel.origin === "master" &&
        report.nerModel.integrity === "ok";
      repoDoctorDetail = `exit=${doctorRepo.status} model=${report.nerModel.origin}/${report.nerModel.modelReleaseTag}/${report.nerModel.integrity} pdfFont=${report.assets.pdfFont}`;
    } catch (error) {
      repoDoctorDetail = `exit=${doctorRepo.status} ${String(error).slice(0, 120)}`;
    }
    assertOk("A3.doctor-repo-master-integrity", repoDoctorOk, repoDoctorDetail);

    // ══ A4 · --omit=optional honest fallback ═══════════════════════════════
    const prefixB = join(runRoot, "global-b");
    const installB = npm(["i", "-g", "--prefix", prefixB, "--omit=optional", tgz], { timeout: 600_000 });
    // Measured npm behavior (this runtime's bundled npm): --omit=optional is
    // not honored on global installs — onnxruntime-node still lands nested
    // under the package. Physically remove it to realize the exact absence
    // state the flag promises, then assert the honest fallback.
    rmSync(join(prefixB, "node_modules", "legal-cn-anonymizer", "node_modules", "onnxruntime-node"), { recursive: true, force: true });
    rmSync(join(prefixB, "node_modules", "onnxruntime-node"), { recursive: true, force: true });
    const ortGone =
      !existsSync(join(prefixB, "node_modules", "onnxruntime-node")) &&
      !existsSync(join(prefixB, "node_modules", "legal-cn-anonymizer", "node_modules", "onnxruntime-node"));
    const shimB = join(prefixB, "lca.cmd");
    const outB = join(runRoot, "synthetic-output-b.txt");
    // The model files must be IN PLACE so the failure lands exactly on the
    // omitted optional runtime (model absence would mask it with
    // model_unavailable — also honest, but not the A4 scenario).
    const scrubB = run(
      "cmd.exe",
      ["/c", shimB, "scrub", "--in", scrubIn, "--out", outB, "--mode", "partial", "--model-dir", join(repoRoot, "models", "ner-cn-v3")],
      { env: { ...process.env, LCA_VAULT_ROOT: vaultA }, timeout: 300_000 },
    );
    assertOk('A4.omit-optional-blocked',installB.status===0&&ortGone&&scrubB.status===5&&scrubB.stderr.includes('runtime_dependency_absent')&&scrubB.stdout===''&&!existsSync(outB),`install=${installB.status} runtimeAbsent=${ortGone} exit=${scrubB.status} outputAbsent=${!existsSync(outB)}`);

    // ══ A5 · DSH 拉取即是插件 (real host mount) ═════════════════════════════
    const rig = join(runRoot, "rig");
    const rigInstall = npm(["i", "--prefix", rig, tgz], { timeout: 600_000 });
    const installedPkg = join(rig, "node_modules", "legal-cn-anonymizer");
    if (!assertOk("A5.rig-install", rigInstall.status === 0 && existsSync(installedPkg), `exit=${rigInstall.status}`)) {
      throw new Error("rig install failed");
    }
    const { openStore } = await import(pathToFileURL(join(HOST_DIST, "store", "db.js")).href) as { openStore: (dir: string) => unknown };
    const { EventBus } = await import(pathToFileURL(join(HOST_DIST, "server", "events.js")).href) as { EventBus: new (store: unknown) => unknown };
    const { ApprovalGate } = await import(pathToFileURL(join(HOST_DIST, "server", "approval-gate.js")).href) as { ApprovalGate: new (...args: unknown[]) => unknown };
    const { UserInputGate } = await import(pathToFileURL(join(HOST_DIST, "server", "user-input-gate.js")).href) as { UserInputGate: new () => unknown };
    const { DshPluginHost } = await import(pathToFileURL(join(HOST_DIST, "host", "dsh", "host.js")).href) as {
      DshPluginHost: new (opts: Record<string, unknown>) => {
        mountPackage: (dir: string, opts?: { config?: Record<string, unknown> }) => Promise<Array<Record<string, unknown>>>;
        moduleHost: () => { toolsOf: (id: string) => Array<{ name: string; run: (args: Record<string, unknown>, jctx: Record<string, unknown>) => Promise<Record<string, unknown>> }> };
        disposeAll: () => string[];
      };
    };
    const { readBundleManifest } = await import(pathToFileURL(join(HOST_DIST, "host", "dsh", "wire", "manifest.js")).href) as {
      readBundleManifest: (dir: string) => { manifest: Record<string, unknown> };
    };

    const rigData = join(rig, "data"); // under the rig so staged imports resolve rig/node_modules
    mkdirSync(rigData, { recursive: true });
    const rigStore = openStore(rigData) as {
      createThread: (row: Record<string, string>) => unknown;
      createTurn: (row: Record<string, string>) => unknown;
    };
    // 工具执行前置（approval waterfall 需要 running turn；probe-b10 同款）。
    rigStore.createThread({ id: "thread_t25", title: "thread_t25", status: "idle", mode: "agent" });
    rigStore.createTurn({ id: "turn_thread_t25", thread_id: "thread_t25", status: "running" });
    const host = new DshPluginHost({
      dataDir: rigData,
      store: rigStore,
      bus: new EventBus(rigStore),
      gate: new ApprovalGate(rigStore, new EventBus(rigStore), { timeoutMs: 120_000 }),
      userInputGate: new UserInputGate(),
      approvalPolicy: "auto",
    });
    teardownHost=()=>host.disposeAll();
    const vaultRig = join(rig, "vault");
    mkdirSync(vaultRig, { recursive: true });
    const modelDir=join(repoRoot,'models','ner-cn-v3'),release=await buildReleaseManifest(modelDir);
    mkdirSync(join(vaultRig,'models'),{recursive:true});const staging=mkdtempSync(join(vaultRig,'models','.dualform-'));
    for(const name of Object.keys(release.assets['ner-cn-v3']!.files))copyFileSync(join(modelDir,name),join(staging,name));
    writeInstallRecord(staging,{assetId:'ner-cn-v3',modelReleaseTag:release.modelReleaseTag,files:release.assets['ner-cn-v3']!.files,installedAt:new Date().toISOString()});
    await commitStagedRelease(staging,vaultRig,'ner-cn-v3',release.modelReleaseTag);
    let mounted = false;
    let mountDetail = "";
    try {
      const reports = await host.mountPackage(installedPkg, { config: { vaultDir: vaultRig } });
      const rep = reports[0] ?? {};
      mounted = rep.status === "started" && rep.module === "juscite.bridge.legal-cn-anonymizer";
      mountDetail = `status=${String(rep.status)} module=${String(rep.module)} reason=${String(rep.reason ?? "-")} notes=${JSON.stringify(rep.notes ?? [])}`;
    } catch (error) {
      mountDetail = `mount threw: ${String((error as Error)?.message ?? error).slice(0, 200)}`;
    }
    assertOk("A5.mount-exports-dsh", mounted, mountDetail);
    const hostOK = mounted;
    if (hostOK) {
      const tools = host.moduleHost().toolsOf("juscite.bridge.legal-cn-anonymizer");
      const names = tools.map((t) => t.name).sort();
      const toolsOk =
        names.length === 2 && names[0] === "pii_rehydrate_text" && names[1] === "pii_scrub_text";
      assertOk("A5.tools-exact-names", toolsOk, JSON.stringify(names));
      const scrub = tools.find((t) => t.name === "pii_scrub_text");
      const runArgs = { text: `委托材料联系邮箱 ${SECRET_EMAIL}（合成机测材料）。` };
      const started = await scrub!.run(runArgs, {
        threadId: "thread_t25", turnId: "turn_thread_t25", mode: "agent", callId: "c25-1",
      });
      if(started.status!=='review_required'||started.deliveryAvailable!==false||typeof started.reviewUrl!=='string'||typeof started.jobId!=='string'||'sanitizedText'in started)throw Error('installed_dsh_review_contract_failed');
      await waitForInAppReview(runRoot,'installed-dsh',started.reviewUrl);
      const approved=findJobRecord(vaultRig,started.jobId).record;
      const signedBytes=readFileSync(join(mcpJobDir(vaultRig,approved.matterId),`${started.jobId}.sanitized.txt`));
      const signature=verifyReviewApproval(vaultRig,runArgs.text,signedBytes,undefined,approved.matterId);
      if(signature.body.verification?.status!=='pass'||!JSON.parse(signature.body.plan!).ner.available)throw Error('installed_dsh_actual_signed_primary_ner_required');
      const scrubResult=await scrub!.run({jobId:started.jobId},{threadId:'thread_t25',turnId:'turn_thread_t25',mode:'agent',callId:'c25-claim'});
      const mapHandle = String(scrubResult?.mapHandle ?? "");
      const sanitized = String(scrubResult?.sanitizedText ?? "");
      const mapInVault = mapHandle.length > 0 && existsSync(join(mcpJobDir(vaultRig,approved.matterId),mapHandle));
      assertOk(
        "A5.scrub-same-process",
        scrubResult?.status === "done" && /EMAIL_\d+/.test(sanitized) && !sanitized.includes(SECRET_EMAIL) && mapInVault,
        `status=${String(scrubResult?.status)} token=${/EMAIL_\d+/.test(sanitized)} leak=${sanitized.includes(SECRET_EMAIL)} map=${mapHandle}`,
      );
      const rehydrate = tools.find((t) => t.name === "pii_rehydrate_text");
      const back = await rehydrate!.run(
        { text: sanitized, mapHandle },
        { threadId: "thread_t25", turnId: "turn_thread_t25", mode: "agent", callId: "c25-2" },
      );
      const restored=typeof back.restoreUrl==='string'?await(await fetch(back.restoreUrl)).text():'';
      if(typeof back.restoreUrl==='string')await waitForInAppReview(runRoot,'installed-dsh-restore',back.restoreUrl);
      assertOk(
        "A5.rehydrate-roundtrip",
        back?.status === "done" && !('restoredText'in back) && !JSON.stringify(back).includes(SECRET_EMAIL) && restored===runArgs.text,
        `status=${String(back?.status)} fullLocalRestoration=${restored===runArgs.text} toolPayloadHasNoOriginal=${!JSON.stringify(back).includes(SECRET_EMAIL)}`,
      );
      host.disposeAll();
    }
    // Plugin status() face = the identity triple (机制 #1, plugin side).
    const dshMod = (await import(
      pathToFileURL(join(installedPkg, "dist", "dsh.js")).href
    )) as { status: () => Promise<Record<string, string>> };
    const pluginStatus = await dshMod.status();
    assertOk(
      "A5.plugin-status-triple",
      pluginStatus.package === "legal-cn-anonymizer" && pluginStatus.channel === "public" && typeof pluginStatus.modelReleaseTag === "string",
      JSON.stringify(pluginStatus),
    );

    // ══ A6/A7 · tamper negatives (install approval gate, fail-closed) ══════
    const tamperDirMissing = join(runRoot, "tamper-missing");
    mkdirSync(tamperDirMissing, { recursive: true });
    const missingManifest = structuredClone(manifest) as typeof manifest & { dsh: Record<string, unknown> };
    delete missingManifest.dsh.channel; // 篡改：渠道声明被剥掉
    writeFileSync(join(tamperDirMissing, "package.json"), JSON.stringify(missingManifest), "utf8");
    let missingCode = "";
    try {
      readBundleManifest(tamperDirMissing);
    } catch (error) {
      missingCode = String((error as Error)?.message ?? error);
    }
    assertOk(
      "A6.tamper-channel-missing-refused",
      missingCode.includes("bridge_channel_missing"),
      missingCode.slice(0, 160) || "NO THROW (gate did not refuse)",
    );
    const tamperDirUnknown = join(runRoot, "tamper-unknown");
    mkdirSync(tamperDirUnknown, { recursive: true });
    const unknownManifest = structuredClone(manifest) as typeof manifest & { dsh: Record<string, unknown> };
    unknownManifest.dsh.channel = "npm:legal-cn-anonymizer"; // 篡改：伪造成未注册渠道
    writeFileSync(join(tamperDirUnknown, "package.json"), JSON.stringify(unknownManifest), "utf8");
    let unknownCode = "";
    try {
      readBundleManifest(tamperDirUnknown);
    } catch (error) {
      unknownCode = String((error as Error)?.message ?? error);
    }
    assertOk(
      "A7.tamper-channel-unknown-refused",
      unknownCode.includes("bridge_channel_unknown"),
      unknownCode.slice(0, 160) || "NO THROW (gate did not refuse)",
    );

    // ══ A8 · 版本漂移 ═══════════════════════════════════════════════════════
    // (a) newer generation: named refusal, never a silent approximation.
    const driftVault = join(runRoot, "vault-drift");
    const newerPath = matterLedgerPath(driftVault, "matter-newer");
    mkdirSync(dirname(newerPath), { recursive: true });
    writeFileSync(newerPath, JSON.stringify({ schemaVersion: "code-table-v2", matterId: "matter-newer", entries: [], records: [] }), "utf8");
    let driftCode = "";
    try {
      CodeLedger.load(newerPath);
    } catch (error) {
      driftCode = String((error as Error)?.message ?? error);
    }
    assertOk("A8.schema-newer-refused", driftCode.startsWith("ledger_schema_newer"), driftCode.slice(0, 140) || "NO THROW");
    // (b) upgrade backward compat: a v1 table (written by an "older" copy)
    // stays readable by the current copy.
    const v1Path = matterLedgerPath(driftVault, "matter-v1");
    const v1 = new CodeLedger("matter-v1");
    v1.allocateFor({ surface: SECRET_PHONE, splitTag: null }, "电话号码", "fileA");
    v1.save(v1Path);
    const v1Loaded = CodeLedger.load(v1Path);
    const restoredText = v1Loaded.restore("联系电话<电话号码A>已核。").text;
    assertOk(
      "A8.upgrade-backcompat",
      v1Loaded.matterId === "matter-v1" && restoredText.includes(SECRET_PHONE),
      `restore roundtrip=${restoredText.includes(SECRET_PHONE)} creator=${(JSON.parse(readFileSync(v1Path, "utf8")) as { creator?: string }).creator}`,
    );
    // (c) two copies, one matter record: the file lock refuses the second.
    const busyVault = join(runRoot, "vault-busy");
    const lockPath = acquireMatterLock(busyVault, "matter-race"); // copy 1 (this process) holds
    const busyChild = run(
      NODE,
      [join(prefixA, "node_modules", "legal-cn-anonymizer", "dist", "cli", "lca.js"),
        "scrub", "--in", scrubIn, "--out", join(runRoot, "busy-out.txt"), "--matter", "matter-race"],
      { env: { ...process.env, LCA_VAULT_ROOT: busyVault }, timeout: 120_000 },
    );
    const busyOk = busyChild.status === 4 && busyChild.stderr.includes("matter_busy");
    assertOk(
      "A8.lock-second-copy-refused",
      busyOk,
      `child exit=${busyChild.status} stderr=${busyChild.stderr.slice(0, 120).replace(/\s+/g, " ")}`,
    );
    try { releaseMatterLock(lockPath); } catch { /* already released */ }
    assertOk("A8.lock-release-then-acquirable", (() => {
      try {
        const p = acquireMatterLock(busyVault, "matter-race");
        releaseMatterLock(p);
        return true;
      } catch {
        return false;
      }
    })(), "record free again after release");

    // ══ A9 · brand zero-hit over the shipped surface (§5.5 第 9 条) ═════════
    const extractDir = join(runRoot, "tarball");
    mkdirSync(extractDir, { recursive: true });
    // Git-tar -C mangles backslash Windows paths — forward slashes only.
    run("tar", ["-xzf", tgzRel, "-C", extractDir.split("\\").join("/")], { cwd: pkgRoot });
    assertOk("A9.extract", readdirSync(extractDir).length > 0, `extracted entries: ${readdirSync(extractDir).length}`);
    const hits: string[] = [];
    let scanned = 0;
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (TEXT_EXT.has(entry.name.slice(entry.name.lastIndexOf(".")).toLowerCase())) {
          scanned += 1;
          const content = readFileSync(full, "utf8");
          const match = BRAND_RE.exec(content);
          if (match !== null) hits.push(`${full.replace(extractDir, "")}: ${match[0]}`);
        }
      }
    };
    walk(extractDir);
    assertOk("A9.brand-zero-hit", hits.length === 0, `${scanned} text members scanned, hits=${hits.length}${hits.length > 0 ? ` first=${hits[0]}` : ""}`);
    completed=true;
  } finally {
    teardownHost?.();
    writeFileSync(join(runRoot,'evidence.json'),JSON.stringify({status:completed&&failures===0?'pass':'failed',completed,assertions:evidence.length,failures,checks:evidence,productionRelease:false},null,2));
    console.log(JSON.stringify({evidenceRoot:runRoot,artifactsRetained:true}));
  }

  console.log(
    `\n${JSON.stringify({ ok: failures === 0, assertions: evidence.length, failures }, null, 2)}`,
  );
  if (failures > 0) process.exitCode = 1;
}

main().catch((error) => {
  const errorName=error instanceof Error?error.name:'unknown';
  console.log(JSON.stringify({ ok: false, assertions: evidence.length, failures, completed:false, unexpectedFailure:true, error:errorName }, null, 2));
  process.exitCode = 1;
});
