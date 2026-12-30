# 法律文书脱敏 · Windows x64 交接

**[113450f3 试用前短审计、安装包校验及真实托管结果](preflight/README.md)**

**[5dda8bd3 桌面下载与恢复、混合签署断线、角色保真和 12 票核对](drain/README.md)**

**[c90aac6f 混合验收单、安装与 12 票核对](inspection/README.md)** · [3facb871 远程只读检索](../../../integrations/juscite/README.md#远程检索的请求头与工具入口) · [前版复杂工作簿](accounts/README.md)

**[cd61a7e1 安装复验、扫描翻页与 Juscite 长附件追问](turns/README.md)**

**[ceff4393 扫描复核、实测和十二票进度](scan/README.md)**

**[0ce4954e 桌面候选、逐字调整、实测与 12 票](identity/README.md)** · [52da20da 桌面实测、下载副本及 12 票状态](windows/README.md) · [3205eaf4 上一版程序、原票、复开副本及性能](follow-on/README.md) · 下文保留 d37ee073 及之前各轮实测。

[安装与第一份材料](../../LOCAL-WORKBENCH.md) · [本机工作台](evidence/start.png) · [项目领取](evidence/select-copies.png) · [实际签署的混合副本](copies/mix.zip) · [宿主接线](../../../integrations/juscite/README.md)

内部试用，保留人工核对。安装包与便携版使用同一个 LCA.exe，内含 Node、模型、stdio MCP 和 DSH。先拿合成文书试用。准备交付时仔细核对接收方、版本、页数、图表、印章、相邻金额和日期。外发只选签署后另存、重新打开核过的副本。切勿发送原件、私有库或备份。卸载保留个人资料。

## 用户要做什么

| 场景 | 操作和证据 | 仍需留意 |
| --- | --- | --- |
| 粘贴文字、截图 | 工作台空白处粘贴。选项目与接收方，核对、签署、下载。[长图复核](evidence/located.png) · [原图](evidence/original.png) · [下载图](copies/chat.png) | 扫描件要检查每一页，包括边角、人脸、手写、印章和图码。原图只供本机核对 |
| 一案多份 | 先建项目，整批拖入，逐份「核对下一份」，点「打包副本」。[队列](evidence/queue.png) · [独立复开](evidence/drop.jsonl) | 每一份都要核对签署。项目中同名同角色可能是不同的人，请在核对时另行处置。未签署的修改关闭后需重做 |
| 保留一家公开单位 | 选中机构，点「保留全部同写法」，核对全部同写法，再点「下一项」。[实际画面](evidence/exemption.png) · [两份下载对照](evidence/exempt.jsonl) | 同一事项两处均保留，撤销和重做有效。另一独立事项两处仍遮。仅限已选写法，角色不同而写法相同也要查 |
| 选错、改稿、换人 | 另做一份或更换原件。可在当前签署记录还原文字，换电脑可从“更多”备份项目签署记录或单份个人加密备份。[签署复取及恢复](evidence/editions.jsonl) | 只选本人确认的对应位置，影像及遮除内容不可逆，无法撤回已发文件。旧版本只作历史 |
| 等待与费用 | 本机 CPU 识别，无按次模型服务费，选择「给 AI」不会发送。主要用时是载入、识别、复核和输出复查。见下方计时 | 下载、磁盘、机器、电力、人工及失败重试都有成本。没有竞品实测、生产报价或真实低配实机对照 |

## 四包和原票

以下全部使用合成材料，均保留原票。云端 Chromium 驱动的是本机工作台和真实子进程。原生安装与窗口证据另列。旧网页及 Linux 发行实物保留，本次只交付 Windows 桌面产品。

| 票 | 做到哪一步 | 边界 |
| --- | --- | --- |
| #1 | 同一套 [DESIGN.md](../../../DESIGN.md)，[暗色](evidence/dark.png)、[辅助功能树](evidence/accessibility.txt)、键盘命令、撤销重做、原件与副本同步定位。[工作台驱动](../../../packages/engine/tools/verify-studio.ts)含窄屏、查找、下载和还原 | Windows 原生读屏、高倍率 DPI、文件选择与保存对话框的真人操作仍待验 |
| #13 | [Word](copies/handover.docx) 11 处指定内容、[工作簿](copies/ledger.xlsx) 13 处经独立读写库和解包检查，完整标记均未找回。两份共 7 项保留，3 张表含隐藏及深度隐藏表，一个图表。另见[旧格式与照片](../formats/README.md) | 限受支持的图表关系和部件。批注清除，复杂对象会拒绝。未验证全部 WPS、Microsoft Office 版式 |
| #16 | [拖入三种文件](office.py)，逐份签署后 [ZIP 三项复读](evidence/mix.json)与单独下载字节相同，另测 [PDF 笔画](evidence/mix-pixels.json)，原件不变。[本机计时工具](machine/README.md) | 精度、资源、成本和速度目标均未证实。无真实律所案卷或目标低配机 |
| #5 | [项目试验](evidence/project.jsonl)四份文字，重启后同一项目、同一接收方、同写法同角色自动代号相同，跨项目或换人后不同。签署位置还原和错版拒绝已测 | 人工改名、不同写法不自动跨材料推定。改写稿需选对应处 |
| #7 | 给 AI、同事、对方分别签署。原文和处置完全相同时复用两项明确确认。[打包](copies/copies.zip)只含选中的两份 | 一次仅一项目和接收方，同一原件只选一版。核对附件内容仍需本人完成 |
| #8 | 更换原件后停用三个旧版，重启、撤销移除和永久清理试验通过 | 不监控外部文件，不清除其他应用索引、记忆或已离开本机的副本 |
| #14 | 单份加密备份，空资料库导入、错误密码拒绝、恢复为历史，不迁移私钥 | 依赖 Windows 账户与受保护磁盘。新版[项目换机](follow-on/final-project.jsonl)只备份签署记录。复制旧版目录前注意私有库警告 |
| #3 | [独立宿主运行](../host/README.md)在真实 Electron、Pi 线程和知识库子进程复现，修复后连续三轮聊天、两次知识库请求到达回环接收端。前端与本机工具保留原值 | 使用指定授权的测试入口，非默认主产品链路。未改动宿主主线，未调用公网模型 |
| #4 | [外发回执](evidence/bridge.json)主试验共 14 次 HTTP 实收，11 次 200、两次 429、一次收后断线，另有 18 个未发的负例。另测知识库内部追踪头和自设回环代理 | 各试验单独计数。完整工具集、独立 MCP、Python、全部历史与第三方追踪未全验 |
| #15 | [本机剪贴板](evidence/chat.json)与[宿主识图和 OCR 上传](evidence/bridge.json)分别测试。错误事项、重定向、撤销时无 OCR 文件上传 | 未从正式 Juscite 编辑器粘贴一路跑到真实供应方 |
| #6 | [209 份合成记录](../disclosure/README.md)，逐句检查仍有 176 份能唯一匹配，收窄披露后该组降为 0 并能完成四项限定问题 | 有限重放，不能推算真实重识别率或自动推广成省略案情的规则 |
| #2 | [断开重连与切人](../disclosure/stream/reconnect.md)实际收件人能解出错误重投的旧画面和声音。限定控件且无音轨的对照收到 81/84 帧，未收到两段过期重投 | 未接管日常桌面。Chromium 无 ICE 候选，后续 [Python WebRTC 实收](../disclosure/stream/rtc.md)已通。任意桌面、实时原声、麦克风及完整通知保护均未实现 |

## 正反例与独立复验

- 8 篇独立编写的合成文本在检测前封存，[首轮](evidence/first.jsonl) 60 处目标均被处理，但多遮 37 个非空白字符，影响 15 处指定保留项。优化机构边界后[同集回归](evidence/adjusted.jsonl)仍多遮一个“致”。保留名称首字可能本来就是动词的保守处理。这次复跑已见过答案。两轮均由脚本原样确认建议并实际签署，不能等于真实人工复核效果。
- [前批 12 篇在桌面引擎](evidence/previous.jsonl)默认覆盖 73/76，余三处涉及专业身份默认保留。启用律师与律所选项后[两份相关文书重做](evidence/counsel.jsonl)，指定写法未再出现。不能拿有提示的结果替换默认分母。[v42 新计分](evidence/v42.json)是开发验收，27 件命中 95/98，误标 1/870 非敏感字符，预热后 22 件 p95 为 93 毫秒。计分看区间交叠。两名法院人员按默认裁决保留。另一处在会议名称中，单凭语境难确定是机构。[显式指定](evidence/v42-explicit.json)再试，[签署文本](copies/development.txt)未再包含该词，相邻会议词还在。多次出现未必独立，远少于零漏条件下单侧 95% 上界所需的 2,995,731 个独立观察。
- [长图首次失败](evidence/chat-before.png)是遮盖后复验把切边误识为独立半行。修复仅合并紧邻边缘、被相邻完整原始框完全包含且边界对齐的碎片。重放用真实粘贴事件，双栏滚动均为 827，下载图的电话和二维码核心区域为黑色。原图能用 OpenCV 解码，副本不能解码，顶部事实区域像素一致。其他码制与裁剪位置未全验。
- 混合 PDF 先后出现[首页空白](evidence/blank-before.png)、[邮箱未遮完整](evidence/partial-before.png)。按原始字形定位的独立像素检查在[旧输出](evidence/partial-before.json)发现邮箱有 3,915 个源墨迹像素未变为黑色。修复后[七个指定区域](evidence/ink.json)均通过。[签署 PDF](copies/receipt.pdf)实际复开，[首页](evidence/p1.png)案号、书记员、日期和金额可读，[次页](evidence/p2.png)日期与金额可读。像素重建有重采样。独立工具[报告](evidence/independent.json)仍记首页 4 项不可按文字提取，副本失去可搜索文字层。截图/像素检查不能替代原件证据。
- [旧图表失败](evidence/chart-before.png)保留，图表现走受支持部件的读写和复验。输出内没有找到完整标记，并不证明片段、谐音、别称或上下文都已排除。人名、简称和高风险证据仍须人工看。

## 时间和资源

[原始回执](evidence/machine.json) · [同机同数据复读对照](evidence/equality.json)。云端共享 Linux x64，限制 2 个逻辑 CPU，内存总量约 33 GiB，没有限制到旧电脑的内存。Node 26.15.1、模型和输入相同。每个版本一次，新候选 a877911 先跑，原基线 ff0badd3 后跑。以下每格均按基线 → 新候选排列。计时针对引擎进程，包含自动操作，不计律师阅读和判断。不能当作最后安装包在目标机上的成绩。

| 合成文件 | 首次可看，秒 | 启动到签署写出，秒 | 其中签署和导出，秒 | CPU 秒 | 峰值 MiB | 核对组或页 |
| --- | --- | --- | --- | --- | --- | --- |
| 12 节文字 | 15.575 → 13.679 | 15.852 → 13.953 | 0.055 → 0.096 | 16.193 → 14.017 | 427 → 416 | 11 |
| 24 节 Word | 18.155 → 11.638 | 18.388 → 11.888 | 0.074 → 0.078 | 18.482 → 12.374 | 445 → 455 | 10 |
| 文字加扫描双页 PDF | 6.801 → 8.820 | 18.128 → 19.746 | 7.284 → 6.589 | 26.780 → 28.505 | 1324 → 1274 | 2 |

服务空库启动 429 → 607 毫秒。文字和 PDF 副本逐字节相同。Word 压缩包中 6 字节时间戳变化，部件均相同。文字处理和 Word 的等待下降，Word 峰值反增。PDF 主要慢在首次准备，签署变快未抵消这部分，仍需负担图像及复验。前次 [47 页](../formats/README.md) 193.658 → 197.083 秒没有提速。两组文档与旧本机基线不同。没有关闭复验换速度。机器报告另列重启、还原、编辑、自动确认和复读。没有实测安装下载带宽、真实底价、人工总时长或失败重试成本。目标 1000 倍、1/1000、资源降低 80% 仍缺证据。

### 最终引擎与旧版的同机对照

[分段时间及复读摘要](evidence/paired-final.json) · [初次搭建失败和旧版数据](evidence/paired-first-setup.json) · [补全规则后的候选](evidence/paired-retry.json)

将 Windows 交付包 d37ee073 的 app/dist 和 app/rules 放在临时测试目录，用 ff0badd3 的 Linux Node 26.15.1、相同依赖和模型运行。两边均限制到逻辑核 3、4，沿用上方样本和测量工具。首次搭建漏拷规则目录，新版三份都在识别阶段报错，原件未变。旧版完成后从安装材料补齐现有规则再跑新版。实包没有缺该目录。服务读出空库为 173 → 336 毫秒。未测原生窗口启动。

| 材料，ff0badd3 → d37ee073 | 首次可看，秒 | 启动到签署写出，秒 | 其中签署和导出，秒 | CPU 秒 | 峰值 MiB |
| --- | ---: | ---: | ---: | ---: | ---: |
| 12 节文字 | 12.127 → 20.215 | 12.732 → 20.493 | 0.130 → 0.064 | 12.781 → 20.692 | 418 → 412 |
| 24 节 Word | 15.615 → 13.934 | 15.911 → 14.280 | 0.126 → 0.164 | 16.465 → 14.578 | 451 → 451 |
| 文字加扫描双页 PDF | 7.494 → 8.089 | 15.113 → 15.913 | 4.732 → 4.361 | 22.752 → 23.613 | 1282 → 1287 |

各输入哈希、确认组或页数、标记计数一致。文字与 PDF 逐字节一致。PDF 解码后两页像素一致。Word 的 ZIP 字节不同，解包后三个部件各自哈希相同，逐节核对金额、案号与指定隐私。Word 单轮少等 1.631 秒。PDF 签署本身快了 0.371 秒，但到全部页可看的阶段变慢，最终多等 0.800 秒。两者仅各一轮。

文字首轮新旧差距较大。仅将测量脚本的执行范围选为 TXT，两次都先新版再旧版，[保留两次完整回执](evidence/paired-txt.json)。依然按旧 → 新列，分别为 11.716 → 12.910 秒、12.484 → 11.756 秒。六份副本摘要相同。三轮中位数 12.484 → 12.910 秒，未见稳定提速。最大的差距出现在首次可核对之前，补遮、复核和写出合计不足一秒。共享机有波动，不能将其全部归因于某条规则或某次模型加载。

[同一份已核材料](evidence/editions.jsonl)的十句限定追问经本机接收端总计 90.03 毫秒，追加人工确认 0 次，新歧义暂停 1 次。与其分开的宿主桥主试验有 25 次成功的处理回调，累计 122.7 毫秒，最长 70.7 毫秒，进程峰值 232 MiB。实际隔离桌面三轮分别为 [345、120、113 毫秒](../host/runtime.json)，含轮询和回环回复，不代表公网推理时延。

## 复跑

先按[工作台说明](../../LOCAL-WORKBENCH.md)编译。下列命令从仓库根目录执行，使用云端测试机的 Node 26、Chromium、Python 3.12、Playwright、Pillow、PyMuPDF、lxml、python-docx 和 openpyxl。读码对照用 qrcode 8.2、opencv-python-headless 4.12 和 NumPy。所有分析依赖仅供测试，不随软件分发。使用隔离测试账户和全新的临时目录，脚本自动签署固定合成内容。不要输入真实案件。

```sh
d=docs/field-trials/desktop
out=$(mktemp -d)
(cd "$d/frozen" && sha256sum -c SHA256SUMS)
python3 -B "$d/frozen/check_copy.py"
python3 -B "$d/score.py" "$d/frozen/secret.json" --outputs "$out/text"
python3 -B "$d/office.py" "$d/frozen" "$out/mix" --drop
python3 -B "$d/frozen/check_copy.py" "$out/mix/handover.docx" "$out/mix/ledger.xlsx" "$out/mix/receipt.pdf"
python3 -B "$d/pixels.py" "$out/mix/receipt.pdf"
python3 -B "$d/project.py" "$out/project"
python3 -B "$d/exempt.py" "$out/exempt"
python3 -B "$d/chat.py" "$out/chat"
```

独立读取器只对本目录样本有意义。报告存档用位置序号省去具体字段。浏览器工作台、插件试验另见[产品工作流](../../../.github/workflows/engine.yml)，[宿主实测及命令](../host/README.md)，[原生窗口与安装步骤](../../../packages/engine/tools/desktop/README.md)。

## Windows 候选 d37ee073

[安装编译与窗口](https://github.com/laubeing-droid/legal-cn-anonymizer/actions/runs/52573528358) · [托管回归](https://github.com/laubeing-droid/legal-cn-anonymizer/actions/runs/52573528849) · [分步结果含旧失败](evidence/ci.json) · [交付包独立复验](evidence/receipt-d37ee073.json) · [卸载清单](evidence/uninstall-d37ee073.json)

- Windows 托管机从同一源码编译。以新用户目录静默安装、同版覆盖、核对两处快捷方式和登记、打开 WinForms 窗口。在 WebView2 内提交固定合成文字，返回并立即重开，核对、签署、实际落盘。销毁窗口和服务，换新浏览器配置重开同一临时库再取，两份字节相同，姓名已遮，日期和金额都在。卸载后用户文件仍在，服务已关闭。测试使用临时目标文件，不会自动处理日用材料。
- [Windows 两张应用内容截图](https://github.com/laubeing-droid/legal-cn-anonymizer/actions/runs/52573528358/artifacts/18167701797)在 GitHub 存到 2027-01-01 17:25 UTC。云机下载获 403，未目视复核该附件。仓内[复核页](evidence/review.png)、[窄屏](evidence/mobile-review.png)、[表格](evidence/sheet.png)、[已签署](evidence/signed.png)来自云端 Chromium 的[真实工作台操作](evidence/workbench.txt)。
- Windows 还从打包程序实际运行推理、PDF、MCP、无系统 Node 的启动器及插件。DSH 使用 0.4.0-rc.2 的工具接口、Cordis 4.3.0 和 Chrome 侧栏，未宣称已在每个 DSH 发行版中安装。独立 CLI 可以沿用 lca.cmd，普通用户直接打开 LCA.exe。
- 交付的安装包为云机从干净检出交叉编译的同提交候选，未签 Authenticode。Windows 托管机用系统编译器另建，未测试这份交叉编译二进制在实体机上运行。安装器 334,940,519 字节、桌面便携 ZIP 345,210,273 字节，安装时只需选择一种。完整解出安装器，与便携 ZIP 和源目录逐文件比较，13,989 个文件、598,713,258 字节均一致，另 3 个安装辅助文件。DSH 七个文件相同。模型 152,835,832 字节，SHA-256 为 22182b3d3b7230ddd0a52eb4762a091466ca0493caa6e4547b465d43fde0546f。检查限于清单、哈希和已知私有文件模式。
- 旧安装试验出现编译变量错误、快捷方式读取失败及返回后第 26 步卡住。已改 Windows 环境变量读取和 Unicode 快捷方式检查。原先同一帧跳到空白后立即重进，浏览器地址指向复核页，内容仍空白。已在返回时释放旧帧和凭证。用同一动作在本机和 Windows 复现路径重试。旧失败和各版区别保留在回执中。


本提交的 Windows 托管机单轮测量使用安装包同源的随包命令行引擎。以下数值不包含人工停留时间、窗口和辅助子进程资源。[同样本复跑包](machine/README.md)支持本机对照所选的旧便携版。换机器、调度和系统缓存都会改变耗时。

| 合成材料 | 可核对 | 签署写出累计 | CPU | 峰值 |
| --- | ---: | ---: | ---: | ---: |
| 12 节文字 | 16.130 秒 | 16.397 秒 | 5.593 秒 | 315 MiB |
| 24 节 Word | 16.107 秒 | 16.328 秒 | 5.921 秒 | 333 MiB |
| 双页混合 PDF | 14.783 秒 | 17.391 秒 | 8.265 秒 | 1104 MiB |

在 [5629afa9 第二次 Windows 托管验收](https://github.com/laubeing-droid/legal-cn-anonymizer/actions/runs/52575219592)中，产品源码、工作流和测量脚本未变。安装、真实窗口、下载复取、卸载、MCP、DSH 与隔离剪贴板再次通过。两次托管分配未固定在同一台机器上。第二次从启动到写出分别为文字 22.124 秒、Word 23.453 秒、PDF 25.878 秒。详细 CPU 和内存见[两组完整回执](evidence/ci.json)。两次耗时不同，不能按快的一组预估真实低配电脑。[第二份窗口截图](https://github.com/laubeing-droid/legal-cn-anonymizer/actions/runs/52575219592/artifacts/18167738210)留存至 2027-01-01 17:35 UTC，云端下载同样受限。

[托管回归](evidence/ci.json)保持红色。Windows 主回归 697/699，另跑的 18 项剪贴板所在 CLI 套件在隔离窗口站通过。Linux 715/717。两端仅缺业主私有底稿，均报 rules-canon 第 167、181 行。测试断言未降级。[该历史草稿](../followup/historical.json)仅在验收机原路径，8,385 字节、120 行 CRLF、UTF-8 无 BOM。[对照](evidence/coverage.json)9 组 56 行，42 项规则、9 项委托、5 项挂起，无多余或缺漏行，不代表已穷尽所有字段。早期其他失败处置见[上次交接](../README.md)。

同一产品提交在带原始草稿的云端 Linux 环境执行[完整回归](evidence/regression-d37ee073.json)，717 项通过，零跳过，耗时 502.51 秒。没有将内部底稿提交或随包分发。再次核验时在 packages/engine 执行下方命令，Linux 需安装 Xvfb、xauth、xclip 和导入测试的 Python 依赖。无私有草稿时仍会报告上述两处失败。

```sh
LCA_TEST_XVFB=1 node --test --test-concurrency=2 --test-timeout=180000 --test-force-exit --test-reporter=./tools/test-summary.mjs test/*.test.ts
```
