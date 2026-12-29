# Windows 桌面构建

在 `packages/engine` 下使用 Python 3.10 或更新版本。准备好尚未运行过的 Windows x64 程序目录。它应直接包含 `node.exe`、`app`、`models` 和 `PORTABLE.json`。构建会原地添加宿主、加载器、许可和组件信息。安装包输出路径须位于该目录外。

```sh
python tools/desktop/build.py --portable "$PORTABLE" --out "$INSTALLER" --desktop-zip "$ZIP"
```

`--desktop-zip` 可选。它将同一份含 LCA.exe 的桌面程序写入指定 ZIP。先前由 build-windows-portable.ts 单独生成的命令行压缩包不含桌面宿主。

如需在压缩便携包前加入宿主，先执行 `--host-only`，随后执行 `--installer-only`。这两个步骤使用同一份程序目录。

```sh
python tools/desktop/build.py --portable "$PORTABLE" --host-only
python tools/desktop/build.py --portable "$PORTABLE" --out "$INSTALLER" --installer-only
```

Windows 构建优先使用 .NET SDK 的 Roslyn，缺少 SDK 时使用系统框架编译器。两者均面向 .NET Framework 4.8 x64，安装器使用 NSIS 3。Linux 交叉编译使用 Mono 的 `mcs`、WinForms 和 Drawing 引用程序集、NSIS 3。对于按 Debian 目录结构解包的独立工具链，将 `LCA_TOOLCHAIN_ROOT` 指向含有 `usr` 与 `etc` 的目录。

设置 `LCA_WEBVIEW2_NUPKG` 可离线使用 Microsoft.Web.WebView2 1.0.3537.50。未设置时由构建机从 NuGet 取包。两条路径均在解包前检查 SHA-256。分发文件包含 SDK 的 `WEBVIEW2-LICENSE.txt`、`WEBVIEW2-NOTICE.txt` 和 x64 加载器。运行端需预装 .NET Framework 4.8 和当前 Microsoft Edge WebView2 运行时。程序不会自动安装运行时。此构建不签名。

## Windows 实机冒烟测试

只在干净的 Windows x64 测试用户下运行。安装位置为 `%LOCALAPPDATA%\Programs\LegalCNAnonymizer`。测试会检查安装、同版覆盖安装、桌面和开始菜单快捷方式、卸载登记、实际窗口、进程关闭以及两个临时文件的留存。

```powershell
pwsh -NoProfile -File tools/desktop/smoke.ps1 -Installer $installer -EvidenceDirectory $evidence
```

测试模式只操作新建的临时资料库和独立 WebView2 用户目录。它在实际控件内提交固定合成文字、等待跨端口复核页、返回列表并再次打开。原文和预览通过核对后，测试逐项确认并点击签署，再通过下载按钮另存为临时文件。测试关闭窗口和本机服务，换用新的浏览器配置重开同一临时库并再次下载。两次副本必须逐字节相同，且遮去合成姓名并保留日期和金额。可选证据目录会收到 `desktop-home.png` 和 `desktop-review.png`。两图通过 WebView2 的预览接口取得，范围限于应用内容。测试生成的签署记录、密钥和副本只存在于临时目录，退出后清理。文件选择、剪贴板、拖放和另存为对话框仍需在交互式 Windows 会话中验收。
