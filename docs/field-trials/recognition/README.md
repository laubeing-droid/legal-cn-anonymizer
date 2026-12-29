# 识别与复验

## 能直接复现的同机对照
在 Linux 云主机用 Node 26.15.1，把进程限在逻辑核 3，基线取 6bbc83d，候选取 e601358。两个目录用同一份脚本、依赖和模型。每个进程在收到真正的本地 ONNX 结果并核对模型 SHA-256 后才记录。脚本只构造合成数据。原文、代号表和模型文件不写进结果。

从仓库根目录运行，先取齐真实 LFS 模型，并在 packages/engine 安装锁定依赖。其他机器可把两处 3 改成相同的可用逻辑核。

```sh
set -eu
base=$(mktemp -d)
git archive 6bbc83d packages/engine/src packages/engine/package.json packages/engine/rules | tar xf - -C "$base"
ln -s "$PWD/models" "$base/models"
ln -s "$PWD/packages/engine/node_modules" "$base/packages/engine/node_modules"
mkdir -p "$base/packages/engine/tools"
cp packages/engine/tools/trial-recognition.ts "$base/packages/engine/tools/"
(cd "$base/packages/engine" && taskset -c 3 node tools/trial-recognition.ts)
cd packages/engine
taskset -c 3 node tools/trial-recognition.ts
node --test --test-concurrency=1 --test-force-exit test/mandatory-terms.test.ts test/ner-pipeline.test.ts test/checksum-candidate.test.ts
```

同一进程依次输入短问题、36 条合成约定、原样重复、只改一处金额、重复改后版、再取前一版。每步比较输出、每个命中区间及分数、成品复验结果的摘要，两个版本的 6 组摘要全部相等。第二个进程内的引擎只查显式指定词的 8 例，涵盖空格、换行、零宽字符、跨页等。initial 文件是实施批次复用后的首次采样，baseline 和 candidate 是合并上下文及角色调整后的再次采样。初次脚本未单列复用次数。

|步骤|初次基线 → 候选，毫秒|再次基线 → 候选，毫秒|再次候选实际推理 / 复用批次|
|---|---:|---:|---:|
|冷启短句|2482 → 2700|3591 → 6565|1 / 0|
|首读 1260 字|6746 → 5503|10402 → 19328|6 / 0|
|不变|4677 → 21|8929 → 43|0 / 6|
|改一处金额|5921 → 2753|9294 → 7245|2 / 4|
|再读修改稿|6246 → 22|16686 → 117|0 / 6|
|回到前稿|4674 → 14|15091 → 99|0 / 6|

同机还有其他作业，尤其再次采样有并行扫描件处理，冷启和首读明显退步，不能断言首读优化。再次采样进程最高常驻内存为基线 449、候选 451 MiB。改一处时 CPU 时间从 7293 到 3065 毫秒。采样量不足以量化低配实机的 p95。未用收费服务，未计人工、购置和电费，不能声称总成本降至千分之一。

仅给绑定同一个在用事项台账的引擎复用。内存里至多 64 批，每批至多 256 个候选，只存整批有序内容摘要、相对位置、类别与分数。变更导致重分批时可能整批重算。每轮仍查边界、规则、角色与输出。更换台账、重启引擎不复用。代号、审阅和外发批准不缓存。这里的 reopened 是同一进程再次输入，真正重启由测试另验。

8 处预先标记的必遮内容，基线完整遮盖 6，漏 2，完整且逐字可还原 1。候选均完整遮盖并可逐字还原。两版标注外字母、汉字和数字的误改均为 0，均有 8 件仍需复核，均未外发。该组为开发者设计的针对性回归，不能推断真实未脱率。工作簿测试另以 ExcelJS 重开副本、核对横竖相邻格和未参与的同值格，校验原件哈希、还原、缺一片拒写及相邻金额日期。

## 旧回归

- checksum-candidate 原期望未校准模型可自动确证。现分别检查未校准先遮和匹配有效校准才可确证。
- ner-pipeline 原期望未审草稿出现可还原的姓名代号。现另走完整人工确认路径检查原被告代号、手机号与逐字还原。草稿的姓名仍遮盖且需复核。
- rules-canon 的字段全集、开关矩阵两项依赖独立的 20261126_字段宇宙-v1.md。工作区、可见分支文件树与本仓可达历史未找到该输入。保留原断言及失败，禁止从待测规则生成所谓独立真值。
