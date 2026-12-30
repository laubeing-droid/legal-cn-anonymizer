using System;
using System.Collections.Generic;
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
    private readonly HashSet<CoreWebView2DownloadOperation> downloads = new HashSet<CoreWebView2DownloadOperation>();
    private readonly bool reopened;
    private bool testSaveArmed;
    private int testStage = 20;
    private const string Fixture = "申请人：林舟砚。请求支付2025年4月2日的欠款3500元。";

    [System.Runtime.InteropServices.DllImport("kernel32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode)]
    private static extern bool CreateDirectory(string path, IntPtr security);
    private CoreWebView2Frame reviewFrame;

    [STAThread]
    private static int Main(string[] args)
    {
        if (args.Length == 1 && args[0] == "--check-private-vault") return Vault.Check();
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
                    // Exclusively create the new session. Never reopen a path supplied by the caller.
                    if (!CreateDirectory(own, IntPtr.Zero)) return 4;
                    scratch = Path.Combine(own, "vault");
                    Environment.ExitCode = 10;
                }
                Application.SetUnhandledExceptionMode(UnhandledExceptionMode.ThrowException);
                CoreWebView2Environment.SetLoaderDllFolderPath(AppDomain.CurrentDomain.BaseDirectory);
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                // Recreate the service, browser and window from scratch to test persisted,
                // re-verified history. Only the in-process test run can enter the second pass.
                for (int pass = 0; pass < (testing ? 2 : 1); pass++) {
                    if (testing) Environment.ExitCode = 10;
                    using (var studio = new Studio())
                    using (var window = new Desktop(studio, scratch, pass == 1))
                        Application.Run(window);
                    if (Environment.ExitCode != 0) break;
                }
                return Environment.ExitCode;
            } catch {
                if (!testing) MessageBox.Show("工作台已停止。请检查安装文件、系统组件与本机目录权限。", Caption);
                return 5;
            }
        }
    }

    private Desktop(Studio studio, string scratch, bool secondPass)
    {
        service = studio;
        testVault = scratch;
        reopened = secondPass;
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
            UserDataFolder = TestingMode ? Path.Combine(Path.GetDirectoryName(scratch), reopened ? "WebView2-2" : "WebView2")
                : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                               "LegalCNAnonymizer", "WebView2"),
            IsInPrivateModeEnabled = true,
            AdditionalBrowserArguments = "--disable-background-networking --disable-sync --no-proxy-server " +
                "--host-resolver-rules=\"MAP * ~NOTFOUND, EXCLUDE 127.0.0.1\""
        }};
        Controls.Add(web);
        label.BringToFront();
        Shown += async delegate {
            var elapsed = System.Diagnostics.Stopwatch.StartNew();
            try {
                await web.EnsureCoreWebView2Async();
                if (closing) return;
                var core = web.CoreWebView2;
                testStage = 21;
                Configure(core);
                testStage = 22;
                long webReady = elapsed.ElapsedMilliseconds;
                await service.Start(testVault);
                long serviceReady = elapsed.ElapsedMilliseconds;
                testStage = 23;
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
                    File.WriteAllText(Path.Combine(Path.GetDirectoryName(testVault), reopened ? "reopen.ms" : "open.ms"),
                        webReady + "," + serviceReady + "," + elapsed.ElapsedMilliseconds);
                    if (!reopened) await Exercise(core);
                    await DownloadSigned(core);
                    Environment.ExitCode = 0;
                    closing = true;
                    Close();
                }
            } catch (WebView2RuntimeNotFoundException) {
                Fail("缺少 Microsoft Edge WebView2 运行时。请先使用微软离线安装包安装该组件。", 11);
            } catch {
                Fail("工作台无法启动或已停止。请检查 WebView2 运行时版本、程序文件和本机私有库的读写权限。", TestingMode ? testStage : 12);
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
                string text = downloads.Count > 0 ? "仍有文件正在保存。关闭会中断保存，确定退出吗？"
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
        return !String.IsNullOrEmpty(value) && value.StartsWith("blob:", StringComparison.Ordinal) && Local(value.Substring(5));
    }

    private bool StudioBlob(string value)
    {
        return service.Address != null && LocalBlob(value) && new Uri(value.Substring(5)).Port == service.Address.Port;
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
            e.Cancel = !StudioBlob(e.Uri) && (service.Address == null || !Local(e.Uri) ||
                new Uri(e.Uri).Port != service.Address.Port);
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

    private string ChooseDestination(string suggestion)
    {
        using (var picker = new SaveFileDialog { Title = "另存为新文件", RestoreDirectory = true,
                FileName = Path.GetFileName(suggestion), OverwritePrompt = false }) {
            picker.FileOk += (s, args) => {
                if (!File.Exists(picker.FileName)) return;
                args.Cancel = true;
                MessageBox.Show(this, "文件已经存在，请换一个文件名，避免覆盖原件。", Caption);
            };
            return picker.ShowDialog(this) == DialogResult.OK ? picker.FileName : null;
        }
    }

    private string TestCopy {
        get { return Path.Combine(Path.GetDirectoryName(testVault), reopened ? "reopened.txt" : "signed.txt"); }
    }

    private void SaveCopy(object sender, CoreWebView2DownloadStartingEventArgs e)
    {
        e.Handled = true;
        if (!StudioBlob(e.DownloadOperation.Uri) || (TestingMode && !testSaveArmed)) {
            e.Cancel = true;
            return;
        }
        testSaveArmed = false;
        var deferral = e.GetDeferral();
        BeginInvoke(new Action(delegate {
            Action check = null;
            try {
                string dest = TestingMode ? TestCopy : ChooseDestination(e.ResultFilePath);
                if (dest == null) { e.Cancel = true; return; }
                string staged = Path.Combine(Path.GetDirectoryName(dest), ".lca-" + Guid.NewGuid().ToString("N") + ".tmp");
                e.ResultFilePath = staged;
                var op = e.DownloadOperation;
                downloads.Add(op);
                // Keep the COM wrapper alive through the terminal notification. A tiny
                // blob can finish while the native file dialog or deferral is active.
                check = delegate {
                    if (op.State == CoreWebView2DownloadState.InProgress || !downloads.Remove(op)) return;
                    bool saved = false;
                    if (op.State == CoreWebView2DownloadState.Completed) {
                        // File.Move never replaces an existing document.
                        try { File.Move(staged, dest); saved = true; } catch { }
                    }
                    if (!saved) { try { File.Delete(staged); } catch { } }
                    if (!closing && !TestingMode) {
                        string message = saved ? "文件已保存到" + Environment.NewLine + dest :
                            "文件未能保存，请重新选择保存位置。";
                        BeginInvoke(new Action(() => MessageBox.Show(this, message, Caption, MessageBoxButtons.OK,
                            saved ? MessageBoxIcon.Information : MessageBoxIcon.Warning)));
                    }
                };
                op.StateChanged += delegate { check(); };
            } catch { e.Cancel = true; }
            finally { deferral.Complete(); }
            if (check != null) check();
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

    // The test is interactive only through these fixed DOM commands. Both the
    // rendered original and preview must match the fixture before every decision.
    private async Task Exercise(CoreWebView2 core)
    {
        if (!TestingMode || reopened) throw new InvalidOperationException();
        testStage = 24;
        await CaptureView(core, "desktop-home.png");
        if (await core.ExecuteScriptAsync(@"(() => {
            const byId = id => document.getElementById(id);
            if (!byId('picker') || byId('picker').type !== 'file' || document.querySelector('#jobs .row')) return false;
            byId('paste').click();
            if (!byId('editor').open) return false;
            byId('text').value = '" + Fixture + @"';
            byId('text').dispatchEvent(new Event('input', {bubbles: true}));
            byId('submit').click();
            return true;
        })()") != "true") throw new InvalidOperationException();
        testStage = 25;
        bool returned = false, factsChecked = false;
        for (int i = 0; i < 300 && !closing; i++) {
            await Task.Delay(500);
            if (reviewFrame == null) continue;
            if (await core.ExecuteScriptAsync(@"document.querySelectorAll('#jobs .row').length===1 &&
                !!document.querySelector('#workspace:not([hidden]) iframe[src^=""http://127.0.0.1:""]')") != "true")
                continue;
            try {
                if (await reviewFrame.ExecuteScriptAsync(
                    "!!(document.querySelector('#srcBody') && document.querySelector('#work button'))") != "true") continue;
            } catch (System.Runtime.InteropServices.COMException) { continue; }
            if (!returned) {
                await CaptureView(core, "desktop-review.png");
                if (await core.ExecuteScriptAsync(@"(() => {
                    document.getElementById('back').click();
                    if (!document.getElementById('workspace').hidden) return false;
                    document.querySelector('#jobs button[data-op=开始核对]').click();
                    return true;
                })()") != "true") throw new InvalidOperationException();
                returned = true;
                testStage = 26;
                continue;
            }
            testStage = 27;
            string action = await reviewFrame.ExecuteScriptAsync(@"(() => {
                const q=s=>document.querySelector(s);
                if (q('#srcDoc')?.textContent !== '" + Fixture + @"') return -1;
                const out=q('#outDoc')?.textContent;
                if (!out || out.includes('林舟砚') || !out.includes('2025年4月2日') || !out.includes('3500元')) return -1;
                const sign=q('[data-act=sign]:enabled');
                if (sign) {
                    sign.click();
                    const finish=q('[data-act=doExport]:enabled');
                    if (!finish || q('#srcDoc')?.textContent !== '" + Fixture + @"') return -1;
                    finish.click();
                    return 1;
                }
                const keep=q('[data-act=confirmFacts]:enabled');
                if (keep) {
                    const rows=[...document.querySelectorAll('.fact-check .fact-link')];
                    if (rows.length !== 2 || !rows[0].textContent.includes('2025年4月2日') ||
                        !rows[1].textContent.includes('3500元')) return -1;
                    keep.click();
                    return 2;
                }
                q('[data-act=confirm]:enabled')?.click();
                return 0;
            })()");
            if (action == "2") { factsChecked = true; continue; }
            if (action == "1" && factsChecked) return;
            if (action != "0") throw new InvalidDataException();
        }
        throw new TimeoutException();
    }

    private async Task DownloadSigned(CoreWebView2 core)
    {
        if (!TestingMode || File.Exists(TestCopy)) throw new InvalidOperationException();
        testStage = reopened ? 32 : 28;
        bool requested = false;
        for (int i = 0; i < 240 && !closing; i++) {
            if (await core.ExecuteScriptAsync(@"document.querySelectorAll('#jobs .row').length === 1 &&
                !!document.querySelector('#jobs .row .done') &&
                !!document.querySelector('#jobs button[data-op=下载副本]:enabled') &&
                document.getElementById('workspace').hidden") == "true") {
                requested = true;
                testSaveArmed = true;
                await core.ExecuteScriptAsync("document.querySelector('#jobs button[data-op=下载副本]').click()");
                break;
            }
            await Task.Delay(500);
        }
        if (!requested) throw new TimeoutException();
        testStage = reopened ? 33 : 29;
        for (int i = 0; i < 120 && !File.Exists(TestCopy); i++) await Task.Delay(250);
        string text = File.ReadAllText(TestCopy, new System.Text.UTF8Encoding(false, true));
        testStage = reopened ? 34 : 30;
        if (text.Contains("林舟砚") || !text.Contains("2025年4月2日") || !text.Contains("3500元"))
            throw new InvalidDataException();
    }
}
