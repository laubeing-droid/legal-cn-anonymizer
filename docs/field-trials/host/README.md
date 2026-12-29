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
