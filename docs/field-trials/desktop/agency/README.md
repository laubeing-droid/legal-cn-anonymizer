# Windows e32fd970 交付与核对

[上手与还原](../../../LOCAL-WORKBENCH.md) · [图中定位](../office-next/codes/downloads/panel.png) · [同项目签署](delivered/project.json) · [弱机复验](../machine/README.md) · [十二票总账](#十二票与实际适用范围)

## 签署后收到什么

- 在「图片 → 对照查看」中，用「原图定位」只看二维码或条码，也可选择单个编号。切换只改变原图上的定位标记。看右边的实际遮盖效果。改框或撤销后要重新预览。[键盘与可访问性树](../office-next/codes/locate-ax.txt)记录一图 14 框，筛出 5 处码。两次自动操作脚本对预览请求、版本号的假设错误均有保留，改为核对实际版本变化和重新预览。
- [Word](../office-next/codes/downloads/labels.docx)和[Excel](../office-next/codes/downloads/labels.xlsx)各含三处二维码及两处条形码，含旋转及倾斜。工作台使用 ZXing，接收端用 ZBar 对照原图和解压后的嵌图。[旧版](../office-next/codes/before-readback.jsonl)和[本次](../office-next/codes/downloads/readback.jsonl)均从 10 处能读降至 0 处，指定业务值保留。这是定位和复核体验改进，不能据此推导识别率上升。[本次重启前后下载](../office-next/codes/downloads/windows-payload.jsonl)内容相同。下列命令在仓库根目录运行，需 Python、Pillow、pyzbar 与 ZBar、python-docx、openpyxl。复做操作还需 Playwright 与 Chrome。
- 云机用本次打包代码配 Linux 运行库和 Chromium 复跑了[租赁](delivered/project.json)、[折行](delivered/wrapped.json)、[收付款](delivered/agency.json)三批共 15 件。原件校验一致，页面外部请求为零。另对[混合批次](delivered/ui.json)签署三页扫描，隔离损坏的 Word 后继续处理下一份通知。[接收方](delivered/readback.json)按原始标注检查 PDF 像素及嵌图，14 处遮盖、8 项保留通过。第一次从错误目录调用复开脚本找不到标注，切到扫描目录后检查的是同一份下载。云机同期跑回归，未用这些时间计算提速。

```bash
office=docs/field-trials/desktop/office-next
python3 "$office/codes/receive.py" "$office/codes/downloads"
# KIT 为完整解压后的 Windows 便携版绝对路径，以下可在 Git Bash 中执行
out=$(mktemp -d)
export PYTHONUTF8=1 LCA_CHROMIUM="C:/Program Files/Google/Chrome/Application/chrome.exe"
LCA_TEST_CLI="$KIT/app/dist/cli/lca.js" LCA_RELEASE_CHANNEL="$KIT/models" \
  python3 "$office/exercise.py" "$out/copies" --codes --node "$KIT/node.exe"
python3 "$office/codes/receive.py" "$out/copies"
```

## 项目、接入与可靠性

[项目导出试验](../locking/shipped.json)在两个实际打包版本上重叠执行写入和导出。只有 CLI 的 lapx export 等待短锁，限 150 毫秒。短写时一次导出从 0/3 到 3/3。长写 330 毫秒时两个版本均安全退出，未留下对外文件，稍后重试均可用。成功的五份快照重新读取后版本、映射均一致。此试验证实存在短锁问题，不能据此认定上一轮并发断言失败的唯一原因。

本次接线包在 Juscite e02b5808 隔离副本的 [Electron 窗口](host/shell-e32fd970.json)中启动 10 个 DSH 插件，9 个客户端生效。未签署材料未发出，文本与 Word 核对并下载，文本逐字还原。[只读 MCP 接收端](host/mcp-e32fd970.json)实收 13 次预期副本，另有 14 次拒绝，含撤权、工具移除和参数变化后的重试。本地保留原件与真实值，试验没有向外部模型发送原件。未合入宿主，不能覆盖用户任意编写的脚本或未接入的网络出口。连续媒体的失败仍见下表。

[交叉打包](receipt-e32fd970.json)的安装程序 334,967,087 字节，便携 ZIP 342,449,300 字节。各自解开后对照 13,999 个程序文件、18 项模型和字体。NER 为 152,835,832 字节，摘要与原指定一致。[卸载清单](uninstall-e32fd970.json)按文件匹配。交付 EXE 未做厂商签名，托管 Windows 独立构建后执行。未在真实办公弱机上安装这一个 EXE。

[云机全量回归](regression-e32fd970.json)在独立历史草稿就位时 755/755，无跳过，589.917 秒，前后源码、测试与规则摘要一致。原草稿按指定字节和摘要核实，仍为旧对照草稿，未入库或交付。[托管全量回归](ci/52630541521.json)没有该文件，[Windows](ci/162867484110.json) 735/737、[Linux](ci/162867484475.json) 753/755，各失败于 rules-canon 的 167、181。没有删减断言。Windows CLI 专项沿用独立运行环境。

## 等待在哪里

[上一版的专用计时](ci/162860271033.json)在临时用户目录和受限环境中，空库工作台首次读取需 26.446 秒，重开 20.339 秒。同步等权限进程分别占 26.262、20.187 秒，包含 PowerShell 启动和权限处理。不能用这些值推算普通桌面用户首启，更不能以此为由删除权限检查。

云机将识别[分段计时](../machine/diagnostic-688b3466.jsonl)，十二节 TXT 模型加载 2.904 秒，第二遍推理约 4.512 秒。[同输入正反次序](../machine/cpu-688b3466.jsonl)的六次输出摘要一致。默认加载加识别 7.652 / 6.325 秒，申请关闭自旋 7.571 / 8.138 秒，单线程 13.282 / 10.331 秒。未证明关闭自旋生效或有稳定收益，未将测试设置带入产品。[原套件](../machine/before-688b3466.json)与[隔离计时](../machine/isolated-688b3466.json)为 Linux 辅测。

## 托管 Windows 实测

[Windows 52630541532](https://github.com/laubeing-droid/legal-cn-anonymizer/actions/runs/52630541532) 的 [26 步](ci/52630541532.json)通过，含离线识别、PDF、stdio MCP、DSH、无系统 Node 启动、安装、WebView2 原生窗口核对合成文本、签署、下载、升级、重开、卸载保留及剪贴板。[两张 WebView2 截图](https://github.com/laubeing-droid/legal-cn-anonymizer/actions/runs/52630541532/artifacts/18191472728)由 GitHub 暂存，云机下载返回 403，未另行目检。本文附图来自云机 Chromium 和隔离 Electron。

[Windows 计时与下载回执](ci/162867484636.json)中的三批均为打包工作台和 Chrome，脚本模拟核对，不含真人阅读。均复开 5 件，无失败，原件未改，页面外部请求为零。Word 和 Excel 的图码另做键盘定位、撤销、签署和重开。两份的嵌图 RGB 摘要与上面交付并独立扫码的相同。三页扫描签署领取 26.752 秒，PDF 摘要与交付文件相同。

|工作台批次|首件就绪|五件签署领取|确认次数|采样 CPU|峰值|文本还原|
|---|---:|---:|---:|---:|---:|---:|
|租赁|1.465 秒|15.482 秒|24|18.547 秒|520 MiB|未测|
|折行|2.270 秒|14.445 秒|38|20.422 秒|527 MiB|5 / 5|
|收付款|2.240 秒|15.153 秒|39|14.312 秒|514 MiB|5 / 5|

|独立复验工具|首次核对|其中等待权限进程|启动至签署写出|CPU|峰值|
|---|---:|---:|---:|---:|---:|
|十二节 TXT|27.787 秒|22.456 秒|28.069 秒|9.874 秒|361 MiB|
|二十四节 DOCX|26.792 秒|22.529 秒|27.074 秒|7.686 秒|326 MiB|
|混合 PDF|25.257 秒|22.584 秒|29.049 秒|12.389 秒|1043 MiB|

同一托管机的一般扫描试验工作台 0.910 秒就绪。独立工具每件另开进程。临时空库首次 34.664 秒、重开 23.884 秒。另建临时空库并带回系统目录变量后仍需 25.622 秒，其中 25.454 秒在等权限进程。仅增加系统目录变量未解决延迟。两种环境、不同托管机及一次测量均不能用于声称版本加速或代表真实弱机。

## 上一版 688b3466 交付与核对

[上手与还原](../../../LOCAL-WORKBENCH.md) · [复核界面](project/facts.png) · [换机与版本](recipients.png) · [弱机复验方法](../machine/README.md) · [接线说明](../../../../integrations/juscite/README.md)

## 收付款文书

五份新编合成文书在首次送入 0a5315e9 前独立标注并[固定摘要](cases.json.sha256)。[五份签署下载和本机还原](first/result.json)全部成功，原件未改。[接收端复开](first/reopened.json)未发现 27 处应遮有残留或 48 项指定保留内容改变。第一份却多遮了两个字，遗漏了收款人与另一方的代理关系。[逐字比对](first/checked.json)也判第一份失败。原先 754 项回归均通过，不能替代实际文书核对。

修正公司起点时要求金额后有代收或代付标志、公司后有相应动作，且模型另有机构起点证据。即使模型只圈到机构尾部，不能因此截短公司。修改后在相同五份材料上复跑，计入已知样本。工程人员在仓库根目录用干净打包目录 KIT 运行以下命令。材料均为虚构，复核脚本只适用于这些固定练习，不能代替律师签署。

```bash
set -e
trial=docs/field-trials/desktop/agency
(cd "$trial" && sha256sum -c cases.json.sha256)
out=$(mktemp -d)
python3 -B "$trial/../queue/batch/roundtrip.py" "$KIT" "$out/received" --agency
python3 -B "$trial/audit.py" "$out/received"
```

[接线方法](../../../../integrations/juscite/README.md) · [远程只读检索](host/mcp-trial.json) · [主链](host/replay.json) · [长附件](host/tool-trial.json) · [编辑器粘贴](host/editor.json) · [真实窗口](host/shell.json)

宿主均为隔离 e02b580，合成数据、本机接收端，接线 0a5315e9。首次工作区缺插件与编译目录，插件端点返回 404。解开同版插件并放入打包的引擎代码后重开，10 个插件启动，9 个客户端生效，已签署文本和 Word 可下载复开。远程检索实收 13 次，包括断线前到达的首次请求。撤销只读、移除工具或改变参数结构时，重连均未再交付。未合入宿主。

[首次 Windows 三批验收](https://github.com/laubeing-droid/legal-cn-anonymizer/actions/runs/52624441168)在第 16 步失败。用 Git 的 core.autocrlf=true 单独检出后，新语料摘要变成 6379b819944c444ccedea68b6b7926ed974f365ef63c507f0a37dbff0eb3bbaa，无法通过原有摘要校验。沿用上一套冻结样本的文件属性关闭这一个文件的换行转换。同一操作已检出原字节，摘要仍为 b64119aa9caa6fd72d426afb30ac4c99c69fb49bf97bc16adcdb9d96941342a3。保留原断言、标签与首测。

## 修正后复开

[688b3466 下载与还原](repeat/result.json)和[独立复开](repeat/reopened.json)均通过。原来多遮的两个字已保留，27 处应遮与 48 项保留无新增异常。五个 TXT 可从 repeat 目录直接检查。另测[折行文书](wrapped.json)、[换接收方与重启](editions.jsonl)和[收件方区分](recipients.png)。错误副本、错误备份口令被拒，恢复的旧版本按历史处理，私钥未迁移。两套资料库在同一云机上，未用两台真实办公电脑。

[接线包复开](host/shell-688b3466.json)直接使用随包插件与编译引擎，隔离宿主启动 10 个插件，核对并导出 TXT、Word，文本还原成功。解压版[检索实收](host/mcp-688b3466.json)与首次一致。首次组装验收环境时工具脚本缺少 LCA_HOST，朗读和 OCR 也缺本机运行库路径，按接线说明配置后通过。

## 只发送任务需要的事实

[扫描复开](scan.json)与[三页签署下载](scan-ui.json)使用本版引擎，下载 PDF 与[前轮签署副本](../queue/copies/copy.pdf)字节相同。[边缘](scan-edges.json)仍有浅色底纹差异。按既有[脚本](../scan/link.py)在 scan 目录运行 `python3 -B link.py ../queue/copies/copy.pdf`，由独立本机进程接收 9 次 HTTP 请求并识读金额及日期像素。[实收记录](disclosure.json)保留了此前五个对照，也加入跨会话的两组场景。

假设接收方已经掌握八条两期均已结清的候选记录，且已收到首期日期，余四条。再发第二期金额，即使没发首期金额及总价，接收端用差额也能缩至一条。若任务仅需判断是否付清，先本机计算两笔之和，发送一个字节的结清标记后仍余四条。若对方需要核对金额，标记不能代替金额。结清状态本身也可能敏感。此实验不改变本机原文和默认导出策略。

[拖动中换接收方与断线](../../disclosure/stream/rtc.md#拖动中换接收方和断线重连)只研究必要的操作回执。未把试验接到产品外发。

## 五件混合项目同机对照

控件、识别、签署、下载和接收方检查跑在云机上。从两套 Windows 载荷取出打包的 JS、规则、模型和字体，Node 和原生依赖用同版本 Linux 环境。工作台和子进程限两个逻辑 CPU，Chromium 和驱动用另外两个。内存不限，依次旧版再新版，各一轮。详情见[上一轮计时范围](../queue/README.md#批量处理的实际代价)。

|版本|工作台打开|首件就绪|五件签署领取|CPU|进程树峰值|确认次数|
|---|---:|---:|---:|---:|---:|---:|
|[8617ec56](project/old.json)|2.428 秒|3.871 秒|24.079 秒|19.546 秒|781 MiB|28|
|[688b3466](project/packed.json)|0.681 秒|2.994 秒|21.720 秒|18.507 秒|723 MiB|24|

[旧版复开](project/old-alignment.json)和[本版复开](project/packed-alignment.json)都用 2 TXT、2 Markdown 与一份 24 节租赁 Word，202 个目标出现位置与 56 项事实保持相同验收口径。项目内原被告的代号分开且跨件一致。批次无失败，页面无外部 HTTP 请求。[显示原值](project/facts.png)后按空格确认保留四组共八项，[可访问性树](project/facts-ax.txt)包括原值和作用范围。日期、金额以外的处置仍逐组决定，保留单处调整。若同一数值在多处出现、日期可能是生日、处置有冲突或不确定，保持逐项核对。

签署领取从选择文件开始，包含脚本点击和等待，未计真人阅读与纠错。RSS 为工作台进程树采样之和，可能重复计共享页。单次对照存在缓存与调度波动。首次开发试跑用时 24.662 秒，比上一轮 21.640 秒慢。未更改程序冷启动机制，也未用这组数据推定所有机器或长文都有改善。

## 安装检查和原始失败

- [安装与便携载荷](receipt-688b3466.json)均为 13,999 个文件，598,798,024 字节。安装程序 334,966,734 字节，便携压缩包 342,448,479 字节。包含 18 项模型和字体，NER 实体 152,835,832 字节。检查了[卸载清单](uninstall-688b3466.json)。Windows 在托管环境独立构建，云机交叉构建的 EXE 未在真实 Windows 上执行。安装包没有厂商签名。
- [0a5315e9 托管 Windows](ci/52623602338.json)完成 25 步，含原生 WebView2 确认日期金额、签署、重开及下载。[计时回执](ci/162844054497.json)记录两批。[688b3466 首试](ci/52624441168.json)的[失败定位](ci/162846866068.json)确为 roundtrip.py 第 17 行的原始字节摘要校验。其余安装、升级、卸载、MCP、DSH、扫描和单件复验均通过。
- [托管回归](ci/52624441049.json)失败。[Linux](ci/162846865892.json)及[Windows](ci/162846866249.json)缺独立内部草稿，rules-canon 的 167 和 181 不能通过。按业主要求不把草稿放入仓库或分发物。Windows 的 cli-full 按既有方式在产品作业中单独执行。
- [本机全量首轮](first/regression-688b3466.jsonl)保留与打包及其他试验重叠时的 754/755，LAPX 并发导出断言失败。此轮仅记录了用例行，无法归因为锁竞争或快照差异。[单独重放](first/lapx-alone.json)有 95 次写入、126 次等待、3 次导出，未见快照错配。没有修改该用例或放宽断言。

## 上一版托管 Windows

[Windows 产品运行 52625354634](https://github.com/laubeing-droid/legal-cn-anonymizer/actions/runs/52625354634)使用 5383125e 检出。与 688b3466 相比，调整了验收工作流和冻结材料的 Git 文件属性并补录文档，产品源码一致。[25 步](ci/52625354634.json)均通过，含打包后断网推理、stdio MCP、Cordis 与 DSH、本机工作台、安装、WebView2 原生窗口、升级、卸载保留和独立窗口站剪贴板。原生窗口实际核对了合成文本的日期金额，签署、下载、重开后再次下载并比对。托管机的[两张原生内容截图](https://github.com/laubeing-droid/legal-cn-anonymizer/actions/runs/52625354634/artifacts/18190036380)由 Actions 暂存，云机下载被拒（403），未另行目检。本文其他截图来自云机 Chromium 或隔离 Electron。

[三批实测回执](ci/162849954482.json)来自 Windows 打包后的工作台与 Chrome。每批五份全部签署、下载、复开，原件未改，页面外部请求均为 0。还原列仅统计执行过的文本还原。脚本操作时间不含人工阅读。

|批次|首件就绪|五件签署领取|确认次数|峰值|还原|
|---|---:|---:|---:|---:|---:|
|租赁项目|1.467 秒|16.119 秒|24|518 MiB|未测|
|折行与边界|3.055 秒|15.502 秒|38|531 MiB|5 / 5|
|收付款项目|2.266 秒|14.454 秒|39|520 MiB|5 / 5|

三页扫描签署下载用时 28.256 秒，文件摘要与[合成副本](../queue/copies/copy.pdf)相同。另用复验工具为每件启动独立进程，分别测得下列数字。启动到签署写出比上一次托管机上的 0a5315e9 慢约 6 至 7 秒，不同托管作业单次计时不能归因于版本变化。独立冷启动仍慢，桌面连续处理请在同一工作台打开材料。

|独立复验|首次核对|累计签署写出|CPU|峰值|
|---|---:|---:|---:|---:|
|十二节 TXT|28.371 秒|28.712 秒|10.671 秒|361 MiB|
|二十四节 DOCX|27.644 秒|27.971 秒|8.593 秒|325 MiB|
|混合 PDF|25.896 秒|30.001 秒|13.937 秒|1043 MiB|

云机具备独立草稿，停止同时打包后[完整复跑](regression-688b3466.json)耗时 438.522 秒，755 项通过，无跳过，含原来两项字段对照。前后源码校验一致。并发导出首轮失败原因仍未确认，不能用后次通过消除这一风险。

## 十二票与实际适用范围

原票均保留开放。只用合成材料。当前产品为 Windows 桌面使用，另附便携包。前次验收见[完整原记录](../queue/README.md#十二票现状)。

|票|可核对的结果|余下边界|
|---|---|---|
|#1|[规范](../../../../DESIGN.md)、[原值与代号并排](project/facts.png)、[键盘确认及可访问性树](project/facts-ax.txt)|下表只覆盖实际操作，不推定全部读屏软件通过|
|#13|[签署下载并复开](repeat/reopened.json)、[扫描像素和底层](scan.json)、[既有 Office 对照](../office-next/README.md)|旧格式、复杂嵌入对象和视觉识别仍需人工复开。视觉 PDF 失去可搜索文字层|
|#16|[工作台 CPU 与等待](project/packed.json)、随包引擎与模型，未发原材料给外部服务|无普通律所弱机及费用账单。长扫描、复杂表、短文本和单件启动各自口径见[前次对照](../turns/README.md)。没有验证千倍、资源降低 80% 或百万分之一|
|#5|[折行代号](wrapped.json)与[局部改稿还原](editions.jsonl)，错误副本被拒|须能确认所选签署版本和代号。图片、抹除或掩码无法据此还原|
|#7|[三个接收方](recipients.png)各自代号表。项目内角色一致，换人另做副本|仍要人核实实际收件人、同名异人|
|#8|[改原件后暂停旧版本、重启、移除撤销和清理](editions.jsonl)|不能撤回已经发出的内容。外部索引、记忆和第三方副本需宿主另核|
|#14|[换库、错误口令与历史恢复](editions.jsonl)、[前次复制目录](../../editions/portable-copy.json)|尚未实测两台办公真机|
|#3|[真实附件读取](host/tool-trial.json)，十轮普通追问各到达一次，无额外确认。未核别案问题留在本地|隔离宿主，未合入。任意脚本、Python、浏览器、第三方网络及账户授权未全接|
|#4|[主链标识与重发](host/replay.json)、[独立 MCP 只读检索](host/mcp-688b3466.json)按会话绑定|不能仅凭检索试验认定其他 MCP 工具或全链路日志可用|
|#15|[实际编辑器](host/editor.json)和[附件](host/electron.json)试验中本地保留原图，接收端取核准像素|仅已核图片及受限任务。真实客户对话、自由截图和日常宿主未上线|
|#6|[九次实收](disclosure.json)，按所需事实本地计算可减少特定查询披露|金额区间策略未启用，不能保证多次披露无法关联|
|#2|[中途切换和迟到重试](../../disclosure/stream/switched.json)及[此前音视频](../../disclosure/stream/rtc.md)|控制消息不含媒体。原屏裁剪和静音单通道仍有泄漏，不应自动发送|

## 界面核对

只登记本轮实际走过的入口。验表示相应操作和可见结果已核对，部表示局部验证，未表示未验证，无表示该步骤无此控件。当前云机 Chromium 视图与真实宿主试验不能代替 Windows 系统读屏软件。安装和卸载由托管机脚本运行，未目检安装对话框。

|入口|按钮名称|反馈|语义控件|颜色配文字|文字显示|布局稳定|普通控件非画布|键盘|命令面板|拖动替代|危险确认或撤销|密码遮罩|
|---|---|---|---|---|---|---|---|---|---|---|---|---|
|[工作台导入](recipients.png)|部|验|验|验|部|部|验|验|验|验|部|无|
|[文书核对](repeat/facts.png)|验|验|验|验|部|部|验|验|未|验|部|无|
|[扫描页](scan-ui.json)|部|验|部|部|部|部|部|验|未|部|验|无|
|[签署与领取](project/packed.json)|验|验|部|验|部|部|验|部|未|无|验|无|
|[恢复和清理](editions.jsonl)|部|验|部|部|未|未|验|部|未|无|验|验|

工作台通过 Ctrl+K、粘贴命令、Tab 与 Enter，备份时读取 Chromium 的实际辅助功能树并确认无密码原值。复核用空格确认显示的事实。扫描用 Ctrl+Shift+Enter、鼠标下一页、撤销与签署。未重验所有主题、缩放、窗口尺寸和读屏焦点。脚本见[版本和换库](../../../../packages/engine/tools/verify-editions.ts)、[复核批次](../queue/batch/batch.py)及[视觉验收](../scan/ui.py)。
