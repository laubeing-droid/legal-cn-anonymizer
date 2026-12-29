# Juscite 桌面接驳实测

本次在云端用隔离的 Electron 窗口跑 Juscite e02b580828ccc4905f5ae89376ff9e1311b0d3dc，覆盖主窗口、预加载、Pi 子进程、DSH 服务插件、知识库子进程及本机复核。测试基于开发目录，未改 Juscite 原仓，未打 Linux 产品包。Windows 正式桌面分发、系统默认浏览器及其权限提示仍须在真机验。

[打开实际窗口截图](privacy.png)　[复验程序](../../../integrations/juscite/desktop-trial.mjs)　[宿主补丁](../../../integrations/juscite/desktop.patch)

## 真实发现

- “打开正文本机复核”被主进程的 HTTPS 白名单挡住，原日志为 `open-external rejected: EXTERNAL_URL_NOT_ALLOWED`。原界面忽略了 `{ok:false}`。同时影响领取和还原。修复保留原有网站白名单，仅由主进程记录经本机隐私接口成功返回的具体回环地址，限定原窗口主帧、60 秒、一次打开。任务轮询可取得新授权。拒绝任意端口、改路径、改查询参数和已消费链接。若链接失效，提示刷新。
- 复核台确认签署后，宿主仍停在“检查签署并领取文件”。关闭浏览器标签也无效。原因是独立 CLI 签署后继续监听，宿主则等待进程正常退出才复制文件。补丁在查看状态或领取时，对已产生文件的任务复用复核接口，核对事项、已签署状态、输出路径后再请求该任务结束。仍由原子进程正常退出后固定交付文件。不会替用户签署。独立视觉复核服务有自己的完成流程，本轮未改。
- 原镜像仅带 Windows 的 KS SQLite 插件，云端补入同为 13.2.0 的 Linux 原生模块后才能测完。补装官方排程锁文件的依赖，按宿主脚本编译 MemOS。十个服务插件全部启动包含 KS 和 LCA，不代表所有供应商的模型调用都接入脱敏。

## 复跑条件

本机测试脚本只给接线维护者使用。使用已授权源码的隔离副本和全新空目录，勿从日用账户启动。环境是 Xvfb、Node 26.15.1、Playwright Core 1.66.1、系统 Chromium、Electron 45.5.0 Linux x64 官方包 SHA256 `36b44cd0c3d355ee74557bea2353e4539f96e1a09733a52a052bd093134a6142`。以宿主锁定版本构建。测试镜像没有 Windows 独有的电脑操控二进制及语音包，Windows 目标 Node 26.13.1 及 Electron 45.5.0 还要按宿主发布流程复验。

1. 用 `git archive` 取宿主上述提交的 runtime、shell-source、tools、packaging/scripts、plugins/dsh-engine 等开发目录。下列命令均在这个临时副本根目录运行。LCA 指向已构建的脱敏仓库绝对路径，DSH_ZIP 指向插件包。本次取 ff0badd3 的 DSH 压缩包和云端工作树已构建引擎，以回执的入口文件摘要为准。
2. 先按宿主流程准备 runtime/node_modules 和 Pi SDK 补丁。SheetJS 0.20.3 使用 [原复跑脚本](../../../integrations/juscite/verify-isolated.sh) 中 `--host-xlsx` 所核对的宿主随附依赖。按照 packaging/scripts/stage-plugins.mjs 安装 schedule-time-lock.json 到 schedule-links/vendor/@deepseek-ai/dsh-util-time，编译 knowledge/upstream/MemOS 并复制资源。在 Linux 隔离环境中，从 runtime/node_modules/better-sqlite3/prebuilds 拷贝 linux-x64.node 到 knowledge/ks/node_modules/better-sqlite3/prebuilds，二者同为 13.2.0。该文件 SHA256 为 `1a03a2916dd210925f8a074d460f0f7a2a28b1aeed2a1c3e2bf1a3b0322276cf`。
3. 解开 Electron 到 electron/。shell-source 锁文件中两条 npmmirror 地址在本环境返回 403，临时改用 npm 官方注册表，保留原锁定版本和完整性校验。小米字体归档 MiSans.zip、MiSans_L3.zip 均返回 403，未运行发布字体预处理。使用已有系统中文字体，原始预期摘要见宿主 tools/stack-lock.json 的 uiFonts。只在封闭合成测试容器中禁用沙箱，不建议用户绕过任何系统保护。

```bash
kit="$LCA/integrations/juscite"
git apply --check "$kit/outbound.patch" "$kit/desktop.patch"
git apply "$kit/outbound.patch" "$kit/desktop.patch"
(cd runtime && npm run build)
mkdir -p runtime/plugins plugins/dsh-engine/node_modules vendor/anonymizer-runtime/packages
ln -s "$PWD/runtime/node_modules" plugins/node_modules
ln -s "$PWD/runtime/dsh-shims/@deepseek-ai" plugins/dsh-engine/node_modules/@deepseek-ai
ln -s "$PWD/plugins/dsh-engine" runtime/plugins/dsh-engine
unzip -q "$DSH_ZIP" -d vendor/anonymizer-runtime
ln -s "$LCA/packages/engine" vendor/anonymizer-runtime/packages/engine
ln -s "$LCA/models" vendor/anonymizer-runtime/models
(cd shell-source && npm ci --ignore-scripts && npm run build && node_modules/.bin/electron-vite build)
LCA_PLAYWRIGHT_ROOT="$PLAYWRIGHT_ROOT" xvfb-run -a -s "-screen 0 1500x1000x24" node "$kit/desktop-trial.mjs"
```

PLAYWRIGHT_ROOT 是装有 playwright-core 的目录。脚本创建独立资料目录。不传入供应商密钥、不连接外部模型。用真实 IPC 处理复核、下载、还原，在桌面 URL 校验通过后，把操作系统的打开动作转交给隔离 Chromium 或本地 HTTP 接收方。DSH 插件另走预加载层的 runtimeRequest，验证的是真实插件处理流程，不是点独立插件侧栏。自动操作合成样本，只能证明该接缝实际可用。模型调用、KS 后台外发与联网重试另见[出口复验](../../../integrations/juscite/README.md)，这些请求未在本桌面试验中发出。

## 这次领到的文件

[宿主签署界面](signed.png) · [TXT](signed.txt) · [DOCX](signed.docx) · [运行回执](receipt.json)

- 主窗口出现 3.073 秒，九个前端插件全部加载并查到 DSH 状态用时 26.505 秒。三次复核加启动及下载合计 87.163 秒。每次操作四次确认，包含自动脚本等待，不能当作模型推理速度。桌面首启和确认次数仍有改进余地。
- 粘贴文字、独立 DSH 插件、Word 文件选择器分别送入相同的合成内容，Word 将姓名拆成两个文本段。三个结果均保留角色、日期、金额，遮掉姓名和电话。文字和插件两路经本机还原逐字一致。复核前插件不交付。检查主进程 shell.log 未出现这两个测试值，未覆盖所有系统日志。没有模拟真实案件或独立盲测。
- 独立接收方以 python-docx 1.2.0 重开 Word，拼接段落后和 TXT 逐字相同。逐项复核 17 个 ZIP 条目的 UTF-8、UTF-16LE 和 XML 拼接文本，两处必遮值都未找回。本例没有嵌入图片或对象。主窗口实测四次拒绝，另以主进程编译产物验证跨帧、过期与重复使用均拒绝。DOCX 含创建时间，重新跑不要求哈希固定。

## 桌面模型接驳

[实收回执](runtime.json) · [复跑脚本](../../../integrations/juscite/runtime-trial.mjs)

在上述临时构建目录复跑，新脚本用同一版本的主程序、预加载及渲染资源创建隔离启动目录。只有启动入口由试验提供，用它注册本机绑定并指定模拟接收端。调用通过 Electron 主窗口的 `window.dsGui.runtimeRequest` 进入 IPC，实际运行 `startReviewedRuntime`、SQLite、Pi SDK、DSH 和 KS 子进程。没有点击聊天发送键，未访问公网模型。实际客户端资料授权与配置仍须在宿主接线。

```bash
LCA_PLAYWRIGHT_ROOT="$PLAYWRIGHT_ROOT" xvfb-run -a -s "-screen 0 1500x1000x24" \
  node "$kit/runtime-trial.mjs" > runtime.json
```

1. 旧补丁用同一线程真实连续提问时，首句成功，后两次在 Pi 预处理遇到 `outbound_unknown_field`。前一轮的回复含 `responseId`、`rawStopReason`、`durationMs` 和 `thinkingLevel`，过去只回放拼装的历史时遗漏了这些字段。现将这类回复诊断信息留在本机。按 Pi SDK 的 transformMessages 语义不重放未完成的助手回复。原文、工具消息和最终请求体仍分别受检。
2. 接线后同一线程提交付款材料、按日期梳理、继续，接收方实收 3 次流式请求，分别有 2、4、6 条消息。三个回合耗时 345、120、113 毫秒，包含轮询与本地模拟回复。更换线程或撤销绑定后，接收方未再收到请求。材料在本机仍为原文。
3. 同一进程通过实际知识库上传入口送入合成 Markdown，机构名同时出现在文件名和正文。KS 用真实数据库完成分析、生成两次请求。接收方收到代号文件名和金额。回读原文不变，重开新生成的知识库页能找到带代号的付款事实。随后将金额从 880 改成 881 元，本机读回新值，KS 再次请求授权时被拒，原有授权不能直接用于改稿。五份实收请求的请求头和正文均未找回指定机构名、本机路径、会话与回合 ID、知识库 ID 或测试供应商回复标识。
4. 仅验证预先指定的合成副本和空知识库首份材料，脚本用两组固定摘要限定主机模板和已知输出。这里的 SHA256 只校验测试夹具，不能替代用户核对。没有接入任意知识库模板、新回复自动放行或多任务授权。聊天这次明确关闭工具和长期记忆。独立 MCP、Python、语音和其他供应商仍有自己的网络通道。OCR 的自定义上传端点由单独试验覆盖，当前桌面模型脚本未发送 OCR。常规入口仍需宿主传入授权绑定，缺少它会暂停上述受控发送。

## 剪贴板截图、同时附图与重启追问

[首败](attachments-first.json) · [实收回执](attachments.json) · [像素核对脚本](../../../integrations/juscite/attachment-trial.mjs)

在上述隔离构建目录运行，额外需要 xclip，必须用专门的 Xvfb 屏幕。临时目录内只处理脚本生成的测试材料。程序会写入该屏幕的剪贴板。

```bash
LCA_SCREENSHOT_TRIAL=1 LCA_PLAYWRIGHT_ROOT="$PLAYWRIGHT_ROOT" \
  xvfb-run -a -s "-screen 0 1500x1000x24" node "$kit/runtime-trial.mjs" > attachments.json
```

- 用 4669f83a 接线包、e02b580 宿主运行时单独传一张已核图和一句已核文字，首次提交及追问均在 Pi 返回 `outbound_review_new_text`，接收方实收零次。宿主会把文件信息等再次拼进提问，历史附件也会在每次追问重新附加。此前单独测试过附件存储和 Pi 请求，漏掉了这次拼接。
- 修订限于绑定外发处理的 Pi 通道。仅在全部附件均能对应视觉输入时省去宿主自行添加的文件清单，保留原问题和图片检查。纯文字后备、混合文档仍须检查。历史中已有的图不重复添加，主动再附仍发送。重启后从本机原附件恢复，重建给模型的消息时不附内部 ID。不会删除或改名本机材料。
- Linux Electron 45.5.0 通过真实剪贴板 IPC 读回 380×1840 的长图，另经附件入口加入 380×465 的文件。进入原宿主附件库、线程、Pi SDK。回环 HTTP 收到四次请求，分别带 2、2、3、2 张图，对应初次、纯文字追问、明确再附第二张、关闭应用重开同一线程再追问。含本机模拟回复和轮询的回合耗时分别为 746、218、215、828 毫秒，首启 17.583 秒和重启 15.743 秒另计。普通追问仍会把历史图传给无状态模型，第二次请求为 125360 字节，未实现免传。
- 实收的 9 份图片逐张解码，顶端 82 行均为不透明黑色，其余含金额、日期的像素与对应输入一致。请求正文和请求头未找到指定机构名、宿主目录、附件或当轮标识、原图编码和测试供应商回复标识。本机两个附件读回与输入逐字节一致。替换成同尺寸的新图后，该次请求停在 `outbound_image_review`，没有第五份外发。
- 试验调用桌面剪贴板和预加载接口，未在已配置供应商的聊天框中按 Ctrl+V 或点击发送。采用测试启动入口和事先核对的矩形，重启后重新装载同一测试授权。未验证真实用户的持久授权、自动识图准确率、Windows 剪贴板、任意文件混排或第三方服务。重启时沿用宿主对历史附件按 ID 去重的逻辑，无法由本例证明所有图片和原提问之间的时序关系均可恢复。

本补丁另复验[原有文字与知识库流程](after-attachments.json)。Pi 实收三次，KS 实收两次，换线程、改稿、撤销绑定未新增请求。两个宿主补丁在指定版本可一并应用，复原的两份 TypeScript 改动与实际编译文件逐字节一致。

## 在真实对话框按 Ctrl+V

[#15 首败](editor-first.json) · [首次成功后的复查](editor-before.json) · [编辑器试验入口](../../../integrations/juscite/editor-trial.sh)

此项在同一 e02b580 的 Linux 隔离宿主进行。模型名单和流式回复由回环 HTTP 接收端提供。用测试启动入口绑定指定线程、接收方和问题范围。通过设置 IPC 配置一次性回环资料，用实际线程接口建立空会话。之后由 Playwright 在 Electron 主窗口打开会话，按 Ctrl+V 粘贴，在聊天输入框询问“这笔款什么时候到的？”，按 Enter，再追问，关闭程序重开同一线程。脚本不直接调用发送或上传接口。测试专用 Xvfb、会话总线、密钥环与用户资料全部独立。不操作用户剪贴板，也没有向供应商发送图片。

复跑需要前述宿主构建，另需 xclip、Xvfb、D-Bus、GNOME Keyring、libsecret 与 Noto Sans CJK SC。使用空的收件目录，避免覆盖已有文件。

```bash
receipts=$(mktemp -d)
LCA_PLAYWRIGHT_ROOT="$PLAYWRIGHT_ROOT" LCA_RECEIPT_PNG="$receipts/received.png" \
  bash "$kit/editor-trial.sh" > "$receipts/editor.json"
```

1. 无 OS 密钥环的初始桌面拒绝保存凭证。试验使用临时 GNOME 密钥环，检查 Electron 选中 gnome_libsecret。第一次启动夹具未向运行时提供与界面一致的 profile ID，按回车会出现 model_selection_unavailable。补齐测试启动参数后，Pi 仍报 outbound_review_new_text，两次均未向模型端发送材料。初始计数只看了顶层工具数，漏数系统消息里的工具声明。
2. 普通编辑器实际附加 63 个工具声明。此次只授权回答截图内容，外发副本去掉工具声明，保留原始问题、工具消息和其他检查。没有去改本地工具权限。允许模型使用工具的任务不能照搬这项缩减。试验仍拒绝模型回调本地工具。
3. 试验截图为 690×1210，三处使用合成机构名，其中一处加空格。脚本给识别器原始像素和一个指定词。PP-OCRv6、pageTerms 和图像写回复用 LCA 实现，没有为遮盖指定坐标。重新解码检查框内外全部像素，再次 OCR 和复验指定词。两次 OCR 使用同一模型。独立校验用绘制指定词前后的无损图差分检查实收像素，避免两次 OCR 都认错还通过。接收端亦检查消息、请求头、本地路径、附件 ID、原图编码、用户提问和实际回复。

[最终试验回执](editor.json) · [从请求体提取的 PNG](editor-received.png)

粘贴后预览像素和本机保存的字节均符合输入，回车前没有模型正文请求。接收方收到三次对话 POST，另有两次 GET 查询本地模型名单。每次对话一张图，三份图逐字节相同。每份中 6523 个应遮字形像素全部不透明且为黑色，另有 9876 个保留字形像素完全不变，含转账日期和金额。回复在客户端可见。再粘贴同尺寸的另一张图按 Enter，收到 outbound_image_review，没有第四次对话 POST。此次没有要求律师选择框或再确认。发送的图片均为同一合成材料，不能把追问当新的召回样本。

| 从按 Enter 到接收方实收 | 初次 | 同线程追问 | 关闭应用重开后追问 |
|---|---:|---:|---:|
| 上一版载入完整视觉复核模块 | 9462 ms | 75 ms | 6566 ms |
| 此版仅载入截图所需模块 | 9435 ms | 253 ms | 4573 ms |
| 此版发送正文 | 45931 B | 46065 B | 46140 B |

- 此版复用原有图片写回，省去加载 PDF、签名和复核面板，仍逐像素核对完整输出。两版接收 PNG 的 SHA256 相同。首次 OCR 环节所在的 Juscite 运行时进程最高 RSS 从 843 MiB 到 758 MiB，重开后的进程从 886 MiB 到 798 MiB。未统计整台电脑，初次识别等待仍长。两轮云端资源负载不同，前一轮启动 17.037 秒，此次 40.311 秒，重启到再次进入会话分别为 18.092 和 26.952 秒。单次数据无法证明稳定提速。
- 回执中的 composer 依次记录本次请求可见的图片数、工具声明数、Pi 消息数。ocr 依次记录处理毫秒、遮盖框数、覆盖像素、运行时进程峰值 RSS（KiB）、阶段进程 CPU 毫秒和阶段前后 RSS（字节）。本轮两次 OCR 环节均含读入模型和重扫。普通追问走现有会话已核图片缓存，未重复 OCR。重启后重新取本机原件处理，未跨进程保存可外发授权。
- 仍限已知测试图、指定词和固定接收方。脚本以独立字形校验充当这份合成材料的核准依据，不对任意截图自动放行。未验证真实头像、二维码、Windows 剪贴板、同时粘贴多图、上传尚未完成就回车、撤下部分图片、混合文档和真实公司业务。新图被拒时尚缺在图上指出问题的位置和就地核准重发。真实模型服务、收费和正式授权均未接入。

## 模型要求读取本机附件

[接线器](../../../integrations/juscite/attachment-read.mjs) · [复跑脚本](../../../integrations/juscite/tool-trial.mjs) · [首败](tool-first.json) · [Word 回执](tool-docx.json) · [文本回执](tool-text.json) · [同名改稿](tool-swap.json) · [接收端实收正文](tool-received.txt)

复用上面的隔离宿主构建和 Node 26。实际运行版本 e02b580 与核对时 Juscite 镜像的 7fde0b3 之间只有一份交接文档变更。这里从空数据目录调用运行时 HTTP 接口，无需启动图形桌面。生成 Word 夹具需 Python 3 的 python-docx 1.2.0。在没有 .git 的临时宿主根目录中运行。可选的实收正文输出路径必须尚不存在。

```bash
export LCA_HOST="$PWD"
trial="$LCA/integrations/juscite/tool-trial.mjs"
LCA_TOOL_RECEIPT="${TMPDIR:-/tmp}/tool-received.txt" node "$trial"
LCA_TRIAL_TXT=1 node "$trial"
LCA_TRIAL_TXT=1 LCA_TRIAL_SWAP=1 node "$trial"
```

前一轮桌面聊天试验关闭了模型工具。本轮启用宿主内建的 `read_document_attachment`。实跑 `startReviewedRuntime`、SQLite、附件存储、Pi SDK、真实工具和流式 HTTP。模拟提供方只在本机回环地址收发。读取动作由它返回的工具调用触发。Word 正文的机构名横跨不同字重的文字段，文件名、作者和工作区亦含该测试值。单独一份 TXT 用来检验没有截断的工具返回。

1. 首次接线时，宿主在已核问题后追加的是包含路径、附件 ID 和原文的材料清单，Pi 暂停发送。窄化工具声明并识别完整清单后，成功发出一次请求并读到原件。实际工具结果还有 `details` 和 `durationMs`，只去掉前者仍报未知字段。Word 首次提取和复用索引时清单模板也不同。现在只对两种完全匹配的清单和成对返回的指定读取操作做转换。
2. 首包只含已核问题、文件代号、固定系统上下文和该工具声明。模型拿代号索取附件后，宿主按原线程权限用真实 ID 读取，本机原名文件和存储字节摘要不变。37,028 字节 DOCX 的本机工具输出已截成 5,076 字符。接线器比对整个原件、完整已核提取文本与宿主截断输出的摘要，未尝试从片段解码文档。第二包只在工具结果中给出已核副本，保留 8,800 元货款与付款日。连续追问第三包保持同一文件代号和成对的调用代号。
3. 每种文件各收四次 POST。跨线程的模型请求被挡，本机跨线程且跨工作区直接读附件得到 HTTP 403。第四包是合法的继续请求，对方随后返回未登记的文件代号。宿主拒绝映射，没有后续工具结果包。撤销后的追问也未发送。另起的同名改稿试验在对方收到文件代号后、工具执行前改选另一份金额为 8,801 元的材料。旧代号失效，实收仅首包，两份文件均保留。
4. 请求头和正文中未检出指定机构、文件名、主机目录、原附件标识、原始文件编码前缀、会话与回合标识或本机工具调用 ID。接收端还逐包检查实际工具结果与核准文字完全相同。Word 首问和追问分别为 1,256、96 毫秒，TXT 为 788、102 毫秒。包含本机轮询和合成回答。无公网模型延迟，无人工计时。
5. 宿主将同一次调用存为流式和最终两条本地结果，见 `server/tool-stream.ts` 和 `delegate/pi-delegate.ts`。本次每个含历史的实收请求各有一对调用与结果，仍会重发已核文字。未改本地历史。合成测试仅批准单附件、指定问答与副本。未覆盖工具会话重启后的旧代号恢复、任意回复、多附件、未提取的嵌图、第三方工具和 Windows 客户端。这里的批准来自隔离试验入口，正式宿主还需接入实际选择与授权。
