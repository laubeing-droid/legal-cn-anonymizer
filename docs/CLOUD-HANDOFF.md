# 云端接手说明 — 分支 `codex/cloud-anonymizer-optimization`

> 2026-12-29。本分支是 legal-cn-anonymizer 的施工分支，交云端 Codex 全面优化。
> 内容 = 本机截至 2026-12-05 的最新完整可施工代码 + 同日未走完门禁的票43–47 增量 + NER 权重 + 研究材料。
> **本机没有做任何优化**；这里只负责把基线交清楚。研究材料见 `research/README.md`。

## 1. 分支与基线

- **本分支 = `f051f21` + 六笔交接提交**（前四笔承载内容，第五笔只补实测数字，第六笔补研究材料）。
- `f051f21`（本地分支 w2a-postrace 的尖端，2026-12-05）：一条线性主链，自下而上是
  上游 vault-engine `24afa4d` → V42（feat/s0-s12-local-egress）→ 四波等价实现 → 波5 → 赛后票 26–42。
  到 `249ecf0`（票37）为止的历史已在 `origin/w2a-postrace` 公开；**票38–42 五笔是本次首次公开**。
- `origin/main` = `f34e532`（2026-12-20），与本链的分叉点是 `8813832`；main 上只多一笔许可证切换（MITNC-1.0）。
  **本分支没有动 LICENSE**（仍是分叉点时的 Apache-2.0，blob `51e18003`）。往 main 合并时以 main 的许可证为准——不要在本分支改 LICENSE。
- `upstream` 是第三方仓（fishonbike/vault-engine），本仓从不向它推送。

交接提交（自下而上）：

| SHA | 内容 |
|---|---|
| `0a59a58` | 票43–47 未提交增量，按字节原样保全（未经五门，见 §5） |
| `9c8e6ec` | NER 引擎权重经 Git LFS 入仓（来源口径见 §4） |
| `032fa94` | 研究材料入仓（`research/`） |
| `65a29cbb` | 接手说明（初版） |
| `a92a6e0` | 补入 r2 轮串行全量与 bench 实测数字（仅文档） |
| 本文件所在提交 | 产出 2 的纯数学研究副本及其索引（仅 `research/` 与本文档） |

## 2. 取件

```bash
git clone --single-branch --branch codex/cloud-anonymizer-optimization https://github.com/laubeing-droid/legal-cn-anonymizer.git
cd legal-cn-anonymizer
git lfs install
git lfs pull        # 152,835,832 字节的 NER 权重；不拉则依赖 NER 的测试全部 model_unavailable
```

取回后核对：`models/ner-cn-v3/model_int8pc.onnx` 的 SHA-256 应为
`22182b3d3b7230ddd0a52eb4762a091466ca0493caa6e4547b465d43fde0546f`——与资产清单的钉值、与 LFS oid 是同一个值。
不装 LFS 直接 clone，这个路径会是一个三行的指针文件。

## 3. 代码在哪、怎么跑

- **当前产品是 TypeScript 引擎 `packages/engine`**（Node ≥ 26，TypeScript 5.9.3，ESM）。
  **仓根没有 package.json**，所有 npm 命令都在 `packages/engine` 下执行。
- 根目录 `README.md` / `README.zh-CN.md` 是上游 fork 的旧产品页，讲的是 Python 旧线，**不代表现状**。
  现状的权威台账是 `docs/construction/S0-S12-STATUS.md`（同步有 `.json`），按票号从文件末尾往上读最新。
- Python 旧线（`src/legal_anonymizer`、`tests/`）仍在仓内，是上游遗留加早期 V42，按既定计划退役归档；CI 目前只跑它。

```bash
cd packages/engine
npm ci
npm run build                 # tsc → dist/；CLI 入口是 dist/cli/lca.js
node dist/cli/lca.js help
```

- **CLI 命令**：`scrub`（文本/DOCX/DOC/PDF/XLSX/XLS/Markdown，默认轻档先遮再发，`--mode` 换样式）、`restore`、`review`（本机复核面板，扫描件同时出识别文本稿）、`clip`、`mask-image`、`mcp`、`rules`、`lapx`、`doctor`。
- **退出码**：0 成功；1 运行失败或交付检查拦截；2 用法错；3 未授权（事项不存在）；4 忙（事项锁/端口占用）；5 后端不可用（NER worker 失败或缺模型——硬失败，绝不静默放行）。
- **程序入口**（`exports`）：`.` → `dist/index.js`（引擎 API），`./dsh` → `dist/dsh.js`（DSH 宿主插件，同进程直调），`./mcp` → `dist/mcp/stdio.js`。
- **源码布局**：`src/engine.ts`（主干与跨度合并）、`src/ner/`（worker 与分段）、`src/ocr/`、`src/face|seal|signature|barcode/`（感知站）、`src/review/`（复核面板与视觉轨）、`src/verify/`（独立复扫与交付判定）、`src/writeback/`（docx / word97 / xls97 / pdf-replace / spreadsheet / text / cfb）、`src/rules/`、`src/priority.ts`（三级优先链）、`src/ledger/`（代号账本）、`src/mcp/`、`src/gateway/`、`src/dist/`（模型分发面）。`tools/` 约 72 个工具，`eval/` 评测，`test/` 约 94 个测试文件。

## 4. 模型与本地专属边界

- **随仓模型**（普通 git 对象）：PP-OCRv6 检测/识别、方向分类、YuNet 人脸 ×4、印章检测、签名检测、Noto Sans SC 字体、OCR 字典。清单与许可见 `models/manifest.json` 与 `THIRD_PARTY_NOTICES.md`。
- **NER 主模型** `models/ner-cn-v3/model_int8pc.onnx`：走 Git LFS。引擎对它逐文件复核 SHA-256，缺失或不符即 `model_unavailable` 硬失败，规则通道照常工作，不会静默放行。

**NER 权重的来源与许可口径——两份并列，各自如实：**

1. `models/ner-cn-v3/manifest.json` 的 `source` 字段写于 **2026-11-25**，原文认定：该权重是随某第三方商业法律文书脱敏工具分发的私有训练资产，公开再分发授权待定，在授权归档前仅限本地。该文件本次**未改动**，原文保留。
2. **2026-12-29 业主确认**：该权重（152,835,832 字节，SHA-256 `22182b3d…54e6f`）为其自训模型、已具公开再分发权，并明确授权经 Git LFS 随本分支公开。

本仓没有为第 2 条出具或引用任何第三方授权文件，仓库 LICENSE 未改动。接手方如需对外再分发该权重，请自行核验许可链。

- **环境变量**：`LCA_VAULT_ROOT`（私有库根：码表、复核记录、签名密钥都落在这里；不设则落在包目录旁的 `data/`）、`LCA_RELEASE_CHANNEL`、`JUSCITE_ANONYMIZER_VAULT`。
- **只在本机存在、仓里没有**：工作区级门禁工具（品牌扫描、五门执行器、回归驱动）、真实文书语料及其一切衍生（从未入库）、交付安装包、`.gitignore` 排除的 `models/ner/` 与 `packages/engine/施工门禁/`（测试草稿）。

## 5. 测试与门禁

```bash
cd packages/engine
npm run build
npm run test:serial              # 门禁口径：串行全量。预期 exit 1——基线本来就有红，见下
npm test                         # 并发全量，本机迭代用；并发下 NER 有偶发僵死，已给每个测试烤进 180 秒超时
npm run test:iso -- "<pattern>"  # 隔离复跑单个文件，用来判偶发
npm run bench                    # 五个数：docx 单件秒 / 内存 p95 MB / 千字 p95 ms / PDF 双层 p95 秒 / xlsx p95 秒
npm run gate                     # 规则正典门
npm run eval:v42                 # v42 合成基准
```

- **通过标准不是全绿。** 基线有 20 支已知失败，登记在 `docs/construction/BASELINE-REDS.json`。判法 = 失败名单全部落在台账内、新增 0。台账之外的任何失败都是回归。
- 没有模型时分母没有意义：依赖 NER 的测试会以 `model_unavailable` 失败。先 `git lfs pull`。
- 本机验收全部在 **Windows** 上做。Linux 上整套没跑过；剪贴板、junction、Word COM 相关的测试可能因平台而异。

**本分支尖端实测（2026-12-29，Windows 10，Node 26.13.1，NER 权重在位）**

| 门 | 结果 |
|---|---|
| build | exit 0，零 TS 错误 |
| 定向测试（票43–47 新文件 + 受影响的票33、38，共 7 个文件） | 27 / 27 通过 |
| 模型指纹门（清单 5 个文件） | 全部一致 |
| 品牌门禁 | 0 命中 |
| 串行全量 `npm run test:serial`（r2 轮） | **647 pass / 666 total / 19 fail / 0 cancelled / 0 skipped**，耗时 26.3 分钟。18 支在台账内，**1 支台账外新红**（见表下） |
| `npm run bench`（r2 轮，紧接串行全量之后） | docx 单件 **10.059 s，压线超门**（门 10 s）；内存 p95 430.1 MB、千字 p95 1573 ms、PDF 双层 p95 2.456 s、xlsx p95 5.606 s 四数门内 |
| `npm run bench`（同机同码随后单独复测） | **五数全部门内**（`withinAllGates=true`）：docx 9.111 s、内存 p95 414.4 MB、千字 p95 1159 ms、PDF 双层 p95 2.841 s、xlsx p95 4.769 s |

对照：`f051f21` 在 2026-12-05（票42 轮）是 **638 pass / 652 total / 14 fail**，14 支全在台账内。票43–47 往全量里加了新测试，分母相应变大；轮与轮之间不相加。

关于 bench：两轮的五个数都比 12-05 票42 轮慢 20%–60%（docx 7.36 s、千字 978 ms、xlsx 3.79 s），且五数同向。成因**未归因**——可能是当天机器负载，也可能是票43–47 在检测链上多出的处理；请在你们的机器上重测后再下结论。

**票43–47 带进来的一支真实新红（如实记，不要抹平）：** `engine scrubText: 折行名不丢 end to end through the engine`（`ner-pipeline.test.ts`）。
该测试断言被换行折断的机构名仍被识别为**单一跨度**并整体替换；票43 的新逻辑把跨行/跨制表符的替换跨度**按间隙拆成两片**——两者直接冲突，测试文件本身没有被票43–47 改动。
这支新红首次出现在 r1 轮模型仍在位时；r2 轮（独立工作树、权重在位、未受扰动）确定性复现——全量 19 支失败里它是唯一的台账外新红。
这是未走完门禁的增量留下的未决项，需要接手方裁定：改测试接受拆分，还是重审票43 的拆分规则。

**作废的一轮：** r1 轮串行全量跑到 458 pass / 19 fail 时，因我在该工作树上切换分支、模型文件被移走而受到污染，已中止；它的数字不作任何结论，只保留了上面那支新红首次出现时的模型在位状态。

- CI（`.github/workflows/ci.yml`）只在 main 的 push 与 PR 上跑 Python 单测；**TS 引擎没有 CI**。往本分支推代码不会触发任何 workflow。

## 6. 已知缺口——优化从这里下手

已量化、未解决的：

1. **扫描件进面板慢**：47 页真件 498 秒（门 180 秒）。票41 把合成 47 页件的首页就绪从 48.0 秒降到 32.0 秒；真件值仍 UNKNOWN。
2. **表格吞吐线性**：检测约 8 毫秒/唯一格；3000 行 / 15005 格实测 95.8 秒，约两万格超 180 秒。真件 xlsx 2426 秒仍打不开面板。
3. **视觉轨的框**：原来把 NER 跨度映射成整条 OCR 行的遮盖框，姓名与金额日期同行会一起被遮、再被守恒门拦下。票47（本分支增量）改为按跨度份额取框——未走五门。
4. **二维码库没有回退**：zxing-wasm 用 `fetch(file://)` 读本地 wasm，没有同步回退，一次 fetch 失败整单识别失败。票41 实测撞过一次，隔离复跑通过，判为环境瞬态。
5. **NER 召回**：v42 合成基准（27 样本）总召回 55/98、人名 23/34、机构 11/21、地址 3/18（`packages/engine/eval/results/v42-ts.json`）。人名是硬短板；蒸馏线为此而设，见 `research/distillation/`。
6. **真件六条收口线全部未验证**（语料已不在）：事故 6/50、docx 出成品 7/15、.doc 4/16、文本 PDF 2/4、xlsx 0/1、人工道 9/10 导出且 4 份动作超预算。合成件通过不等于真件通过。
7. **20 支基线红**：12-01/02 大重构之后没人裸跑全量留下的欠账——NER 管线 E2E 簇、CLI clip 真实剪贴板 ×5、vault-path 签名临时写、review HTTP 稳定码等。多为并发偶发，隔离下大半是绿的。
8. **已被实测否决、别重试**：按 token 预算扩大 NER 装批——三种文本都变慢且置信度偏差最大 0.039，已回退并验证与基线逐位相同。

## 7. 规则

根目录 `AGENTS.md` 的硬规则继续有效，本分支新增的内容同样受约束：只用合成材料、不把敏感原值写进日志或回执、无网络无运行时下载、原件只读、金额与法律日期不得静默改动、不得宣称完全匿名、识别器不给自己判卷、扫描件/低置信/发布模式必须人工复核并签署、竞品品牌不得进入代码/命名/注释/文案、不引入 AGPL。

## 8. 没带上来的本地资产（登记，不是遗漏）

- **产出 2 只以纯数学副本入仓**：工作区原件《技术细节细化》逐节嵌入第三方商业产品经逆向取证得到的内部机制，属第三方私密信息，原件不入公开仓。入仓的 `research/distillation/20261124_数学产出2-技术细节细化-纯数学副本.md` 只保留自有数学（Lean 定义、定理、证明义务、算法），48 处第三方指称已删改；清单在该副本文末附录与 `research/README.md`。
- **十月 Python 单元分支 10 笔**（w2a-u03 / u09 / u15 / u16 / u18 / w4-u21 / u32 / u36；f37–f44 公共面与 f10 静态加密；+9069 行；基于 `5b33fc1`，从未并入主链）：属待退役旧线，比主链晚段早一个月。
- 两个旧独立分支：`codex/juscite-owner-storage-20261110`（`f3de4dc`，1 笔）、`jusbench/archive-20260916-a`（`8882a86`）。
- 主工作树 46 项未提交研究改动（评测与诊断工具，2026-12-01/02）：业主指示不动。
- 真实文书语料及其衍生：从未入库。
- 另一个数学仓里的 ReLU 形式化（ReLUApprox / ReLUFamily / TrainedDecisionRealization）：属别的仓，未复制。
