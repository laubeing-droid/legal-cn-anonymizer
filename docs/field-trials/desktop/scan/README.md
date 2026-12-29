# Windows 桌面候选 ceff4393

[安装与首份材料](../../../LOCAL-WORKBENCH.md) · [复核画面](review/second.png) · [合成原件](input.pdf) · [实际下载的签署副本](review/copy.pdf) · [前期四包十二票及边界](../identity/README.md) · [在办公电脑复测](../machine/README.md)

Windows 10/11 x64 账户安装，或完整解压后运行 LCA.exe。需要 .NET Framework 4.8 和 WebView2。选接收方，拖入文件，同一案需要统一代号就先建项目。将确定要遮的词每行填一项。逐页看原图和结果，点击右侧框号定位，拖框补遮。误保留指定项时，按 Ctrl+Z 或点「恢复遮盖」。按 Ctrl+Shift+Enter 确认并继续，最后签署下载。只对外提供领取的副本。像素遮盖无法从副本反推还原，原件请另存。若识别模型缺失，重新安装或完整解压，再点「重新识别」。

## 扫描、复核和重开 #1 #13 #16

新编三页合成材料包含带页眉的协议、签收表、签名、印章、低清汇款凭证。[独立标注](truth.json)在首次检测前冻结。13 个逻辑出现分成 14 个物理目标。首轮自动识别后脚本逐页确认，[接收端](first/initial.json)在第二页读到跨页公司名后半片，仍有 1,753 个深色像素。指定六项后的[预览](first/required-preview.json)也漏了该片。首测留档，不分发有漏遮的旧副本。

修后只在页边相邻的完整片段能组成指定词或已识别的完整公司名时补框。页尾必须是末行，下一页限定首六行及页首范围，片段至少两字。页脚干扰、单字折行、OCR 识错、跨栏、其他机构后缀等仍须人工检查。不能把重放当作新盲测。

- [自动](first/verified-auto.jsonl)与[指定必遮](first/verified-fixed.jsonl)重放均为 14/14。指定项故意移除一片后，导出被拒，撤销后通过。后台只复查已确认的预览。页面版本和重绘摘要都相同时才复用。最终 PDF 仍逐页渲染比对，像素不一致另行识别。
- [实点记录](review/ui.json)来自同包编译后的程序和模型，用云机本平台 Node 与原生依赖运行。Chromium 1360×840，实际导入、快捷键翻页、误点保留、当页提示、撤销、按钮继续、签署与下载，页面外部请求为零。[可访问性树节选](review/footer.txt)和[第三页](review/third.png)。[另验退出](review/closed.json)。脚本未计律师阅读判断。
- [混合批次](review/mixed.png)同时导入本例、一个截断的 DOCX 和一份正常付款通知。仅损坏文件显示未完成，未出现该项下载入口。其余两项均可确认并签署。[通知副本](review/received.txt)无指定姓名和电话，金额日期保留，扫描副本与单件字节相同。[时间与步骤](review/mixed.json)含退出。可在 ui.py 命令末尾加 --mixed，在新的空输出目录重测。
- [复开](review/copy.json)分别读 PDF 内嵌图和 PDFium 渲染结果。14 处遮实，8 处金额日期保留。[对照](receiver-controls.json)能区分原件、仅盖上层、烧入、误伤日期。首个校验器对目标外 22 像素内的误遮不敏感。[另用 Poppler](strict.json)去掉外扩后，框外未遮到最暗通道小于 225 的像素。低清页仍遮到 342 个更浅像素。签名和章共缩回 23,182 个原纸背景像素，8 处事实最大通道差 4。重建 PDF 无文字层。未验证所有 PDF 隐藏结构及模糊签章。
- 初版缺模型时，首屏与整件检测同时失败，命令行出现调用栈，工作台误报格式。修后实测只返回固定代码和退出码 5，未生成副本。[补齐模型后原任务重试](retry/ui.json)成功，[提示截图](retry/missing.png)。[重开底稿](retry/reopen.jsonl)故意倒序，原第 15 框变为第 5 框，仍定位到未遮位置。该反例使用视觉会话恢复接口，不代表实际 MCP 多页 PDF 支持。
- 本轮未重新估计人名、机构总召回或外推司法材料。前轮独立十文书首测为 64/68，修后重放 68/68，仍多遮一字。参见[原始缺陷及手工修正版](../identity/README.md)。没有百万分之一的独立样本依据。

## 等待和资源

Linux 云机限制两逻辑 CPU。47 页用同一合成页重复，比较初始识别到可复核，未计完整签署。三页对照固定同一原件、14 个手工框、每页 6 秒脚本等待，自动建议先置为保留。四次输出 SHA 完全相同，见[独立读回](performance/readback.json)。时钟为进程内累计毫秒，峰值 RSS 为 MiB。预览、确认和换页一列扣除了固定 18 秒。后台负载未隔离。

| 47 页 | 首页就绪 | 预览 | 整件识别 | CPU | 峰值 |
| --- | ---: | ---: | ---: | ---: | ---: |
| [起始版本 db78f7e9](performance/baseline.jsonl) | 6315 | 7883 | 79331 | 145603 | 1540 |
| [加入跨页与提前复查](performance/final.jsonl) | 6837 | 8539 | 76236 | 141498 | 1574 |

文字、判定和 188 框位置摘要相同。新实现首屏变慢，峰值增加，整件少 3.095 秒。只有单次对照。

| 三页执行顺序 | 识别就绪 | 预览、确认和换页 | 确认后到副本生成 | 含等待总计 | CPU | 峰值 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| [第一轮旧](performance/old-paced.jsonl) | 15092 | 469 | 8283 | 41844 | 35626 | 1448 |
| [第一轮新](performance/new-paced.jsonl) | 12494 | 2363 | 6634 | 39491 | 36186 | 1447 |
| [第二轮新](performance/rev-new-paced.jsonl) | 16646 | 2300 | 5864 | 42810 | 43332 | 1409 |
| [第二轮旧](performance/rev-old-paced.jsonl) | 15673 | 454 | 8975 | 43102 | 37485 | 1439 |

两轮各有两页在签署前完成复查。新版本在最后一步少等 1.649 和 3.111 秒，但前面多花约 1.9 秒，CPU 时间增加。总时间仅少 2.353 和 0.292 秒。第一轮在修复缺模型和重开草稿前测，第二轮在修复后测，未触发缺件和重开。未测真弱机、人工、网络和电费，没有总成本或千倍优势的实证。

### 本次交付程序与上一版对照

使用[同一个复验工具](../machine/README.md)和两版实际包内程序、模型，换成本平台 Node 26.15.1 与原生依赖。两逻辑 CPU，未限制内存。各轮第一份始终标为“新版”，请依回执的 revision 辨别。两轮均已重开，文本和 Word 还原通过。TXT 与混合 PDF 字节一致，Word 包摘要不同，解压后每个条目[内容一致](performance/matching.json)。

下表配对值均为旧版 0ce4954e → 本版 ceff4393。按轮次分别从[新版](performance/new-first.json)和[旧版](performance/old-first.json)开始。单位为毫秒和 MiB。每次运行使用空库，人工时间不计。

|轮次|材料|首屏可核|启动到签署写出|CPU|峰值|
|---|---|---:|---:|---:|---:|
|1|TXT|10095 → 7240|10375 → 7449|16797 → 11870|475 → 477|
|1|DOCX|6971 → 4553|7300 → 5087|10757 → 7830|426 → 430|
|1|PDF|5262 → 6651|12695 → 14870|19129 → 22985|1296 → 1258|
|2|TXT|8531 → 8168|8910 → 9032|13470 → 13561|474 → 480|
|2|DOCX|8875 → 5889|9201 → 6129|13359 → 10329|449 → 430|
|2|PDF|7913 → 4964|16197 → 13083|23951 → 20259|1288 → 1254|

本机服务从冷启动至空历史读取，两轮分别 349 → 382 和 296 → 321 毫秒。Word 两轮写出均较快，TXT 和混合 PDF 方向不一。系统负载和调度未固定，两轮差异不能归因于某一项代码变化。

## 实际交付边界

[载荷核对](receipt-ceff4393.json) · [卸载清单](uninstall-ceff4393.json) · [Windows 同提交托管实跑](https://github.com/laubeing-droid/legal-cn-anonymizer/actions/runs/52605562087) · [CI 回执](ci/)

云端交叉打包，安装文件 334,960,955 字节。拆开安装程序和便携 ZIP，13,998 个载荷文件与构建目录一致。NER 为 152,835,832 字节，SHA-256 为 `22182b3d3b7230ddd0a52eb4762a091466ca0493caa6e4547b465d43fde0546f`。DSH 插件 ZIP 共 7 文件，需同版运行时。没有 Authenticode 签名。托管 Windows 独立构建，安装、升级、实际 WebView2 文字复核、签署下载、重开、卸载保留、stdio MCP 和 Cordis DSH 0.4.0 RC2 均通过。云端交付 EXE 未在律所机器安装。[原生截图临时附件](https://github.com/laubeing-droid/legal-cn-anonymizer/actions/runs/52605562087/artifacts/18181630259)有效期见[记录](ci/windows-screens.json)，云机下载被拒，本文图片均为工作台测试。

Windows 扫描验证的最初三次运行均有失败，保留[最初的合并步骤](ci/52604140337.json)、[产品提交的运行](ci/52605562087.json)和[拆分后脚本未取得工作台地址](ci/162785523292.json)。脚本改成由程序自行创建独立资料库，并移除继承的 PowerShell 模块目录。这两处同时修改，无法单独归因。程序源码、模型和页面未改。后续在[同一产品代码的 Windows 重建版](https://github.com/laubeing-droid/legal-cn-anonymizer/actions/runs/52608379531)中，Chrome 逐页复核、误保留提示、撤销、签署下载、退出和独立读取 PDF 内嵌像素与渲染像素均通过。Windows 扫描用随包程序和 Chrome，原生 WebView2 窗口验的是文字。

[后续 f60e926c 工作流 24 步全过](ci/52608379531.json)。[托管扫描回执](ci/162791920527.json)的 SHA-256 与本次交付的合成签署副本一致。脚本从启动到首屏 7.470 秒，全部页就绪 9.834 秒，复核操作完成 12.946 秒，下载后退出累计 23.319 秒，页面外部请求 0。该轮托管机跑计时工具，TXT、DOCX、PDF 写出分别 21.250、22.827、26.679 秒。DOM 操作由脚本执行，不包括律师实际阅读时间。

[托管计时](ci/162782262461.json)从程序启动到签署写出，单位毫秒。TXT 13465，DOCX 12973，PDF 15356。CPU 分别为 3374、2671、6999，峰值 360、325、1047 MiB。不同托管机波动大，不能拿来宣称同机提速。

云机带业主原始私有底稿[初版 744/744](regression-4d17eeac.json)、[修复后 745/745](regression-ceff4393.json)，两次源代码、测试和规则均在运行前后校验一致。底稿未提交。[托管回归](https://github.com/laubeing-droid/legal-cn-anonymizer/actions/runs/52605562049)仍失败。[Windows 725/727](ci/162782262070.json)、[Linux 743/745](ci/162782262697.json)各缺 rules-canon 167 和 181。原断言不变。

## 其余票的证据和限制

- #5 #7 #8 #14 沿用[版本、备份和指定还原](../identity/README.md)。按接收方分别签署，原件变更后禁止旧引用自动复用。同角色同名和改写后的歧义需核对，不能保证在两台实际办公机间无损迁移。
- #3 #4 #15 从本次接线包解压后，重测隔离的 Juscite e02b580。[Word](host/tool-docx.json)与[文本](host/tool-text.json)各用两次实际请求读取已核附件，再各一次追问。另有拒绝反例。[同名换稿](host/tool-swap.json)首个请求已发，工具被拦，旧文件未回填。对方为本地合成接收端。未改宿主主线，也未覆盖全部 MCP、Python、语音及网络路径。详见[接线说明](../../../../integrations/juscite/README.md)。
- #6 从签署扫描件中取日期、首笔金额、总金额三个局部画面。独立进程经[五次回环 HTTP](disclosure.json)收到 PNG，以 Tesseract 英文数字识别。假设接收方有八条已知台账，单张各匹配四条，累计缩到四、二、一。第三次已换聊天，接收方仍保留前文。重复总额未增披露，另一接收方仅凭总额仍有四条。只核对两笔金额是否对得上，在本机加总正确，耗时 508 毫秒，未发送。试验限定固定坐标，已排除“元”字。初试未裁货币单位时误读成末尾数字 7，中文日期无法直接可靠识别。未把此方法用于自动修改金额。参见[前轮 209 条记录](../../disclosure/README.md)。
- #2 延续[独立 WebRTC 收件端验证](../../disclosure/stream/rtc.md)。光裁画面仍有敏感笔迹、通知和可读二维码，系统声音仍可匹配。未上线实时保护。上述研究和测试未关闭原票。

## Juscite 实际三页 OCR 队列 #3 #4 #15

[宿主程序](host-ocr.mjs) · [25 个实际请求与上传摘要](host/multi-ocr.json) · [独立检查收到的 PNG](host/pixels.json) · [原有单图反例](host/hostocr.json)

隔离的宿主使用打过接线补丁的 e02b580。用宿主 Python 对原始合成 PDF、已下载签署副本分别渲染，按案件、原件版本、接收端和页号绑定，调用现有材料队列。只有传输目的地指向本机合成接收端。每次提交、上传、轮询和取结果均经实际 HTTP。返回文字是合成占位，未评价远程 OCR 效果。

| 试验 | 请求 | 收到的图片 | 任务结果 |
| --- | ---: | --- | --- |
| 三页均授权 | 12 | 1、2、3 | 完成 |
| 第 2 页故意绑定到第 1 页的图像对 | 8 | 1、3 | 其余页继续，第 2 页未发 |
| 收到第 2 页上传申请时撤销 | 5 | 1 | 申请含页号及总数，未上传第 2、3 页 |
| 切换案件 | 0 | 无 | 终止该外发 |

三份收到的 PNG 与副本对应页逐字节相同，均不同于原图。独立读取接收端图像，14 个指定位置遮实，8 处金额和日期保留。试验用预先锁定的两个合成文件摘要，暂未把任意 PDF 的签署校验和逐页配对接到正式客户端，不能直接启用任意附件外发。

## 复验

从仓库根目录运行，使用 Node 26.15.1 及锁定依赖。Python 3.12，Playwright 1.62.0、Pillow 13、reportlab 4.4.9、pypdf 6.21.4、pypdfium2 5.13、numpy 2.3.5。另需 Chromium、Poppler 和 Tesseract eng。所有输入均为合成件。仅在空目录运行 scan.py make 可重新生成原件与标注。

```bash
trial="$PWD/docs/field-trials/desktop/scan"
out=$(mktemp -d)
cd packages/engine
export LCA_RELEASE_CHANNEL="$PWD/../../models"
python3 "$trial/ui.py" "$trial/input.pdf" "$out/ui"
node "$trial/bench.mjs" "$trial" "$out/fixed" fixed --reopen
taskset -c 0,1 node "$trial/bench.mjs" "$trial" "$out/pace" paced
taskset -c 0,1 node tools/bench-visual.ts 47
cd "$trial"
python3 scan.py check "$out/ui/copy.pdf"
python3 strict.py "$out/ui/copy.pdf"
python3 link.py review/copy.pdf
```

strict.py 加 `--previous` 指向旧版自动检测逐页确认的合成副本，可复查缩框差异。link.py 只接受上面签署文件的固定摘要。完整回归可在 packages/engine 用 `LCA_TEST_XVFB=1 node --test --test-concurrency=2 --test-timeout=180000 --test-force-exit --test-reporter=./tools/test-summary.mjs test/*.test.ts`，需独立私有底稿才可复现最后两项。

在[宿主复验环境](../../host/README.md)中，从解压出的接线包根目录执行下列命令。HOST 指向隔离的已接线宿主。Python 的隔离模式需可导入 Pillow 与 pypdfium2。只允许使用本例固定的合成原件和签署副本。

```bash
out=$(mktemp -d)
export JUSCITE_OFFICE_PYTHON=$(command -v python3)
cd docs/field-trials/desktop/scan
node host-ocr.mjs "$HOST" "$out" >"$out/result.json"
python3 receive.py "$out/result.json" "$out"
```
