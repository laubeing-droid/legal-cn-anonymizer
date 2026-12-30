// The desktop already targets .NET Framework 4.8. Use its ACL APIs for
// fresh and already-private vaults without starting a PowerShell session.
// Migration of an existing tree stays in the original, recursive implementation.
using System;
using System.IO;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Threading;

internal static class Vault
{
    // Distinct from ordinary desktop exit codes. No path on the command line.
    private const int Verified = 41, Migrate = 42, Failure = 43;
    private const string MarkerText = "private-vault-v1";

    internal static int Check()
    {
        try {
            string root;
            using (var input = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false, true)))
                root = input.ReadToEnd();
            if (String.IsNullOrEmpty(root) || Path.GetFullPath(root) != root || Directory.GetParent(root) == null)
                return Failure;
            var sid = WindowsIdentity.GetCurrent().User;
            using (var mutex = new Mutex(false, @"Local\legal-cn-anonymizer-vault-" + sid.Value)) {
                try { if (!mutex.WaitOne(60000)) return Failure; }
                catch (AbandonedMutexException) { /* acquired */ }
                try { return CheckLocked(new DirectoryInfo(root), sid); }
                finally { mutex.ReleaseMutex(); }
            }
        } catch { return Failure; }
    }

    private static int CheckLocked(DirectoryInfo root, SecurityIdentifier sid)
    {
        for (var parent = root; parent != null; parent = parent.Parent)
            if ((parent.Attributes & FileAttributes.ReparsePoint) != 0) return Failure;
        string marker = Path.Combine(root.FullName, ".vault-security-v1");
        string[] allowed = {sid.Value, "S-1-5-18", "S-1-5-32-544"};
        if (!File.Exists(marker)) {
            // Never rewrite a nonempty folder via this fast path.
            foreach (var entry in root.EnumerateFileSystemInfos()) return Migrate;
            var acl = new DirectorySecurity();
            acl.SetOwner(sid);
            acl.SetAccessRuleProtection(true, false);
            foreach (FileSystemAccessRule rule in root.GetAccessControl().GetAccessRules(true, true, typeof(SecurityIdentifier))) {
                if (rule.AccessControlType == AccessControlType.Deny)
                    acl.AddAccessRule(new FileSystemAccessRule(rule.IdentityReference, rule.FileSystemRights,
                        rule.InheritanceFlags, rule.PropagationFlags, AccessControlType.Deny));
            }
            foreach (string identity in allowed)
                acl.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(identity), FileSystemRights.FullControl,
                    InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit,
                    PropagationFlags.None, AccessControlType.Allow));
            root.SetAccessControl(acl);
            if (!IsPrivate(root, allowed)) return Failure;
            string temp = marker + "." + System.Diagnostics.Process.GetCurrentProcess().Id + "." + Guid.NewGuid() + ".tmp";
            try {
                using (var file = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None)) {
                    byte[] content = Encoding.UTF8.GetBytes(MarkerText);
                    file.Write(content, 0, content.Length);
                }
                File.Move(temp, marker);
            } finally { if (File.Exists(temp)) File.Delete(temp); }
        }
        if ((File.GetAttributes(marker) & FileAttributes.ReparsePoint) != 0 ||
            File.ReadAllText(marker) != MarkerText) return Failure;
        return IsPrivate(root, allowed) ? Verified : Migrate;
    }

    private static bool IsPrivate(DirectoryInfo root, string[] allowed)
    {
        var acl = root.GetAccessControl();
        if (!acl.AreAccessRulesProtected) return false;
        foreach (FileSystemAccessRule rule in acl.GetAccessRules(true, true, typeof(SecurityIdentifier))) {
            if (rule.AccessControlType == AccessControlType.Allow &&
                Array.IndexOf(allowed, rule.IdentityReference.Value) < 0) return false;
        }
        return true;
    }
}
