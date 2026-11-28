# @legal-cn-anonymizer/dsh-bundle

legal-cn-anonymizer 的 **DSH bundle 四件套**（服务 + defineTool + fetch.register +
client panel），样板 = juscite-engine `packages/juscite/{cases,redaction}`（issue #10
Part A「anonymizer = DSH bundle 形态」落点；模块化铁律 2「独立能力域替换件」正例）。

## 能力面（同进程直调 TS 引擎为首选，公开 CLI 子进程为回退；票24 旧仓融合）

| 面 | 内容 |
|---|---|
| 服务 | `createAnonymizerService(config)`：scrub/rehydrate 各一次一发。首选 = 宿主进程内直调 TS 引擎（`<anonymizerRoot>/packages/engine/dist/index.js` 的 `createLocalAnonymizerService`，零子进程）；回退 = spawn `pythonLauncher -m legal_anonymizer` stdin→stdout 管道。两路面同契约：旧仓 token 面（EMAIL_1/PHONE_1/P-n1/…）+ `*.map.json` 旧 schema + 退出码 0/3/6，下游零改动。映射 map/report 由 anonymizer 侧直写本侧 vault 目录——**身份映射永不出 anonymizer 侧**（安全边界 #2 不重开） |
| defineTool | `pii_scrub_text`（文本脱敏）/ `pii_rehydrate_text`（假名文本回填；mapHandle 闭集 + vault 目录 containment，拒任意路径读） |
| fetch.register | `/api/legal-cn-anonymizer/{state,scrub,rehydrate}`——**双宿主探测**：Juscite runtime 宿主服务键闭集无 connection → try/catch 具名跳过（不静默近似）；DSH 生态 Loader 上同路径真挂 |
| client panel | `exports["./client"]`（`window.__ModuleLoader__.load` wire，dsh-context@0.86.0 形状）：侧栏「隐私脱敏」说明页 + `pii_scrub_text` 工具卡视图，只消费 `ds-*` 语义令牌 |

## 渠道声明

`dsh.channel: "public"`（2026-11-28 宿主侧 TICKET-DSH-WIRE-GAPS-20261128 起必填：
无声明/非注册渠道 = 具名拒装 fail-closed；注册闭集 public/controlled）。

## 诚实边界

- 正则层离线兜底口径：身份证号/手机号/银行卡/邮箱等结构化实体可命中；
  **姓名等 NER 实体不保证命中**（NER 权重不随包，姓名覆盖 = REVIEW_REQUIRED
  人工复核兜底）。
- 永不输出 SAFE / 100% ANONYMIZED（NOTICE 状态枚举声明同源）。
- 退出码契约（公开文档）：0 ok / 3 degraded / 6 存在未回填假名 / 其余 error。
- 引擎 dist 在场但 import 失败 = 具名 503（fail-closed），不静默退回 CLI
  掩盖构建问题。

## Config（patch 行 config → env 兜底）

| 键 | 缺省链 |
|---|---|
| `anonymizerRoot` | config → `JUSCITE_ANONYMIZER_ROOT`（同进程预检：`packages/engine/dist/index.js`；CLI 回退预检：`src/legal_anonymizer/__init__.py`） |
| `pythonLauncher` | config → `JUSCITE_PYTHON_LAUNCHER` → win `py -3` / POSIX `python3`（仅 CLI 回退路径） |
| `vaultDir` | config → `JUSCITE_ANONYMIZER_VAULT` → `~/.legal-cn-anonymizer/dsh-vault` |
| `timeoutMs` | config（缺省 120000；仅 CLI 回退路径） |
| `policy` | config（旧仓 scrub 力度，缺省 balanced） |

## 验收（juscite 侧探针）

`probes/probe-b10-anonymizer-dsh-bundle.mjs`（juscite 仓）：S1 合成夹具段（默认跑，
bundle 形状在批2-01 宿主真实装载 + stub CLI 全链）+ S2 真仓段（`JUSCITE_PROBE_
ANONYMIZER_ROOT` 显式开启：真 bundle 装载（渠道声明齐备过新闸）+ 同进程直调
真 TS 引擎 scrub→rehydrate 文本面往返）。
