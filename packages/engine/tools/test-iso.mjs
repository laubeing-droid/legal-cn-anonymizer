// 门禁隔离复跑器：test 门遇台账外新红时，把新红测试名拼成 --test-name-pattern 正则，
// 低负载单独复跑（非匹配测试跳过），以区分「并发资源偶发」与「真新增失败」。
// 用法：npm run test:iso -- "<正则>"（也接受 npm_config_test_name_pattern 环境变量，兼容 npm 是否透传 -- 传参）。
// 注意：--test-name-pattern 配目录入口（test/）不向下传播（node v26.13.1 实测），必须显式列文件。
// 判据（fail-closed）：任何测试级 not ok = 真失败 exit 1；仅剩「跳空钩子」文件级 not ok
// （全文件测试被 pattern 跳过后，after() 无条件 dispose 未初始化对象，failureType=hookFailed）= 放行 exit 0。
// 无 pattern 即 exit 2，绝不静默退化为全量跑。
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";

const pattern = process.argv[2] ?? process.env.npm_config_test_name_pattern ?? "";
if (!pattern) {
  console.error("test-iso: no pattern given (argv[2] or npm_config_test_name_pattern); refusing to run the full suite silently");
  process.exit(2);
}
const files = readdirSync("test").filter((f) => f.endsWith(".test.ts")).map((f) => join("test", f));
const child = spawnSync(process.execPath, [
  "--test", "--test-reporter=tap", "--test-timeout=180000", "--test-force-exit",
  `--test-name-pattern=${pattern}`, ...files,
], { stdio: ["ignore", "pipe", "pipe"] });
const out = (child.stdout?.toString() ?? "") + (child.stderr?.toString() ?? "");
process.stdout.write(out);

// 顶层 not ok 条目（行首锚定；块内缩进的子条目不算），逐块看 failureType。
const badTests = [];
const badFiles = [];
const hookFiles = [];
const blocks = out.split(/^not ok /m).slice(1);
for (const block of blocks) {
  const name = /^(\d+) - (.+)$/m.exec(block)?.[2];
  if (name === undefined) continue;
  const head = block.slice(0, block.indexOf("\n"));
  if (/\.test\.ts$/.test(head.trim())) {
    if (/failureType: 'hookFailed'/.test(block)) hookFiles.push(name);
    else badFiles.push(name);
  } else {
    badTests.push(name);
  }
}
const crashed = (child.status ?? 1) !== 0 && badTests.length === 0 && badFiles.length === 0 && hookFiles.length === 0;
if (badTests.length > 0 || badFiles.length > 0 || crashed) {
  console.error(`\ntest-iso verdict: REAL FAILURE — badTests=${badTests.length}(${badTests.join("; ")}) badFiles=${badFiles.length}(${badFiles.join("; ")}) crashed=${crashed} childStatus=${child.status}`);
  process.exit(1);
}
console.error(`\ntest-iso verdict: PASS — matched tests all green in isolation${hookFiles.length > 0 ? `（${hookFiles.length} 个跳空钩子文件不计）` : ""}`);
process.exit(0);
