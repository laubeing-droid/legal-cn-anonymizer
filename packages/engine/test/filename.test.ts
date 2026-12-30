// Filename / directory-name sanitization tests (ticket 14; aggregated ledger
// row A14). Synthetic fixtures only — never real case data. The acceptance
// assertions follow the machine-checkable form named by the ticket:
//   合成文件树改名往返 — a synthetic file tree is sanitized (names renamed in
//     place), then restored through the vault-side rename map to the exact
//     original tree (names and byte-identical contents);
//   回执含文件名变更记录 — the receipt carries one change record per renamed
//     entry with types/actions/codes, and never carries the original names
//     (the original names live only in the vault-side map).
// Plus the filename-safety rendering (Windows reserved characters never reach
// a name), cross-file code consistency through the shared ledger, the
// keep-track stay (case numbers), the structural-extension guard, switch-matrix
// enablement, and the fail-closed error surface.
// Run: npm test  (node --test test/)

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import {
  CodeLedger,
  createEngine,
  matterRenameMapPath,
  restoreTreeNames,
  sanitizeTreeNames,
} from "../src/index.ts";

// Windows reserved characters in names — the sanitized tree must be free of
// them (the code/mask rendering is filename-safe by construction).
const WINDOWS_ILLEGAL = /[<>:"/\\|?*\u0000-\u001f]/;

const tempDirs: string[] = [];

after(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

function makeRoot(label: string): string {
  const dir = mkdtempSync(join(tmpdir(), `lca-fn-${label}-`));
  tempDirs.push(dir);
  return dir;
}

/** Synthetic matter tree (no PII beyond the planted rule hits). */
function buildTree(root: string): void {
  mkdirSync(join(root, "案卷"), { recursive: true });
  mkdirSync(join(root, "卷宗13800138000"), { recursive: true });
  writeFileSync(join(root, "张三13800138000合同.docx"), "synthetic-a");
  writeFileSync(join(root, "案卷", "某某股份有限公司起诉状.docx"), "synthetic-b");
  writeFileSync(join(root, "案卷", "110105199003074210身份证扫描.pdf"), "synthetic-c");
  writeFileSync(join(root, "案卷", "（2024）京01民终123号判决.docx"), "synthetic-d");
  writeFileSync(join(root, "案卷", ".hidden"), "synthetic-e");
  writeFileSync(join(root, "案卷", "备注.txt"), "synthetic-f");
  writeFileSync(join(root, "卷宗13800138000", "备注.txt"), "synthetic-g");
}

/** Recursive snapshot: relative path (forward slashes) -> file content. */
function snapshot(root: string, dirRel = ""): Map<string, string> {
  const out = new Map<string, string>();
  const abs = dirRel === "" ? root : join(root, dirRel);
  for (const dirent of readdirSync(abs, { withFileTypes: true })) {
    const rel = dirRel === "" ? dirent.name : `${dirRel}/${dirent.name}`;
    if (dirent.isDirectory()) {
      for (const [key, value] of snapshot(root, rel)) out.set(key, value);
    } else {
      out.set(rel, readFileSync(join(root, rel), "utf8"));
    }
  }
  return out;
}

function namesOf(entries: Iterable<string>): Set<string> {
  return new Set(entries);
}

// ─── 验收 1：合成文件树改名往返 + 回执含文件名变更记录 ─────────────────────

test("filename sanitize: alias rename round-trip with full receipt records", async () => {
  const root = makeRoot("roundtrip");
  buildTree(root);
  const original = snapshot(root);

  const vault = makeRoot("vault");
  const mapPath = matterRenameMapPath(vault, "matter-fn");

  // C1 cross-file consistency: pre-book the phone writing on the ledger the
  // way a document-content run would; the filename run must reuse its code.
  const ledger = new CodeLedger("matter-fn");
  const prebooked = ledger.allocateFor({ surface: "13800138000", splitTag: null }, "手机号", "content.docx");

  const { receipt, map } = await sanitizeTreeNames({ root, mapPath, ledger });

  // 回执：逐项计数。
  assert.equal(receipt.schemaVersion, "filename-sanitize-receipt-v1");
  assert.equal(receipt.enabled, true);
  assert.equal(receipt.mode, "alias");
  assert.equal(receipt.scannedFiles, 7);
  assert.equal(receipt.scannedDirectories, 2);
  assert.equal(receipt.skippedSpecial, 0);
  assert.equal(receipt.changes.length, 4); // phone file, org file, id file, phone dir
  assert.equal(receipt.unchanged, 5); // 案卷 dir, case-no file, .hidden, 备注.txt, 卷宗/备注.txt
  assert.equal(receipt.counts.code, 4); // phone + org + id + phone(dir) spans
  assert.equal(receipt.counts.keep, 1); // case number stays by design
  assert.equal(receipt.residualHits, 0);
  assert.equal(ledger.stats().codeEntries, 3); // 手机号 / 机构名 / 身份证号
  assert.equal(ledger.stats().keepRecords, 1);

  // 回执：变更记录逐字段（含 code 与 rendered，绝无原名）。
  const phoneFile = receipt.changes.find((c) => c.sanitizedName === "张三【手机号A】合同.docx");
  assert.ok(phoneFile, "phone file change record present");
  assert.equal(phoneFile.kind, "file");
  assert.equal(phoneFile.dir, "");
  assert.equal(phoneFile.spans.length, 1);
  assert.equal(phoneFile.spans[0]!.type, "phone");
  assert.equal(phoneFile.spans[0]!.action, "code");
  assert.equal(phoneFile.spans[0]!.code, prebooked.code); // C1: same unknown as content
  assert.equal(phoneFile.spans[0]!.rendered, "【手机号A】");
  assert.equal(phoneFile.spans[0]!.start, 2);
  assert.equal(phoneFile.spans[0]!.end, 13);

  const orgFile = receipt.changes.find((c) => c.sanitizedName === "【机构名A】起诉状.docx");
  assert.ok(orgFile, "org file change record present");
  assert.equal(orgFile.dir, "案卷");
  assert.equal(orgFile.spans[0]!.code, "<机构名A>");

  const idFile = receipt.changes.find((c) => c.sanitizedName === "【身份证号A】身份证扫描.pdf");
  assert.ok(idFile, "id file change record present");
  assert.equal(idFile.spans[0]!.code, "<身份证号A>");

  const phoneDir = receipt.changes.find((c) => c.sanitizedName === "卷宗【手机号A】" && c.kind === "directory");
  assert.ok(phoneDir, "phone dir change record present");
  assert.equal(phoneDir.spans[0]!.code, "<手机号A>"); // same writing -> same code in a dir name

  // 诚实回执：原名不进回执（原名只活在 vault 侧改名映射里）。
  const receiptJson = JSON.stringify(receipt);
  for (const banned of ["13800138000", "110105199003074210", "某某股份有限公司", "originalName"]) {
    assert.ok(!receiptJson.includes(banned), `receipt must not carry ${banned}`);
  }

  // 改名映射落 vault 侧 matter 记录（含原名——安全边界：映射不出 anonymizer）。
  assert.equal(map.entries.length, 4);
  assert.equal(map.matterId, "matter-fn");
  const mapEntry = map.entries.find((e) => e.sanitizedName === "张三【手机号A】合同.docx");
  assert.ok(mapEntry);
  assert.equal(mapEntry.originalName, "张三13800138000合同.docx");
  assert.equal(mapEntry.dir, "");

  // 盘面：改名落地 + Windows 合法字符。
  const sanitized = snapshot(root);
  const sanitizedNames = namesOf(sanitized.keys());
  assert.ok(sanitizedNames.has("张三【手机号A】合同.docx"));
  assert.ok(!sanitizedNames.has("张三13800138000合同.docx"));
  assert.ok(sanitizedNames.has("案卷/【机构名A】起诉状.docx"));
  assert.ok(sanitizedNames.has("案卷/【身份证号A】身份证扫描.pdf"));
  assert.ok(sanitizedNames.has("案卷/（2024）京01民终123号判决.docx")); // keep track: untouched
  assert.ok(sanitizedNames.has("案卷/.hidden"));
  assert.ok(sanitizedNames.has("卷宗【手机号A】/备注.txt")); // span-level: 卷宗 prefix stays
  for (const rel of sanitized.keys()) {
    for (const component of rel.split("/")) {
      assert.ok(!WINDOWS_ILLEGAL.test(component), `sanitized name component must be fs-safe: ${component}`);
    }
  }

  // 往返：restore 后盘面与原件逐字节恒等（名字树 + 文件内容）。
  const restored = restoreTreeNames({ root, mapPath });
  assert.equal(restored.receipt.schemaVersion, "filename-restore-receipt-v1");
  assert.equal(restored.receipt.restored, 4);
  const after = snapshot(root);
  assert.deepEqual(
    [...after.keys()].sort(),
    [...original.keys()].sort(),
    "restored tree must carry the exact original name tree",
  );
  for (const [rel, content] of original) {
    assert.equal(after.get(rel), content, `restored content must be byte-identical: ${rel}`);
  }
});

// ─── 检测缝：engine.detectText 作为 NameDetector 直插 ───────────────────────

test("filename sanitize: engine.detectText plugs in as the detector (rules path)", async () => {
  const root = makeRoot("engine");
  buildTree(root);
  const engine = createEngine({ mode: "alias", ner: false });
  try {
    const { receipt } = await sanitizeTreeNames({
      root,
      detect: async (stem) => (await engine.detectText(stem)).spans,
    });
    assert.equal(receipt.changes.length, 4);
    assert.ok(
      receipt.changes.some((c) => c.sanitizedName === "张三【手机号A】合同.docx"),
      "engine-wired detection renames the phone file identically",
    );
    assert.equal(receipt.counts.code, 4);
  } finally {
    await engine.dispose();
  }
});

// ─── 遮挡轨：partial/full 模式用全角＊填充（ASCII * 是 Windows 保留字）─────

test("filename sanitize: partial/full modes render the fullwidth filler and round-trip", async () => {
  const root = makeRoot("mask");
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "13800138000.txt"), "synthetic-h");
  writeFileSync(join(root, "某某股份有限公司.txt"), "synthetic-i");
  const mapPath = join(makeRoot("mask-vault"), "rename-map.json");

  const partial = await sanitizeTreeNames({ root, mode: "partial", mapPath });
  const phoneMask = partial.receipt.changes.find((c) => c.kind === "file" && c.spans[0]!.type === "phone");
  assert.ok(phoneMask);
  assert.equal(phoneMask.sanitizedName, "138＊＊＊＊8000.txt");
  assert.equal(phoneMask.spans[0]!.action, "partialMask");
  const orgMask = partial.receipt.changes.find((c) => c.spans[0]!.type === "org_suffix");
  assert.ok(orgMask);
  assert.equal(orgMask.sanitizedName, "某某＊＊＊＊公司.txt"); // head/tail quarters kept, middle filler

  assert.ok(!WINDOWS_ILLEGAL.test("138＊＊＊＊8000.txt"));
  const restoredPartial = restoreTreeNames({ root, mapPath });
  assert.equal(restoredPartial.receipt.restored, 2);
  assert.ok(namesOf(snapshot(root).keys()).has("13800138000.txt"));

  const root2 = makeRoot("mask-full");
  writeFileSync(join(root2, "某某股份有限公司.txt"), "synthetic-j");
  const full = await sanitizeTreeNames({ root: root2, mode: "full" });
  const fullOrg = full.receipt.changes[0]!;
  assert.equal(fullOrg.sanitizedName, "＊".repeat(8) + ".txt"); // 8-char org span, all filler
  assert.equal(fullOrg.spans[0]!.action, "fullMask");
  assert.ok(!WINDOWS_ILLEGAL.test(fullOrg.sanitizedName));
});

// ─── keep 轨 + 扩展名结构边界 ────────────────────────────────────────────────

test("filename sanitize: keep-track case number stays; structural extension guard", async () => {
  const root = makeRoot("keep");
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "（2024）京01民终123号判决.docx"), "synthetic-k");
  writeFileSync(join(root, "档案.2024.txt"), "synthetic-l");
  writeFileSync(join(root, "13800138000.李四"), "synthetic-m");
  writeFileSync(join(root, ".hidden"), "synthetic-n");

  const { receipt } = await sanitizeTreeNames({ root });

  // 案号 keep：名字原样保留，账本入 keep 记录。
  const caseFile = receipt.changes.find((c) => c.sanitizedName === "（2024）京01民终123号判决.docx");
  assert.equal(caseFile, undefined, "keep-track name must not be renamed");
  assert.equal(receipt.counts.keep, 1);

  // ASCII 尾段 = 结构性扩展名：`档案.2024.txt` 的检测面是 `档案.2024`（不变）。
  assert.equal(
    receipt.changes.find((c) => c.sanitizedName === "档案.2024.txt"),
    undefined,
    "ascii trailing segment is structural, not PII",
  );

  // 非 ASCII「扩展名」= 无扩展名：`13800138000.李四` 全名进检测面（PII 不可
  // 藏在伪扩展名里溜过扫描）。
  const pseudoExt = receipt.changes.find((c) => c.sanitizedName === "【手机号A】.李四");
  assert.ok(pseudoExt, "non-ascii trailing segment stays in the scan surface");

  // 点文件：空 stem，零命中零改名。
  assert.equal(receipt.changes.find((c) => c.sanitizedName.includes("hidden")), undefined);
});

// ─── fail-closed 面 ──────────────────────────────────────────────────────────

test("filename sanitize fail-closed: unreadable root, rename conflicts, erased-empty name", async () => {
  const missing = join(makeRoot("missing"), "nope");
  await assert.rejects(
    sanitizeTreeNames({ root: missing }),
    /filename_root_unreadable/,
  );

  // 改名目标撞已有文件名（盘面已有同代号文件）→ 具名拒，树原样。
  const root = makeRoot("conflict");
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "【手机号A】.txt"), "existing");
  writeFileSync(join(root, "13800138000.txt"), "synthetic-o");
  await assert.rejects(
    sanitizeTreeNames({ root }),
    /filename_rename_conflict:<root>::【手机号A】\.txt/,
  );
  const untouched = namesOf(snapshot(root).keys());
  assert.ok(untouched.has("【手机号A】.txt"));
  assert.ok(untouched.has("13800138000.txt"));

  // blank 模式把目录名整段擦空 → 具名拒（空名不是可交付物）。
  const blankRoot = makeRoot("blank");
  mkdirSync(join(blankRoot, "13800138000"), { recursive: true });
  writeFileSync(join(blankRoot, "13800138000", "备注.txt"), "synthetic-p");
  await assert.rejects(
    sanitizeTreeNames({ root: blankRoot, mode: "blank" }),
    /filename_erase_empty_name:/,
  );
});

test("filename restore fail-closed: map validation, state mismatch, target exists", async () => {
  // 映射 schema 拒 + 路径逃逸拒（restore 为同步重放，具名 throw）。
  const badVault = makeRoot("badmap");
  const badPath = join(badVault, "map.json");
  writeFileSync(badPath, JSON.stringify({ schemaVersion: "other-v9", entries: [] }));
  assert.throws(
    () => restoreTreeNames({ root: makeRoot("unused"), mapPath: badPath }),
    /filename_map_schema_unsupported:other-v9/,
  );
  writeFileSync(
    badPath,
    JSON.stringify({
      schemaVersion: "filename-rename-map-v1",
      matterId: "",
      entries: [{ kind: "file", dir: "../evil", originalName: "a.txt", sanitizedName: "b.txt" }],
    }),
  );
  assert.throws(() => restoreTreeNames({ root: badVault, mapPath: badPath }), /filename_map_bad_entry/);

  // 状态不匹配：盘面名已被挪走 → 具名拒。
  const root = makeRoot("mismatch");
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "13800138000.txt"), "synthetic-q");
  const mapPath = join(makeRoot("mismatch-vault"), "rename-map.json");
  await sanitizeTreeNames({ root, mapPath });
  const moved = join(root, "【手机号A】.txt");
  assert.ok(namesOf(snapshot(root).keys()).has("【手机号A】.txt"));
  rmSync(moved);
  assert.throws(() => restoreTreeNames({ root, mapPath }), /filename_restore_state_mismatch/);

  // 目标已存在：原名位被占 → 具名拒。
  const root2 = makeRoot("target");
  mkdirSync(root2, { recursive: true });
  writeFileSync(join(root2, "13800138000.txt"), "synthetic-r");
  const mapPath2 = join(makeRoot("target-vault"), "rename-map.json");
  await sanitizeTreeNames({ root: root2, mapPath: mapPath2 });
  writeFileSync(join(root2, "13800138000.txt"), "recreated");
  assert.throws(() => restoreTreeNames({ root: root2, mapPath: mapPath2 }), /filename_restore_target_exists/);
});

// ─── 开关矩阵：filename_redact 关 = 特性不跑 ─────────────────────────────────

test("filename sanitize honors the canon switch (filename_redact off = no-op)", async () => {
  const root = makeRoot("switch");
  buildTree(root);
  const original = snapshot(root);

  const { receipt, map } = await sanitizeTreeNames({
    root,
    canonOptions: { disable: ["filename_redact"] },
  });
  assert.equal(receipt.enabled, false);
  assert.equal(receipt.changes.length, 0);
  assert.equal(receipt.scannedFiles, 0);
  assert.equal(map.entries.length, 0);
  assert.deepEqual(namesOf(snapshot(root).keys()), namesOf(original.keys()));
});
