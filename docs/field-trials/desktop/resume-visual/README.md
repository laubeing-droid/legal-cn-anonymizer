# 未签署补框恢复

本次使用 Linux 云机、Node 26.15.1、系统 Chromium 和临时资料库。PNG 和 JPEG 由真实的本机工作台界面操作。PDF 使用同一引擎，另用 PyMuPDF 复读。全为合成材料，未在 Windows 桌面壳或真实案卷中重试。

## 场景与结果

- 修复前，签署前已确认的一处手工补框经暂停和重启后丢失，见 `before.jsonl`。那次框中也有自动命中，后续一次增设 A7 标识仍与自动识别重叠，均未用来证明恢复后独立遮盖生效。
- PNG 改选“双方”二字作为指定补遮，确认其与自动区域无交集。另把一个自动框设为保留。重启后手工框仍在，自动识别重新执行，旧保留和页面确认均未沿用。重新查看并确认后签署下载，Pillow 独立重开，指定区域全黑，金额和日期所在区域的像素与原图一致。网络数仅覆盖 Chromium 观测的非本机 HTTP 请求。
- PDF 采用完全相同的两个扫描页，在不同位置补框，第二页另做撤销重做。在新会话中从第一页就绪时接入草稿，分别核对未串页，未查看实际预览不能确认。交付前再次识别并执行成品复检。独立渲染验证目标区为黑，另一页对应位置与原稿的平均灰阶差小于 0.04，日期和金额区域小于 0.011（灰阶范围 0–255）。PDF 走引擎成品生成，没有经过工作台签署。此类扫描副本为图像页，无可搜索文字层。
- JPEG 暂停后只改动临时草稿中的签名载荷，模拟损坏。实际恢复失败，手工框及保留、确认不带回，逐页重新核对的提示可见，签署不可用。此反例不生成副本。

## 复验

在仓库根目录运行。需先装好引擎依赖及本地模型、字体，另需 Python Playwright、Pillow、PyMuPDF 和 Chromium。可用 `--chromium` 指定浏览器，`--cli dist/cli/lca.js` 改验已构建的命令入口。若运行前基线，工作台未实现恢复的版本会在对应断言处停止。输出目录请用空目录，脚本不读取用户资料库。

```sh
here=docs/field-trials/desktop/resume-visual
out=$(mktemp -d)
python3 -B "$here/image.py" "$out"
node "$here/pdf.mjs" "$out"
python3 -B "$here/read-pdf.py" "$out"
python3 -B "$here/image.py" "$out/corrupt" --corrupt-jpeg
```

也可跳过全部生成步骤，仅用 `python3 -B "$here/read-pdf.py" "$here" ` 复读随附 PDF。

[正常恢复截图](reopened.png) · [损坏提示](invalid.png) · [PNG 副本](复核后付款凭证.png) · [PDF 副本](output.pdf)
