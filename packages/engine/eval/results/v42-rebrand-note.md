# v42 基线换芯注记（票 F6 · 2026-11-29）

业主裁决 A1=清掉重生成：v42 冻结夹具里三处合成公司名与某竞品品牌字样撞名
（doc 103 的 4 字建工名、doc 108 的 17 字「城市+科技集团+分公司」全名、旧仓
Python 测试的 4 字集团名——旧字面见 git 历史版本，本注记不复述），全部改为
中性合成名，受影响的评测报告从改名后的冻结集重新生成。
**数字变化=输入面改名所致（换芯），非引擎变化。**

## 改名（等长替换，保持字符数与偏移不变）

| 夹具 | 旧 | 新 | 出现处 |
|---|---|---|---|
| doc 103 `adversarial-org-shortname` | 含品牌字样的 4 字建工名 | `云岭建工` | 文本+gold surface |
| doc 108 `adversarial-nested-org` | 含品牌字样的 17 字嵌套全名 | `苏州云岭科技集团有限公司无锡分公司` | 文本+gold surface |
| 旧仓 tests/recognizers/test_production_heterogeneous_v42.py | 含品牌字样的 4 字集团名 | `云岭集团` | 测试输入文本 |

零撞名检查：`云岭` 在改名前的全部夹具/测试/规则词典中零命中（`临江` 已被 e2e
场景 `临江建设有限公司` 占用故弃用）；等长（4/17/4 字符）保证 maskedSensitiveChars
与偏移类计数可比。

## revision 重钉（双哈希留痕）

- 旧 revision（LF 规范形）：`146cff21d12ff455af97279715ac189ceb60d7a104d644ed2e6b7a7ef753f71a`
- 新 revision（LF 规范形）：`9916ed807f73aa068d501d7e049a9f486676281a4c5b45f19d3b8d7122748a55`
- 夹具以提交 LF 字节形落盘，故 parity 记录 fixtureIdentity 三哈希同值：
  pinnedRevisionSha256 = datasetRevisionSha256 = rawWorkingTreeSha256 = `9916ed80…8a55`；
  两面报告哈希各自钉在 parity 记录（pythonReport.sha256 / typescriptReport.sha256）。
- 钉点更新三处：`packages/engine/eval/fixtures/v42-cnrules-parity.json`、
  `packages/engine/eval/fixtures/v42-release-ts.json`（dataset_revision_sha256）、
  `packages/engine/test/eval-v42-ruler.test.ts`（PINNED_REVISION）。

## 新旧数字对照（精度逐项不变；延迟/内存为运行抖动）

| 报告 | 指标 | 旧（146cff21） | 新（9916ed80） | 变化 |
|---|---|---|---|---|
| v42-parity-python.json | overallRecall | 9/98 (0.0918) | 9/98 (0.0918) | 无 |
| | personRecall | 0/34 | 0/34 | 无 |
| | perCategory | contact 9/15, id 0/3, location 0/18, org 0/21, project 0/7 | 同左 | 无 |
| | maskedSensitiveChars / fpr | 160 / 0 (0/870) | 160 / 0 (0/870) | 无 |
| v42-parity-ts.json | 全部精度字段 | 与 python 面逐字段一致 | 与 python 面逐字段一致 | 无（parity allMatch=true） |
| v42-ts.json（引擎基线） | overallRecall | 55/98 (0.5612) | 55/98 (0.5612) | 无 |
| | personRecall | 23/34 (0.6765) | 23/34 (0.6765) | 无 |
| | perCategory | contact 15/15, id 3/3, location 3/18, org 11/21, project 0/7 | 同左 | 无 |
| | maskedSensitiveChars / fpr | 414 / 0 | 414 / 0 | 无 |
| | latency p50/p95 / peakRSS | 21.5/60.3 ms / 495.5 MB | 17.8/45.8 ms / 494.8 MB | 抖动 |
| eval/results/v42/gliner.json | overall（scope person/org/location） | 22/73 (0.3014) | 22/73 (0.3014) | 无 |
| | person / org / location | 9/34 (0.2647) / 8/21 (0.381) / 5/18 (0.2778) | 同左 | 无 |
| | fpr | 0.06 (71/1184) | 0.06 (71/1184) | 无 |
| | p95 延迟 | 275.0 ms | 245.0 ms | 抖动 |

改名面在旧轮为双方均未检出的 org gold（cnrules org 0/21、竞速引擎 org 漏检保持），
且等长替换不改字符计数——精度数字逐项不变与机制一致。

## 其他如实记录

- `eval/results/v42/competition.md`（竞速报告，无品牌命中、不在票面 9 处内）引用的
  竞速引擎精度数字与重跑一致，仅 p95 延迟列（275.0）先于本次重跑——留作历史
  竞速记录未重生成。
- `eval/fixtures/v42-synthetic.manifest.json`（冻结集 provenance，revision
  146cff21 + 逐文档哈希）：逐文档哈希的生成公式不在仓内任何脚本中，无法不编造地
  重算，故整文件保持原样作为历史冻结记录；活动钉点=上列三处。待业主发话是否补
  生成器或废弃该文件。
- seal-revalidation.json：台账行标签去掉机制捐赠方品牌字样改中性描述（机制来源指向
  聚合台账 A6 行）；brandScan 注记更新为本次清掉重生成后的扫描状态（379 文件 /
  hitCount 0）。其余数字为票 19 验收会话实测原值，未改动。

## 命令留痕

```
py -3.12 eval/evaluate_release.py --config packages/engine/eval/fixtures/v42-cnrules-parity.json \
  --dataset eval/fixtures/v42-synthetic.jsonl --no-llm \
  --output packages/engine/eval/results/v42-parity-python.json   # 旧栈 Python 面
py -3.12 eval/evaluate_release.py --config eval/fixtures/v42-gliner.json \
  --dataset eval/fixtures/v42-synthetic.jsonl --no-llm \
  --output eval/results/v42/gliner.json                          # 旧栈竞速评测（既有脚本，零新 Python 代码）
npm run eval:parity    # TS cnrules 面 + parity 记录重钉（allMatch=true, exit 0）
npm run eval:v42       # TS 引擎基线（exit 0）
```

## 附录 · F6 收口轮（2026-12-01）：来源注记行残留 8 处清零

首轮 rebrand（64d3ec4）清掉票面 9 处后，品牌门禁仍余 8 处命中——全为
`*-revalidation.json` 留数工件里的台账行/来源注记文本（docx-revalidation.json×5、
image-revalidation.json×1、ner-revalidation.json×1、dualform-revalidation.json×1），
与上节 seal-revalidation.json 同一性质（铁律 2 字面张力）。本收口轮按同款中性口径
改写：品牌字样一律替换为「台账 <行号> 行机制捐赠方」指针（B1/B4/A12 各行，行内
捐赠方列即原机制出处，语义零丢失）；dualform-revalidation.json brandGate 注记里
对旧撞名公司名的引用改为「旧品牌撞名合成公司名」措辞。各文件历史扫描快照数字
（hitCount 7 等）为该轮会话实测原值，按留数惯例不回改。改动仅 4 个 JSON 的注记
文本 + 本附录，零代码、零依赖、零评测输入变化——v42 冻结集与上节钉值不受影响。
品牌门禁复跑：421 文件 / hitCount 0 / exit 0（票面要点⑥达成）。
