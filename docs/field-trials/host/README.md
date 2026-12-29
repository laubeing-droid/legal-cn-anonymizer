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
