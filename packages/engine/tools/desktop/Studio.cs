using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using Microsoft.Win32.SafeHandles;

// Only the child process can supply this one-time URL. It must never appear on
// a command line, a debug channel, a window title, a disk log or a crash dialog.
internal sealed class Studio : IDisposable
{
    private readonly Process node = new Process();
    private readonly Job job = new Job();
    private bool started;
    internal Uri Address { get; private set; }
    internal bool Exited { get { return started && node.HasExited; } }
    internal bool StoppedNormally { get { return Exited && node.ExitCode == 0; } }

    internal async Task Start(string testVault)
    {
        string root = AppDomain.CurrentDomain.BaseDirectory;
        var psi = new ProcessStartInfo(Path.Combine(root, "node.exe"), "app\\dist\\cli\\lca.js studio") {
            WorkingDirectory = root, UseShellExecute = false, CreateNoWindow = true,
            RedirectStandardOutput = true, RedirectStandardError = true, StandardOutputEncoding = Encoding.UTF8
        };
        var env = psi.EnvironmentVariables;
        env.Remove("NODE_OPTIONS");
        env.Remove("NODE_PATH");
        env.Remove("NODE_DEBUG");
        env["LCA_NO_BROWSER"] = "1";
        env["LCA_RELEASE_CHANNEL"] = Path.Combine(root, "models");
        string legacy = Path.Combine(root, "data", "vault");
        if (testVault != null) env["LCA_VAULT_ROOT"] = testVault;
        else if (String.IsNullOrEmpty(env["LCA_VAULT_ROOT"]) && Directory.Exists(legacy))
            env["LCA_VAULT_ROOT"] = legacy;
        node.StartInfo = psi;
        var first = new TaskCompletionSource<string>();
        node.OutputDataReceived += (sender, e) => first.TrySetResult(e.Data);
        node.ErrorDataReceived += delegate { }; // Drain, never log.
        started = node.Start();
        if (!started || !job.Attach(node)) throw new InvalidOperationException();
        node.BeginErrorReadLine();
        node.BeginOutputReadLine();
        if (await Task.WhenAny(first.Task, Task.Delay(75000)) != first.Task)
            throw new TimeoutException();
        var match = Regex.Match(first.Task.Result ?? "",
            @"(?:^|\s)(http://127\.0\.0\.1:[0-9]{1,5}/#[0-9a-f]{64})\z");
        if (!match.Success) throw new InvalidDataException();
        Address = new Uri(match.Groups[1].Value);
    }

    public void Dispose()
    {
        // Shutdown is bounded, including when native document processing hangs.
        try {
            if (started && !Exited && Address != null) {
                var req = WebRequest.CreateHttp(new Uri(Address, "/exit"));
                req.Method = "POST";
                req.Proxy = null;
                req.AllowAutoRedirect = false;
                req.Timeout = 1200;
                req.ContentLength = 0;
                req.Headers["Origin"] = Address.GetLeftPart(UriPartial.Authority);
                req.Headers["x-lca-token"] = Address.Fragment.Substring(1);
                using (req.GetResponse()) { }
                node.WaitForExit(1100);
            }
        } catch { }
        try { if (started && !Exited) node.Kill(); } catch { }
        job.Dispose();
        node.Dispose();
    }

    // The kernel also closes this handle if the parent is terminated. Reviews
    // forked by the Node service are members of the same kill-on-close job.
    private sealed class Job : SafeHandleZeroOrMinusOneIsInvalid
    {
        [StructLayout(LayoutKind.Sequential)]
        private struct ExtendedLimits {
            internal long PerProcessTime, PerJobTime;
            internal uint Flags;
            internal UIntPtr MinimumWorkingSet, MaximumWorkingSet;
            internal uint ActiveProcessLimit;
            internal UIntPtr Affinity;
            internal uint PriorityClass, SchedulingClass;
            internal ulong ReadOperations, WriteOperations, OtherOperations, ReadBytes, WriteBytes, OtherBytes;
            internal UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
        }
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
        private static extern IntPtr CreateJobObject(IntPtr attributes, string name);
        [DllImport("kernel32.dll")]
        private static extern bool SetInformationJobObject(Job h, int infoClass, ref ExtendedLimits info, int size);
        [DllImport("kernel32.dll")]
        private static extern bool AssignProcessToJobObject(Job h, IntPtr process);
        [DllImport("kernel32.dll")]
        private static extern bool CloseHandle(IntPtr h);
        protected override bool ReleaseHandle() { return CloseHandle(handle); }
        internal Job() : base(true)
        {
            SetHandle(CreateJobObject(IntPtr.Zero, null));
            var limits = new ExtendedLimits { Flags = 0x2000 }; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            if (IsInvalid || !SetInformationJobObject(this, 9, ref limits, Marshal.SizeOf(limits)))
                throw new InvalidOperationException();
        }
        internal bool Attach(Process child) { return AssignProcessToJobObject(this, child.Handle); }
    }
}
