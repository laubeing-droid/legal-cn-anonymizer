using System;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: AssemblyTitle("法律文书脱敏")]
[assembly: AssemblyProduct("法律文书脱敏")]

internal sealed class Desktop : Form
{
    private const string Caption = "法律文书脱敏";
    private readonly Studio service;
    private readonly WebView2 web;
    private readonly string testVault;
    private readonly System.Windows.Forms.Timer watch = new System.Windows.Forms.Timer { Interval = 500 };
    private bool closing;
    private bool ready;
    private int downloads;
    private CoreWebView2Frame reviewFrame;

    [STAThread]
    private static int Main(string[] args)
    {
        bool testing = args.Length == 1 && args[0] == "--desktop-smoke";
        if (args.Length > 0 && !testing) return 2;
        bool created;
        using (var guard = new Mutex(false, @"Local\LegalCNAnonymizer.Desktop", out created)) {
            if (!created) {
                if (!testing) MessageBox.Show("请先关闭已经打开的工作台或等待安装完成。", Caption);
                return 3;
            }
            try {
                // Do not inherit debugger ports, user profiles or script pipes.
                foreach (string key in new [] { "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
                    "WEBVIEW2_SCRIPT_DEBUGGER_PIPE", "WEBVIEW2_WAIT_FOR_SCRIPT_DEBUGGER",
                    "WEBVIEW2_BROWSER_EXECUTABLE_FOLDER", "WEBVIEW2_USER_DATA_FOLDER" })
                    Environment.SetEnvironmentVariable(key, null);
                string scratch = null;
                if (testing) {
                    Guid session;
                    if (!Guid.TryParseExact(Environment.GetEnvironmentVariable("LCA_DESKTOP_TEST_SESSION"), "N", out session))
                        return 4;
                    string own = Path.Combine(Path.GetTempPath(), "LCA-Smoke-" + session.ToString("N"));
                    if (Directory.Exists(own)) return 4;
                    Directory.CreateDirectory(own);
                    scratch = Path.Combine(own, "vault");
                    Environment.ExitCode = 10;
                }
                Application.SetUnhandledExceptionMode(UnhandledExceptionMode.ThrowException);
                CoreWebView2Environment.SetLoaderDllFolderPath(AppDomain.CurrentDomain.BaseDirectory);
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                using (var studio = new Studio())
                using (var window = new Desktop(studio, scratch))
                    Application.Run(window);
                return Environment.ExitCode;
            } catch {
                if (!testing) MessageBox.Show("工作台已停止。请检查安装文件、系统组件与本机目录权限。", Caption);
                return 5;
            }
        }
    }

    private Desktop(Studio studio, string scratch)
    {
        service = studio;
        testVault = scratch;
        Text = Caption;
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        StartPosition = FormStartPosition.CenterScreen;
        AutoScaleMode = AutoScaleMode.Dpi;
        AutoScaleDimensions = new SizeF(96, 96);
        MinimumSize = new Size(700, 500);
        Size = new Size(Math.Min(1340, Screen.PrimaryScreen.WorkingArea.Width),
                        Math.Min(910, Screen.PrimaryScreen.WorkingArea.Height));
        BackColor = Color.White;
        var label = new Label { Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleCenter,
            Font = new Font("Microsoft YaHei UI", 12), Text = "正在打开本机工作台…" };
        Controls.Add(label);
        web = new WebView2 { Dock = DockStyle.Fill, CreationProperties = new CoreWebView2CreationProperties {
            Language = "zh-CN",
            ProfileName = "Studio",
            UserDataFolder = TestingMode ? Path.Combine(Path.GetDirectoryName(scratch), "WebView2")
                : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                               "LegalCNAnonymizer", "WebView2"),
            IsInPrivateModeEnabled = true,
            AdditionalBrowserArguments = "--disable-background-networking --disable-sync --no-proxy-server " +
                "--host-resolver-rules=\"MAP * ~NOTFOUND, EXCLUDE 127.0.0.1\""
        }};
        Controls.Add(web);
        label.BringToFront();
        Shown += async delegate {
            try {
                await web.EnsureCoreWebView2Async();
                if (closing) return;
                var core = web.CoreWebView2;
                Configure(core);
                await service.Start(testVault);
                if (closing) return;
                var loaded = new TaskCompletionSource<bool>();
                core.NavigationCompleted += (sender, e) => loaded.TrySetResult(e.IsSuccess);
                core.Navigate(service.Address.AbsoluteUri);
                if (await Task.WhenAny(loaded.Task, Task.Delay(30000)) != loaded.Task || !loaded.Task.Result)
                    throw new InvalidOperationException();
                if (closing) return;
                ready = true;
                label.Dispose();
                web.BringToFront();
                web.Focus();
                watch.Start();
                if (TestingMode) {
                    await Exercise(core);
                    Environment.ExitCode = 0;
                    closing = true;
                    Close();
                }
            } catch (WebView2RuntimeNotFoundException) {
                Fail("缺少 Microsoft Edge WebView2 运行时。请先使用微软离线安装包安装该组件。", 11);
            } catch {
                Fail("工作台无法启动或已停止。请检查 WebView2 运行时版本、程序文件和本机私有库的读写权限。", 12);
            }
        };
        watch.Tick += delegate {
            if (!service.Exited || closing) return;
            if (!service.StoppedNormally || TestingMode) {
                Fail("本机工作台意外停止，请重新打开。", 13);
                return;
            }
            closing = true;
            Close();
        };
        FormClosing += (sender, e) => {
            if (!closing && ready && !TestingMode && e.CloseReason == CloseReason.UserClosing) {
                string text = downloads > 0 ? "仍有文件正在保存。关闭会中断保存，确定退出吗？"
                    : "退出后，未签署的材料需要重新核对。确定退出吗？";
                if (MessageBox.Show(this, text, Caption, MessageBoxButtons.OKCancel,
                    MessageBoxIcon.Question, MessageBoxDefaultButton.Button2) != DialogResult.OK) {
                    e.Cancel = true;
                    return;
                }
            }
            closing = true;
            watch.Dispose();
        };
    }

    private bool TestingMode { get { return testVault != null; } }

    private void Fail(string text, int code)
    {
        if (closing) return;
        closing = true;
        Environment.ExitCode = code;
        if (!TestingMode) MessageBox.Show(this, text, Caption, MessageBoxButtons.OK, MessageBoxIcon.Warning);
        Close();
    }

    private static bool Local(string value)
    {
        Uri uri;
        return Uri.TryCreate(value, UriKind.Absolute, out uri) && uri.Scheme == "http" &&
            uri.Host == "127.0.0.1" && uri.UserInfo.Length == 0 && uri.Port > 0;
    }

    private static bool LocalBlob(string value)
    {
        return value.StartsWith("blob:", StringComparison.Ordinal) && Local(value.Substring(5));
    }

    private void Configure(CoreWebView2 core)
    {
        var settings = core.Settings;
        settings.AreDevToolsEnabled = false;
        settings.AreDefaultContextMenusEnabled = false;
        settings.AreBrowserAcceleratorKeysEnabled = false; // Keep editing, Tab and application shortcuts.
        settings.IsStatusBarEnabled = false;
        settings.IsGeneralAutofillEnabled = false;
        settings.IsPasswordAutosaveEnabled = false;
        settings.AreHostObjectsAllowed = false;
        settings.IsWebMessageEnabled = false;
        settings.IsBuiltInErrorPageEnabled = false;
        if (!core.Profile.IsInPrivateModeEnabled) throw new InvalidOperationException();

        core.NewWindowRequested += (s, e) => e.Handled = true;
        core.LaunchingExternalUriScheme += (s, e) => e.Cancel = true;
        core.NavigationStarting += (s, e) => {
            e.Cancel = service.Address == null || !Local(e.Uri) ||
                new Uri(e.Uri).Port != service.Address.Port;
        };
        // Each review owns a different ephemeral loopback port. Returning to
        // the list clears that frame with about:blank.
        core.FrameNavigationStarting += (s, e) => e.Cancel = e.Uri != "about:blank" && !Local(e.Uri);
        core.PermissionRequested += (s, e) => {
            e.State = e.PermissionKind == CoreWebView2PermissionKind.ClipboardRead &&
                e.IsUserInitiated && Local(e.Uri) ? CoreWebView2PermissionState.Allow : CoreWebView2PermissionState.Deny;
        };
        core.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All,
            CoreWebView2WebResourceRequestSourceKinds.All);
        core.WebResourceRequested += (s, e) => {
            string url = e.Request.Uri;
            if (!Local(url) && !LocalBlob(url) && url != "about:blank")
                e.Response = core.Environment.CreateWebResourceResponse(null, 403, "Forbidden", "");
        };
        core.DownloadStarting += SaveCopy;
        if (TestingMode) core.FrameCreated += (s, e) => reviewFrame = e.Frame;
    }

    private void SaveCopy(object sender, CoreWebView2DownloadStartingEventArgs e)
    {
        e.Handled = true;
        if (!LocalBlob(e.DownloadOperation.Uri)) { e.Cancel = true; return; }
        // Return from the WebView event before opening a native modal dialog.
        var deferral = e.GetDeferral();
        BeginInvoke(new Action(delegate {
            try {
                using (var picker = new SaveFileDialog { Title = "另存为新文件", RestoreDirectory = true,
                    FileName = Path.GetFileName(e.ResultFilePath), OverwritePrompt = false }) {
                    picker.FileOk += (s, args) => {
                        if (!File.Exists(picker.FileName)) return;
                        args.Cancel = true;
                        MessageBox.Show(this, "文件已经存在，请换一个文件名，避免覆盖原件。", Caption);
                    };
                    if (picker.ShowDialog(this) != DialogResult.OK) { e.Cancel = true; return; }
                    // Publish by a same-directory move. If another program creates the
                    // destination after the dialog returns, File.Move refuses to replace it.
                    string destination = picker.FileName;
                    string staging = Path.Combine(Path.GetDirectoryName(destination),
                        ".lca-" + Guid.NewGuid().ToString("N") + ".tmp");
                    e.ResultFilePath = staging;
                    downloads++;
                    var operation = e.DownloadOperation;
                    operation.StateChanged += delegate {
                        if (operation.State == CoreWebView2DownloadState.InProgress) return;
                        downloads--;
                        if (operation.State == CoreWebView2DownloadState.Completed) {
                            try { File.Move(staging, destination); return; } catch { }
                        }
                        try { File.Delete(staging); } catch { }
                        if (!closing)
                            BeginInvoke(new Action(() => MessageBox.Show(this, "文件未能保存，请重新选择保存位置。", Caption)));
                    };
                }
            } catch { e.Cancel = true; }
            finally { deferral.Complete(); }
        }));
    }

    private async Task CaptureView(CoreWebView2 core, string name)
    {
        // The preview contains only fixed synthetic input in a disposable profile.
        await Task.Delay(450);
        string file = Path.Combine(Path.GetDirectoryName(testVault), name);
        using (var output = new FileStream(file, FileMode.CreateNew, FileAccess.ReadWrite))
            await core.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, output);
    }

    // No debugging port, caller-provided scripts, user vault, signing or export.
    // Pass only when the real review iframe renders a recognized synthetic case.
    private async Task Exercise(CoreWebView2 core)
    {
        await CaptureView(core, "desktop-home.png");
        if (await core.ExecuteScriptAsync(@"(() => {
            const byId = id => document.getElementById(id);
            if (!byId('picker') || byId('picker').type !== 'file') return false;
            byId('paste').click();
            if (!byId('editor').open) return false;
            byId('text').value = '申请人：林舟砚。请求支付2025年4月2日的欠款3500元。';
            byId('text').dispatchEvent(new Event('input', {bubbles: true}));
            byId('submit').click();
            return true;
        })()") != "true") throw new InvalidOperationException();
        for (int i = 0; i < 300 && !closing; i++) {
            await Task.Delay(500);
            if (reviewFrame == null) continue;
            if (await core.ExecuteScriptAsync(@"!!document.querySelector('#workspace:not([hidden]) iframe[src^=""http://127.0.0.1:""]')") != "true")
                continue;
            // Setting iframe.src precedes the child renderer's navigation commit.
            try {
                if (await reviewFrame.ExecuteScriptAsync(
                    "!!(document.querySelector('#srcBody') && document.querySelector('#work button'))") != "true")
                    continue;
            } catch (System.Runtime.InteropServices.COMException) { continue; }
            await CaptureView(core, "desktop-review.png");
            if (await core.ExecuteScriptAsync(
                "document.getElementById('back').click(); document.getElementById('workspace').hidden") == "true")
                return;
        }
        throw new TimeoutException();
    }
}
