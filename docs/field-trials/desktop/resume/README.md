# 暂停、重开和补遮

[桌面操作指南](../../../LOCAL-WORKBENCH.md) · [一次补三处](choose.png) · [恢复后的核对](resume.png) · [签署后下载的合成副本](已核副本.txt) · [过程回执](receipt.jsonl)

使用 Linux 云机的 Chromium 操作桌面共用工作台，临时空库，合成合同附记。导入后查找同一附记名，选掩码，一次补三处，撤销后归零，重做后为三。确认至可签署后暂停、退出整个服务。重启同一库时重识别，恢复三处，未继承确认。逐项确认后签署，下载的文本里未搜到三处附记名及电话，日期、金额、相邻标点和份数保留。签署后草稿已删除。再次重启下载字节一致。原件哈希未变，页面无外部 HTTP 请求。耗时为有并行负载的功能试跑，不能作弱机基准。

在仓库根目录，安装引擎依赖、构建引擎、准备模型与 Python Playwright 后执行。可用 LCA_CHROMIUM 指向 Chromium 程序。每次运行仅使用临时库。

```sh
python3 docs/field-trials/desktop/resume.py "$(mktemp -d)"
```

仅保存手动新增遮盖和改为全遮、擦除的建议，按原件、事项、版本、接收方、规则与本机签名核对。解析坐标变化后不能套用。事项白名单、代号表仍按原有方式独立保存。请检查冲突提示、同名人物及换行异写。见[图像和双页扫描件的独立重开](../resume-visual/README.md)。

## Office

在上方命令末尾加 `--word`，需 Python 的 python-docx 和 Pillow。脚本用真实桌面工作台页面处理合成 DOCX，先补三处正文、再手工拖框遮住图中一处指定文字，暂停、重启、逐项确认、签署。另行用 Python 读取[实际副本](已核副本.docx)。[嵌图对照](image-recovered.png)和[回执](embedded.jsonl)仅来自 Linux 云机 Chromium。未用 Word 或 WPS 打开。

- 初试的图形也被自动识别，不能证实手工操作独立生效。改用自动识别未命中的两字。重开后共恢复四处，确认数为零。JPEG 目标 84 × 82 像素均为黑色，保留金额和日期区域单通道平均差最高 0.012 灰阶。包内未找回三处指定文字、电话、文件属性或 JPEG 作者标记。重启后再下载一致，原件不变。
- 原工作台把图片挤在右栏，未加载时显示破图，框类型显示英文。现在进入图片标签可用整个工作区，两图加载完成才能确认，补框后复用原图，只更新实际结果。快捷键在图片页不会修改背后的文字。
- a9ec5892 合成副本 838,823 字节。用同一份已签署材料在内存中[比较三种压缩设置](zip.jsonl)，排除首轮后各五次取中位数。选低压缩级别处理 XML，避免重压 JPEG。新副本 72,098 字节，两次独立运行的 19 个 ZIP 项解压后逐一相同。大小变化只代表这份文书。重压不用于历史签署件。
- XLSX 的备用 ZIP 写回路径曾把 25 字节压缩包备注和 24 字节成员备注留给接收方。修复后由不同 ZIP 库重开得到 0 和 0，金额单元格为 38000。复跑 `cd packages/engine && node --test test/office-recipient.test.ts`。这不证明任意宏或外部对象已经清理。

上一个构建 a9ec5892 的[安装包比对](receipt-a9ec5892.json)、[卸载清单](uninstall-a9ec5892.json)、[完整回归](regression-a9ec5892.json)和[Windows 产品步骤](https://github.com/laubeing-droid/legal-cn-anonymizer/actions/runs/52587884967)仅对应原构建。

## 交付前复跑

- [d7ec0779 的共用 JS 工作台](office-d7ec0779.jsonl)用已编译的桌面包代码、规则和随包模型，在 Linux 以本平台的 Node 和原生依赖启动。初次辅助环境只指定模型来源，未把图像识别所需的 models 放在工作台可搜索的位置，两件都[停在准备阶段](office-no-model-folder.jsonl)。恢复桌面程序原有目录关系后跑通。没有用 Linux 环境执行 Windows 文件。
- [Word 仲裁材料](office/arbitration.docx)与[Excel 工作簿](office/retainer.xlsx)各自签署下载后重启再取，两次相同。[独立读取](readback-d7ec0779.jsonl)未找回 22 处目标文字，14 处保留字段未变，两张图的姓名笔画残留均为 0，事实像素变化均为 0，锚点不变。使用的是[已冻结的回归材料](../office-next/README.md)，前次已见，不能计作新盲测。
- [接线包实收](connector.json)从解压的 d7ec0779 接线文件运行，使用该版桌面模型目录与隔离的 Linux Electron 宿主。编辑框自动化按 Ctrl+V、回车、追问、重开后追问。贴图时发送 0 次，之后有 3 次真实的回环请求。三次耗时 9.418、0.918、11.929 秒，同机还有构建和测试负载。第 3 次重开后重做 OCR。绑定的合成图 6,523 个目标字形像素全遮，9,876 个应保留字形像素未变。接收端保存的 PNG 与[前次](../../host/editor-received.png)逐字节相同。换图未发。授权仅涵盖已知合成图、指定线程、问题和无模型工具的读图任务。
- [安装包与便携包检查](receipt-d7ec0779.json)、[卸载清单](uninstall-d7ec0779.json)。旧包保留。此版完整回归暴露了视觉复核的面板兼容问题。集中中文标签后，序列化改变了既有声明格式，ticket30-visual.test.ts 的 409、金额日期及未写出断言先通过，后续原面板断言失败。修复方法是两套面板直接共用原标签声明，保留原测试。

可在仓库根目录按下列方式复验复杂材料。可选的 LCA_TEST_CLI 指向指定引擎的 lca.js。其余依赖与[原独立验收](../office-next/README.md)相同。

```sh
out=$(mktemp -d)
p=docs/field-trials/desktop/office-next
python3 "$p/exercise.py" "$out/copies"
python3 "$p/readback.py" "$out/copies"
```

[原失败](regression-d7ec0779.jsonl) · [原面板断言](panel-original.txt) · [相同原测试复验](panel-recheck.txt) · [Windows 同提交产品步骤](previous-ci/52589526898.json)。该旧构建 Windows 产品工作流通过，但上述失败在两个托管回归及带独立基准的本地回归中均复现。
