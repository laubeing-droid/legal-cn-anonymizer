# Windows 本机复核与识别

## 原件和收件副本逐一对照

独立出题者在未接触识别实现时给出十份合成文书及逐处标注。使用 [冻结原稿](secret.json) 与 [摘要](SHA256SUMS)。仅第一轮能看作未见材料。每份启动独立进程，使用原生模型，自动按建议生成测试副本。独立脚本另读 UTF-8 字节，规范化空白并检查残留，按原件出现次数核对保留词。字面搜索不能发现只露出半个地址，须同时检查每个目标的完整区间。角色代号可能增加角色词次数，详见读回记录。

| Linux 云机，固定两颗逻辑 CPU | 完整覆盖 | 目标以外多遮字符 | 收件副本仍有完整目标 | 保留词少了几处 |
| --- | --- | --- | --- | --- |
| [52da20da 首测](first.jsonl) · [读回](first-readback.json) | 64/68 | 33 | 2 | 2 |
| [修订后重放](retest.jsonl) · [读回](readback.json) · [实际副本](copies/) | 68/68 | 1 | 0 | 0 |

首轮漏掉两处业务编号、两处地址末端。修正引导词、楼层后单位、仲裁机构与分支机构等边界。保留原标注中存在子串嵌套的角色词，按字面出现共 85 次。旧两组重放见 [75 处](old/blind.jsonl) 和 [60 处](old/frozen.jsonl)，分别多遮 0、1 字。[v42](v42.json) 为历史开发集，仍有 3 处未命中。不可从这些数字推算真实办案漏遮率。

第 9 份的「致」既可能是称呼，也可能属于机构名。自动版仍多遮这一字。[实际操作](manual/before-sign.png) 中选择「左侧少遮一字」，确认、签署下载后再从历史下载。[收件文书](manual/reviewed.txt) 保留称呼，8 处均无残留，原件未改，[两份下载相同](manual/result.json)。仅验证云机 Chromium 的本机工作台。另见[逐字调整、撤销重做及限制](../adjust/README.md)。

```sh
p=docs/field-trials/desktop/identity
(cd "$p" && sha256sum -c SHA256SUMS && python3 readback.py copies)
(cd packages/engine && npm run build)
out=$(mktemp -d)
taskset -c 0,1 python3 docs/field-trials/desktop/score.py "$p/secret.json" --outputs "$out"
python3 "$p/readback.py" "$out"
```

## 扫描与长短行

同机双核，运行引擎 tools/bench-visual.ts 47。合成扫描件 47 页，每页四框。三次文字、判断、坐标摘要及框数完全相同。以下是单次全件准备耗时，不含人工复核、签署或导出。

| 策略 | 首页可复核 | 全部 | CPU 时间 | 峰值 MiB |
| --- | ---: | ---: | ---: | ---: |
| [52da20da](mixed/scan-old.jsonl) | 7.413 s | 76.146 s | 141.831 s | 1609 |
| [视觉任务也让实体识别使用两线程](mixed/scan-new.jsonl) | 6.816 s | 92.820 s | 169.127 s | 1550 |
| [双核视觉任务为 OCR 留一核](mixed/scan-final.jsonl) | 6.974 s | 83.004 s | 150.219 s | 1600 |

最终仍比基线慢 6.858 秒。混合长段与短行时，若可减少至少 1024 个填充位置且达到整批的 40%，拆开推理，保留全部行。不同批次形状可能改变量化输出，不能假定所有文档都等价。[分段计时](mixed/) 含早期试验，不作为最终安装版性能承诺。
