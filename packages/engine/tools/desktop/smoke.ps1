# Run on a fresh Windows x64 hosted runner with the WebView2 Runtime installed.
# The only material imported by --desktop-smoke is a fixed synthetic text.
[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][string] $Installer,
    [string] $EvidenceDirectory
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if (-not [Environment]::Is64BitProcess -or $env:OS -ne 'Windows_NT') {
    throw 'desktop_smoke_requires_x64_windows'
}
$setup = (Resolve-Path -LiteralPath $Installer).Path
$root = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Programs\LegalCNAnonymizer'
$entry = Join-Path $root 'LCA.exe'
$remove = Join-Path $root 'Uninstall.exe'
$key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\LegalCNAnonymizer'
$links = @('DesktopDirectory','Programs') | ForEach-Object {
    Join-Path ([Environment]::GetFolderPath($_, 'DoNotVerify')) '法律文书脱敏.lnk'
}
$linkFailures = [Collections.Generic.List[string]]::new()
$session = [Guid]::NewGuid().ToString('N')
$scratch = Join-Path ([IO.Path]::GetTempPath()) "LCA-Smoke-$session"
$legacy = Join-Path $root 'data\vault'
$sentinel = Join-Path $legacy "keep-$session.txt"
$copy = Join-Path $root "keep-$session.txt"
$oldSession = $env:LCA_DESKTOP_TEST_SESSION
foreach ($item in @($root, $key, $scratch) + $links) {
    if (Test-Path -LiteralPath $item) { throw 'desktop_smoke_requires_clean_user' }
}

function Invoke-Candidate([string]$File, [string]$Argument, [string]$Phase) {
    $child = Start-Process -FilePath $File -ArgumentList $Argument -PassThru
    if (-not $child.WaitForExit(600000)) {
        $child.Kill()
        throw "desktop_${Phase}_timeout"
    }
    if ($child.ExitCode -ne 0) { throw "desktop_${Phase}_failed_$($child.ExitCode)" }
}

function Assert-Installed {
    foreach ($name in @('LCA.exe', 'LCA.exe.config', 'Uninstall.exe', 'node.exe',
                       'Microsoft.Web.WebView2.Core.dll', 'Microsoft.Web.WebView2.WinForms.dll',
                       'WEBVIEW2-LICENSE.txt', 'WEBVIEW2-NOTICE.txt', 'WebView2Loader.dll',
                       'app\dist\cli\lca.js', 'models\manifest.json')) {
        if (-not (Test-Path -LiteralPath (Join-Path $root $name) -PathType Leaf)) {
            throw 'desktop_payload_missing'
        }
    }
    $registration = Get-ItemProperty -LiteralPath $key
    if ($registration.InstallLocation -ne $root -or $registration.QuietUninstallString -ne ('"' + $remove + '" /S')) {
        throw 'desktop_bad_registration'
    }
    # Inspect the existing link with the Unicode Shell API. WScript.Shell
    # CreateShortcut may open a new blank link on non-Chinese system locales.
    $shell = New-Object -ComObject Shell.Application
    for ($i=0; $i -lt $links.Count; $i++) {
        $shortcut = $links[$i]
        if (-not [IO.File]::Exists($shortcut)) {
            $linkFailures.Add("missing_$i")
            continue
        }
        $item = $shell.NameSpace([IO.Path]::GetDirectoryName($shortcut)).ParseName([IO.Path]::GetFileName($shortcut))
        if (-not $item.IsLink -or $item.GetLink.Path -ne $entry) { $linkFailures.Add("target_$i") }
    }
}

function Assert-Preserved {
    foreach ($record in @($sentinel, $copy)) {
        if (-not [IO.File]::Exists($record) -or [IO.File]::ReadAllText($record) -ne $session) {
            throw 'desktop_user_file_changed'
        }
    }
}

function Assert-NoService {
    $node = Join-Path $root 'node.exe'
    for ($i=0; $i -lt 40; $i++) {
        $alive = @(Get-Process -Name node -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $node })
        if ($alive.Count -eq 0) { return }
        Start-Sleep -Milliseconds 250
    }
    throw 'desktop_service_not_stopped'
}

function Assert-SignedCopies {
    $first = Join-Path $scratch 'signed.txt'
    $again = Join-Path $scratch 'reopened.txt'
    $utf8 = [Text.UTF8Encoding]::new($false, $true)
    foreach ($path in @($first, $again)) {
        if (-not [IO.File]::Exists($path)) { throw 'desktop_signed_copy_missing' }
        $text = [IO.File]::ReadAllText($path, $utf8)
        if ($text.Contains('林舟砚') -or -not $text.Contains('3500元') -or -not $text.Contains('2025年4月2日')) {
            throw 'desktop_signed_copy_invalid'
        }
    }
    if ((Get-FileHash -LiteralPath $first).Hash -ne (Get-FileHash -LiteralPath $again).Hash) {
        throw 'desktop_reopened_copy_changed'
    }
}

function Save-Evidence {
    $lastHash = ''
    foreach ($name in @('desktop-home.png', 'desktop-review.png')) {
        $image = Join-Path $scratch $name
        $bytes = [IO.File]::ReadAllBytes($image)
        $currentHash = (Get-FileHash -LiteralPath $image -Algorithm SHA256).Hash
        if ($bytes.Length -lt 4096 -or [BitConverter]::ToString($bytes, 0, 8) -ne '89-50-4E-47-0D-0A-1A-0A' -or $currentHash -eq $lastHash) {
            throw 'desktop_capture_invalid'
        }
        $lastHash = $currentHash
        if ($EvidenceDirectory) {
            $dest = [IO.Directory]::CreateDirectory($EvidenceDirectory)
            [IO.File]::Copy($image, (Join-Path $dest.FullName $name), $false)
        }
    }
}

try {
    $env:LCA_DESKTOP_TEST_SESSION = $session
    Invoke-Candidate $setup '/S' 'install'
    Assert-Installed
    [void][IO.Directory]::CreateDirectory($legacy)
    [IO.File]::WriteAllText($sentinel, $session)
    [IO.File]::WriteAllText($copy, $session)
    Invoke-Candidate $setup '/S' 'upgrade'
    Assert-Installed
    Assert-Preserved
    Invoke-Candidate $entry '--desktop-smoke' 'webview'
    if (-not (Test-Path -LiteralPath (Join-Path $scratch 'vault\.vault-security-v1'))) {
        throw 'desktop_smoke_isolation_failed'
    }
    Assert-NoService
    Assert-SignedCopies
    foreach ($phase in @('open','reopen')) {
        $elapsed = [IO.File]::ReadAllText((Join-Path $scratch "$phase.ms"))
        if ($elapsed -notmatch '^\d+,\d+,\d+$') { throw 'desktop_timing_missing' }
        Write-Output "::notice title=Desktop $phase::from shown to WebView2, service, navigation (ms) $elapsed"
    }
    Save-Evidence
    Assert-Preserved
    Invoke-Candidate $remove '/S' 'uninstall'
    # NSIS starts the uninstaller from a temporary copy so it can remove itself.
    for ($i=0; $i -lt 600; $i++) {
        if (-not (Test-Path -LiteralPath $remove) -and -not (Test-Path -LiteralPath $key)) { break }
        Start-Sleep -Milliseconds 250
    }
    foreach ($item in @($entry, $remove, $key, (Join-Path $root 'node.exe'),
                       (Join-Path $root 'models'), (Join-Path $root 'app')) + $links) {
        if (Test-Path -LiteralPath $item) { throw 'desktop_uninstall_incomplete' }
    }
    Assert-Preserved
    [IO.File]::Delete($sentinel)
    [IO.File]::Delete($copy)
    [IO.Directory]::Delete($legacy)
    [IO.Directory]::Delete((Join-Path $root 'data'))
    [IO.Directory]::Delete($root)
    if ($linkFailures.Count) { throw ('desktop_bad_shortcut_' + ($linkFailures -join '_')) }
    Write-Output '{"desktop":"passed","install":true,"upgrade":true,"webviewReview":true,"signed":true,"downloaded":true,"reopenedAndMatched":true,"closed":true,"uninstall":true,"retainedUserFiles":true}'
} finally {
    $env:LCA_DESKTOP_TEST_SESSION = $oldSession
    # WebView2 briefly retains profile handles after its control is disposed.
    for ($i=0; $i -lt 60 -and (Test-Path -LiteralPath $scratch); $i++) {
        try { Remove-Item -LiteralPath $scratch -Recurse -Force }
        catch { Start-Sleep -Milliseconds 250 }
    }
    if (Test-Path -LiteralPath $scratch) { throw 'desktop_smoke_cleanup_failed' }
}
