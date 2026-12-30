# 收件人复开两份嵌图文书

**两份冻结原件按默认建议重新签署后均通过本组复开检查。** 打开[最新 Word 副本](copies/default/arbitration.docx)和[最新 Excel 副本](copies/default/retainer.xlsx)核对。未填写指定词。此前 Excel 签署失败和 A2 残留的记录均保留在下表。仅供合成验收。

| 轮次 | 签署与重启复取 | 独立复开 |
| --- | --- | --- |
| [首轮](evidence/default.jsonl) Word 默认 | 12 组确认，54.133 秒下载，重启后再次下载字节相同 | [通过](evidence/default-readback.jsonl)。跨行机构、表格、页眉页脚、隐藏文字、批注及元数据等 11 个标记未找回，5 项保留。收据图姓名的 1,677 个原墨迹像素全黑 |
| 首轮 Excel 默认 | 12 组确认，签署时报 `review_request_failed`，未下载 | 失败 |
| [修复后](evidence/retry.jsonl) Excel 默认 | 12 组确认，15.654 秒下载，重启复取字节相同 | [失败](evidence/retry-readback.jsonl)。11 个完整标记及预标两个片段未找回，追加检查查出 A2 仍有名称首两字。未将该输出列为合格副本 |
| [修复后](evidence/specified.jsonl) Excel 指定完整公司名 | 13 组确认，20.936 秒下载，重启复取字节相同 | [通过](evidence/specified-readback.jsonl)。9 项文字、数值、日期及公式缓存保留，工作表和列的隐藏状态保留。图中姓名的 2,170 个原墨迹像素全黑 |
| [补全后](evidence/multi-default.jsonl) Word 默认 | 12 组确认，23.315 秒下载，重启复取字节相同 | [通过](evidence/multi-default-readback.jsonl)。11 个文字标记未检出，5 项保留，图中姓名原墨迹无残留 |
| 补全后 Excel 默认 | 13 组确认，24.229 秒下载，重启复取字节相同 | [通过](evidence/multi-default-readback.jsonl)。11 个文字标记、预标片段及原位置机构名称主体的相邻两字均未检出。9 项保留，图中姓名原墨迹无残留 |
| [补全后](evidence/multi-specified.jsonl) [Excel 指定完整公司名](copies/specified/retainer.xlsx) | 13 组确认，23.483 秒下载，重启复取字节相同 | [通过](evidence/multi-specified-readback.jsonl)。指定词仍然有效。未发现同一片段增加重复确认，9 项保留 |

两图指定金额和日期区域逐像素一致。签署及复取由隔离资料库中的真实工作台完成，脚本逐项确认建议，点击查看原图、预览、确认、签署、下载。只有指定词复试额外填写了一条完整机构名。试验使用 Linux 上的 Node 26.15.1 源码入口与 Chromium 156，未操作 Windows 原生对话框或 Microsoft Office。计时从启动到首次下载，单次且负载不同。不代表律师实际审阅或生产签名。

## 原因和边界

首轮基于 4669f83。工作簿由 XlsxWriter 写出，原图在 `twoCellAnchor` 下的 `a:xfrm` 偏移为 0 和 1333500，尺寸为 5867400 和 1571625。ExcelJS 在单元格锚点和媒体引用未变时把这四项写为零，独立布局复验拒绝签署。修复在表格写回时仅重建经过验证的四个数字，不移植原 XML 或说明文字。不能维持锚点、图片引用及布局一致性时仍然拒绝。旋转、负尺寸、非法数字及额外变换属性有定向拒绝测试。

修复图片后，默认识别仍将 A2 后两字当作姓名。B2 已完整命中机构，A2 首两字却没有对应建议。现在仅在同一工作表上遇到明确配对的相邻机构名称表头时，逐行检查两格是否组成带法定后缀的汉字机构名。仅为未覆盖的位置添加「跨格机构片段」待核对项，分别落回各自单元格。已有命中、保留及指定必遮内容优先。空白单元格、缺列、公式缓存和识别到的新列标题中断这一范围。没有成对表头、非汉字名称、跨三格及纵向拆分仍需逐格复核，已知全名可先填入「指定必遮内容」。其他表中同样的短语不会因此自动变更。如独立复验发现同名残留，仍需明确人工决定。

[冻结输入与标注](frozen/labels.json)在首轮前生成。[摘要](SHA256SUMS)包括生成器、原件和判据。[独立读取器](readback.py)用 python-docx、openpyxl、lxml 和 Pillow 重开文件并解包，核对 XML、属性、关联目标、图像元数据、保留字段和预标像素框。对原件运行可复现全部标记命中。保留完整标记与预标片段的检查，并在首轮之后追加来源位置上机构名主体的相邻两字检查。两字保留索引从 0 开始。完整标记消失不代表不存在更短残留、同音字或语境识别风险。

## 最小复跑

在仓库根目录运行。需要现有 Node 26 环境、引擎依赖与模型、Python 3.12、Playwright、Chromium、python-docx、openpyxl、lxml 和 Pillow。只使用已冻结的合成输入。各轮使用新的隔离临时资料库，退出后销毁，不保留签名密钥。

```sh
d=docs/field-trials/desktop/office-next
(cd "$d" && sha256sum -c SHA256SUMS)
python -B "$d/readback.py" "$d/copies/default"
out=$(mktemp -d)
python -B "$d/exercise.py" "$out/default"
python -B "$d/readback.py" "$out/default"
```

最后一条命令如检出上述残留会以状态码 1 退出。指定词复试单独计数。[定向检查](evidence/targeted.txt)共 23 项通过，包括多行、断行、新表头、两位联系人、指定词优先及同名另作人工保留。

```sh
python -B "$d/exercise.py" "$out/specified" --only retainer.xlsx --specified
python -B "$d/readback.py" "$out/specified" retainer.xlsx
(cd packages/engine && node --test --test-concurrency=1 test/xlsx-split.test.ts test/ticket33-xlsx-dedupe.test.ts test/ticket40-xlsx-regions.test.ts test/mandatory-terms.test.ts test/xlsx-picture-transforms.test.ts test/recipient-package.test.ts)
```

旧轮次的[首轮 Word](copies/arbitration.docx)和[指定完整公司名的 Excel](copies/retainer.xlsx)另有[复读记录](evidence/copies-readback.jsonl)，包含文件摘要及图片几何。跨轮重新签署产生的新代号和打包时间可能不同。
