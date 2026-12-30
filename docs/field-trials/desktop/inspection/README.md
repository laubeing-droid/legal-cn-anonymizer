# Windows 桌面 c90aac6f 与 Juscite 接线 3facb871

[安装、签署和还原](../../../LOCAL-WORKBENCH.md) · [三页练习原件](in.pdf) · [已签副本](ordinary/copy.pdf) · [并排核对](ordinary/review2.png) · [小窗口](ordinary/small.png)

只交付 64 位 Windows 桌面。安装后从开始菜单打开「法律文书脱敏」。随包提供 stdio MCP、DSH、本地模型和识别组件。运行环境为 Windows 10/11、.NET Framework 4.8 和 WebView2。签署只记录核对决定，仍须检查实物。视觉 PDF 以图片页交付，不能检索底层文字，也不能从黑框还原像素。代号恢复和原件留存在用户自己的资料库中。

## 收件人拿到了什么

新编验收单把文字页、带噪点的扫描件和内嵌截图放在同一份 PDF。生成器、11 处应遮和 27 处保留的坐标、3 个隐藏标记和源文件在试用前[冻结](frozen.sha256)。只用合成信息。

- 旧桌面 d00f7a3f 已定位 11 框，但[默认](first/result.json)和[指定五项并加强识别](explicit/result.json)均在签署时返回 409。[补一框后](recover/result.json)又指向下一字段。[补两框的旧版输出](second/copy.pdf)虽可签署，解压重读时 [17 和 19 两项](second/readback.json)丢失。首次操作记录中的行数含批量按钮，实际框数以矩形清单为准。
- 根因是负责人姓名被遮盖后，角色规则跨行吃进下一字段。现在识别明确的下一个字段名及冒号，再从该字段起点重扫，同一角色的真实折行人名仍参与识别。复核列表也把负责人的姓名与机构区分开。
- 当前版[默认](ordinary/result.json)、[指定并加强识别](required/result.json)、[键盘调整后再签](keyboard/result.json)均首签通过。云机将包内编译程序、规则和实际模型配合本平台原生依赖运行，以 Chromium 操作工作台。三次下载的摘要相同，原件不变，浏览器外发请求 0。三次合计只有一份新样本，后两次不能再算盲测。
- [独立收件程序](receive.py)检查 PDF 对象、解压流、附件、批注、元数据、文字提取、嵌图与 PDFium 实际页面。云机另用 pdftotext。三路均保留 27 项、遮住 11 处，无已知隐藏标记、文本、附件或批注。[与旧签署版逐像素比较](ordinary/compared.json)只有误补框内 12,145 个黑像素恢复，第一页和第三页无变化。金额、日期及相邻标签未被框覆盖。检测深色源字迹与保留墨迹的办法不能证明任意文书的语义、字体和版式保真。
- [实际命令面板](keyboard/command.txt)和[可访问性树](keyboard/controls.txt)来自 Ctrl+K、回车放大、键盘定位、临时保留负责人、撤销、重做、再次撤销、签署前返回重新确认。1000×690 下实查右栏与并排页面，其他窗口及未走到的入口仍按[逐项记录](../agency/README.md#界面核对)列为部分或未验。
- 取前版原摘要一致的 12 篇合成材料，[新包默认](previous/legacy12.jsonl)仍覆盖 73/76，多遮非空字符 0。未遮的 3 处专业身份均计入默认缺口。[勾选律师和律所后重做两篇](previous/professional.jsonl)，逐份复开[核对指定写法和必留值](previous/verbatim.json)通过。按原设置保留的身份没有据此转成默认覆盖。既有开发集、复测和独立首试不能合并。

## Windows 实测与交付边界

[托管任务](https://github.com/laubeing-droid/legal-cn-anonymizer/actions/runs/52640921599)从 c90aac6f 另行构建。[30 步结果](ci/52640921599.json)和[原始计时](ci/162902228971.json)覆盖原生推理、PDF、MCP、DSH RC2、受限令牌、Windows 剪贴板、安装、原生窗口签署、升级与卸载保留。原生窗口从显示到首页 10.806 秒，其中等 WebView2 10.396 秒，重开 0.840 秒。独立工作台服务冷开读取空历史 320 毫秒。两项不是同一段时间。

打包的本机工作台在托管 Windows Chrome 处理混合验收单，首次复核 10.141 秒，签署下载并关闭 29.360 秒。收件程序按冻结位置核过 11 和 27 项。其输出摘要与云机不同，分别核验。另一个三页扫描样本 29.290 秒。租赁、折行、收付款各 5 份，整批签署用时依次 13.682、13.593、13.641 秒，需确认 24、38、39 次，后两批分别还原 5 份。代收附表两种设置均保持 39 项事实、6 条公式、图表，24 处指定项无残留，重启领取一致。另有 Word 和 Excel 嵌图定位、撤销、签署及重新领取。

[原生截图附件](https://github.com/laubeing-droid/legal-cn-anonymizer/actions/runs/52640921599/artifacts/18196441066)有访问权限和到期限制。[附件摘要](ci/artifacts.json)已核，云端下载被拒绝，未目检。本文直接展示的是云机 Chromium 的本机工作台截图。

[交付包离线检查](receipt-c90aac6f.json)中，云端交叉构建的 EXE 解包与便携 ZIP 逐项一致，共 13,999 个文件。实测 NER 模型 152,835,832 字节，SHA-256 与指定值相同。另核[卸载文件清单](uninstall-c90aac6f.json)。交付 EXE 未签厂商证书，尚无实体办公机对这份字节逐一复验。没有在 Windows 托管机导入私有历史底稿。[托管回归](ci/52640921570.json)的 Windows 745/747、Linux 763/765 都因 rules-canon 167、181 两项失败。云机以仓外原底稿复核 8,385 字节、120 行、CRLF、末尾换行、无 BOM 及 SHA-256，[全量通过 765/765](regression-c90aac6f.json)，零跳过，485.095 秒。底稿维持历史草稿性质。

## 等待与资源

同一云机限制两个逻辑 CPU，内存未限。先量出[各通道耗时](timings/profile.jsonl)再让已有 NER 线程与视觉模型同时加载，无法加载时仍拒绝复核。47 页 A4 合成扫描，准备输入后开始计时，建样期间的内存也计入峰值。各页有页码差异，正文高度重复。每轮转录、页评估和每个位置的摘要一致。只计初次检测，排除签署。每种设置各跑一次，并有同机其他工作，不能把小幅差异当作稳定提速。

|设置|首页可复核 秒|全部识别 秒|CPU 秒|峰值 MiB|
|---|---:|---:|---:|---:|
|[原版](timings/47-old.jsonl)|9.035|80.126|151.728|1515|
|[关闭视觉内存池](timings/47-low.jsonl)|9.688|91.650|170.196|1260|
|[关池并提前加载](timings/47-prime.jsonl)|8.502|97.163|178.536|1159|
|[保留内存池并优先渲染首页](timings/47-priority.jsonl)|5.490|90.422|166.780|1501|
|[采用并行加载，保持原渲染顺序](timings/47-focus.jsonl)|5.398|78.642|148.539|1523|

以下用新旧实际打包代码，按[先新后旧](timings/cpu-forward.json)、[先旧后新](timings/cpu-reverse.json)各一次。表内均按旧 → 新列出秒数。每个单件新开资料库，签出是启动至写出的累计时间。两轮每轮 8 项均通过。单次进程 CPU、峰值、复核、改动、签署、重开和还原耗时见各文件。TXT 和 PDF 下载逐字节相同，DOCX 封装摘要不同，[解压后全部条目一致](timings/downloads.json)。

|材料|第一轮首核|第二轮首核|第一轮签出|第二轮签出|
|---|---:|---:|---:|---:|
|12 节 TXT|9.636 → 13.141|9.745 → 8.514|9.889 → 13.321|10.106 → 8.674|
|24 节 DOCX|6.952 → 6.422|7.874 → 7.896|7.134 → 6.619|8.207 → 8.077|
|两页混合 PDF|5.941 → 5.334|6.553 → 6.659|12.554 → 12.749|13.050 → 13.144|

混合 PDF 全部页面就绪分别少等 0.826 和 0.111 秒，签署阶段多用 1.024 和 0.185 秒。独立复验依旧耗时。冷开时的磁盘缓存、处理器频率与其他租户未控制。未测律师真实阅读、人工补改、宽带、耗电和办公机账单。安装包约 335 MB，解包程序文件合计约 599 MB。受测脱敏流程无外部推理调用费。没有同质量收费竞品实测，也没有速度千倍、价格千分之一或资源降八成的证据。单侧 95% 上界低于百万分之一在独立同分布且零漏的前提下仍需至少 2,995,731 个独立标注出现，当前资料不支持这项结论。

## 重跑

在本目录使用 CI 中固定的 Python 依赖和 Chrome。KIT 指向已解压的完整程序目录，LCA_CHROMIUM 指向 Chrome 的绝对路径。请用空输出目录名。材料均为虚构。

```sh
sha256sum -c frozen.sha256
python submit.py "$KIT" trial --small --keys
python receive.py trial
python compare.py trial
python submit.py "$KIT" specified --specified --extra
python receive.py specified
```

[同机复验工具](../machine/README.md)分别以两种顺序运行。用 `python compare_downloads.py 第一轮结果目录 第二轮结果目录` 检查两轮实际文件。47 页脚本在 packages/engine 下以 Node 26 运行 `node tools/bench-visual.ts 47`。首次运行须核对本地模型和字体。

## 按原 12 票交接

早先的逐项条件见[桌面总账](../agency/README.md#界面核对)、[工作簿](../accounts/README.md)和[接线说明](../../../../integrations/juscite/README.md)。本轮没有关闭任何票。下表中标为前轮的资料不计为本版新测。

|票|实际覆盖|未证部分|
|---|---|---|
|#1|[定位与确认](ordinary/small.png)、[命令搜索](keyboard/command.txt)和键盘改判，复用同一套界面与 [DESIGN.md](../../../../DESIGN.md)|部分窗口大小、读屏软件和全入口 12 项|
|#13|[混合 PDF](ordinary/readback.json)、[复杂表格](packaged/default-readback.json)、托管机 Word 与 Excel 嵌图复开|旧二进制格式、任意第三方对象、WPS 及打印保真|
|#16|安装、启动、识别、签署、领取、实物和两核对照|普通低配实机、真实人时与总成本、极低漏率|
|#5|托管机折行与收付款各复原五份，前轮[改写稿按位置恢复](../agency/editions.jsonl)|重排与歧义仍需裁决，纯掩码不可逆|
|#7|工作台项目复用，前轮[按接收方领取](../agency/recipients.png)|须本人核实真实接收人及同名关系|
|#8|本轮重启复取，[前轮更换、停用与移除](../agency/editions.jsonl)|用户取走的副本、外部索引与远程记忆无法由本程序追回|
|#14|[前轮换库和密码反例](../agency/editions.jsonl)、[复制目录](../../editions/portable-copy.json)|两台真实办公电脑迁移|
|#3|[隔离 Electron 挂载](packaged/receipt.json)、[MCP 手动、Pi 和代理路由](packaged/from-zip.json)，前轮[附件追问](../agency/host/tool-trial.json)、[知识库](../agency/host/ks-trial.json)、[OCR](../agency/host/ocr-trial.json)及[朗读](../agency/host/speech-trial.json)|未合入宿主主线，任意 Python、浏览器、外部进程、音轨和网络未覆盖|
|#4|接线包核对本地线程、请求和追踪头，[修正前](packaged/paths-before.json)与[修正后](packaged/paths-after.json)相同流程，协议身份仍可用|服务 URL、凭据及未识别的自定义头需要宿主确认|
|#15|前轮[实际编辑器粘贴](../agency/host/editor.json)，本机看原图，模型取核准像素|仅已核任务，未覆盖任意图像和工具|
|#6|[前轮九次接收](../agency/disclosure.json)，本地核算可减少不必要的金额披露|日期、金额等事实仍可关联，不默认改金额|
|#2|[前轮隔离 WebRTC](../../disclosure/stream/handover.md)对比换人、断线及过期前后 156 帧与 962 块音频|裁剪仍可能漏拖影和二维码。未接真实麦克风、任意桌面和持续会话|

Juscite e02b580 上实测已授权检索，三路各两次正常送达，一次切线程、一次改金额和撤销后的请求各未送出。采用本机合成接收端，未把原件传给云模型。宿主路由测试走注册的 HTTP 处理函数、真实 SQLite、审批与 SDK。未声称每条路径都在完整 Electron 窗口点过。接线包须在独立宿主按版本应用。所附 Windows 桌面无需该包即可独立工作。

## 同一桌面源码的第二次运行

仅接线包变更后，[3facb871 的托管 Windows 复跑](https://github.com/laubeing-droid/legal-cn-anonymizer/actions/runs/52642236301)在批量复核的最后一组等签署响应超时。[任务](ci/52642236301.json)和[错误定位](ci/162906633428.json)保留。三页 PDF 此次独立通过，首页 7.843 秒，全件 23.937 秒。云机另用打包脚本和 Linux 依赖完成[普通](packaged/batch.json)、[还原](packaged/roundtrip.json)与[代收](packaged/agency.json)三组共 15 份签署下载，其中 10 份还原。云机结果不能消除 Windows 超时。下一轮单独复现副本写入先于签署回执完成的情况，现有记录不足以断定这就是托管超时的唯一原因。
