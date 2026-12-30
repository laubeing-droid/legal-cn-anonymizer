# f762de90 内部试用包

[使用和备份](../../LOCAL-WORKBENCH.md)　[包大小和 SHA-256](archives.json)　[托管工作流](https://github.com/laubeing-droid/legal-cn-anonymizer/actions/runs/52554777666)

从干净检出按已提交内容构建，Node 26.15.1。单独的 LFS 取件目录收到 152,835,832 字节的 model_int8pc.onnx，SHA-256 为 22182b3d3b7230ddd0a52eb4762a091466ca0493caa6e4547b465d43fde0546f。在 Windows ZIP、Linux tar.gz 和网页 25 个模型分片还原后分别核对。缺模型实测会阻断。仅供内部试用，权重分发许可的两份来源说明见[原交接](../../CLOUD-HANDOFF.md)。

| 交付 | 本轮操作 | 适用环境 |
|---|---|---|
| browser ZIP | 检验 ZIP、52 个文件与干净构建的内容逐字节相同。解压后进行键盘输入、边界纠正与下载。托管机在 file 页面实跑离线验收 | Chrome 159 Windows、Linux。云机 Chromium 156 仅在本机静态服务上运行 |
| win32-x64 ZIP | 云机交付件核对 ZIP、PE、启动脚本、模型、文件总数和签名识别线程。托管 Windows 从同一源码独立打包运行，测启动、原生推理、PDF、MCP、签署下载、还原与隔离剪贴板 | 交付件由 Linux 交叉打包，未将这份 ZIP 原样传到 Windows 开机测试。未获律所策略、杀毒或实际低配机结果 |
| linux-x64 tar.gz | 从包内解压启动，执行[推理、字体渲染、MCP 与服务恢复](prod-linux-portable-runtime-evidence.json)。[实际浏览器](portable.txt)检查 TXT、Markdown、DOCX、XLSX、DOC、XLS、照片及 PDF，篡改代号表被拒绝，重启后历史有效 | glibc x64。无需系统 Node 或仓库运行依赖。签署、下载由自动交互驱动 |
| dsh ZIP | 入口与客户端同源核对。[实际 Cordis 挂载](cordis.json)，SDK 0.4.0-rc.2，浏览器确认五项，签署、下载、原样还原、篡改拒绝、卸载 | 另配本地便携引擎。使用测试宿主外壳，未在官方完整客户端装机 |
| juscite-connector ZIP | 独立解压，安装锁定依赖、编译，在 e02b580 隔离宿主编译 runtime，加载 6 个原生 SDK 补丁。用本机 HTTP 和子进程做[独立重放](bridge.json)，对比收到的全部状态、拒绝、表格、OCR 和 KS 记录 | 需要有权访问指定 Juscite 源码，见[执行步骤](../../../integrations/juscite/README.md)。未更改真实宿主 |

未将私有资料库、用户备份、真实凭据或运行日志放入安装包。分享软件用干净压缩包，切勿复制用过的旧版安装目录。跨账号、升级和清理边界见[目录复制试验](../editions/README.md)。

### 实际画面

[开始](studio.png) · [对照](review.png) · [表格](sheet.png) · [照片](jpg.png) · [PDF](text-pdf.png) · [签署](signed.png) · [窄屏](mobile.png) · [窄屏核对](mobile-review.png) · [插件](dsh-start.png)

### 命令行和历史迁移

按[工作台指南](../../LOCAL-WORKBENCH.md)进入 doctor、review、mcp。保留 scrub、restore、clip、mask-image、rules、lapx 和本机工作台。CLI 的 LAPX 口令改为终端无回显，自动化可用密码标准输入。Linux 限一个逻辑核的单次对照，源代码新进程加载模块由 1795 降至 130 个，help 从 2517 降到 469 毫秒，合成 LAPX 导入从 2328 降到 740 毫秒，导出从 2481 降到 1009 毫秒。伪终端检查随机口令没有回显。此前主机竞争时命令分别耗时 9988、5437、3683 毫秒。不能把这组时间当作真实案卷提速。

开发机复验请在项目根目录取齐 LFS，按[托管脚本](../../../.github/workflows/engine.yml)用 npm ci 安装引擎和网页的锁定依赖。便携构建入口为 packages/engine/tools/build-windows-portable.ts，运行检验入口为 verify-windows-portable.ts、verify-studio.ts、verify-dsh-browser.ts。网页测试和收件人读回命令见[网页验收](../browser/README.md)。
