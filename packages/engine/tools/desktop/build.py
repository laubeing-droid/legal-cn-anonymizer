"""Add a Windows GUI host to a fresh portable build and produce a per-user installer.

Requires .NET SDK or Framework csc on Windows or Mono mcs on Linux, and NSIS 3.
The only build-time download is the pinned Microsoft WebView2 SDK. Set
LCA_WEBVIEW2_NUPKG to an existing package for an entirely offline build.
"""
import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import shutil
import struct
import subprocess
import tempfile
import urllib.request
import zipfile

HERE = Path(__file__).resolve().parent
WINDOWS = os.name == "nt"
SDK = "1.0.3537.50"
SHA256 = "5ea526bbd728adda0da4d31219267e96460494a427e4894c4e09d9f320f4b9aa"
MEMBERS = {
    "Microsoft.Web.WebView2.Core.dll": "lib/net462/Microsoft.Web.WebView2.Core.dll",
    "Microsoft.Web.WebView2.WinForms.dll": "lib/net462/Microsoft.Web.WebView2.WinForms.dll",
    "WebView2Loader.dll": "runtimes/win-x64/native/WebView2Loader.dll",
    "WEBVIEW2-LICENSE.txt": "LICENSE.txt",
    "WEBVIEW2-NOTICE.txt": "NOTICE.txt",
}
HOST = [*MEMBERS, "LCA.exe", "LCA.exe.config", "DESKTOP.json", "桌面版使用指南.txt"]


def sdk_bytes():
    cached = os.getenv("LCA_WEBVIEW2_NUPKG")
    if cached:
        data = Path(cached).read_bytes()
    else:
        url = f"https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/{SDK}/microsoft.web.webview2.{SDK}.nupkg"
        with urllib.request.urlopen(url, timeout=90) as response:
            data = response.read(20 * 1024 * 1024)
    if hashlib.sha256(data).hexdigest() != SHA256:
        raise SystemExit("WebView2 SDK SHA-256 mismatch")
    return data


def icon(path):
    """Original folded page and redaction bar, 32-bit BGRA DIBs for NSIS and CLR."""
    sizes = [16, 24, 32, 48, 64]
    header = struct.pack("<HHH", 0, 1, len(sizes))
    images = b""
    for size in sizes:
        pixels = bytearray()
        for row in reversed(range(size)):
            for col in range(size):
                x, y = (col + 0.5) * 32 / size, (row + 0.5) * 32 / size
                inside = max(abs(x-16)-10, 0)**2 + max(abs(y-16)-10, 0)**2 <= 36
                color = (31, 28, 24, 255) if inside else (0, 0, 0, 0)
                if 7 <= x < 24 and 4 <= y < 28 and x-y <= 14:
                    color = (248, 248, 248, 255)
                    if (x >= 18 and y < 10) or (10 <= x < 19 and 21 <= y < 23):
                        color = (157, 151, 141, 255)
                    if 10 <= x < 16 and 10 <= y < 12:
                        color = (45, 42, 36, 255)
                if 10 <= x < 27 and 14 <= y < 19:
                    color = (39, 36, 31, 255)
                pixels.extend(color)
        dib = struct.pack("<IiiHHIIiiII", 40, size, 2*size, 1, 32, 0, len(pixels), 0, 0, 0, 0)
        dib += pixels + bytes(((size+31)//32)*4*size)
        header += struct.pack("<BBBBHHII", size, size, 0, 0, 1, 32, len(dib), 6+16*len(sizes)+len(images))
        images += dib
    path.write_bytes(header + images)


def compile_host(work, root):
    with zipfile.ZipFile(io.BytesIO(sdk_bytes())) as package:
        for dest, member in MEMBERS.items():
            (work / dest).write_bytes(package.read(member))
    env = os.environ.copy()
    framework_refs = ["System.dll", "System.Core.dll", "System.Drawing.dll", "System.Windows.Forms.dll"]
    if WINDOWS:
        framework = Path(os.environ["SystemRoot"]) / "Microsoft.NET/Framework64/v4.0.30319"
        # Use installed Roslyn on hosted runners. Target the desktop Framework,
        # never the SDK's runtime, so clients do not need the SDK or modern .NET.
        compiler = [framework / "csc.exe"]
        dotnet = shutil.which("dotnet")
        if dotnet:
            sdks = subprocess.check_output([dotnet, "--list-sdks"], text=True).splitlines()
            for sdk in reversed(sdks):
                version, _, directory = sdk.partition(" [")
                roslyn = Path(directory.rstrip("]")) / version / "Roslyn/bincore/csc.dll"
                if directory and roslyn.is_file():
                    compiler = [dotnet, roslyn]
                    break
        reference = Path(os.environ["ProgramFiles(x86)"]) / "Reference Assemblies/Microsoft/Framework/.NETFramework/v4.8"
        if not (reference / "mscorlib.dll").is_file():
            reference = framework
        compiler += ["-noconfig", "-nostdlib+"]
        framework_refs = [str(reference / name) for name in ["mscorlib.dll", *framework_refs]]
    elif env.get("LCA_TOOLCHAIN_ROOT"):
        prefix = Path(env["LCA_TOOLCHAIN_ROOT"]).resolve()
        mono = prefix / "usr/lib/mono/4.5"
        env.update(MONO_PATH=str(mono), MONO_CFG_DIR=str(prefix / "etc"))
        compiler = [prefix / "usr/bin/mono-sgen", mono / "mcs.exe"]
    else:
        compiler = ["mcs"]
    for src in ["Desktop.cs", "Studio.cs", "Vault.cs", "LCA.exe.config"]:
        shutil.copyfile(HERE / src, work / src)
    refs = [*framework_refs, "Microsoft.Web.WebView2.Core.dll", "Microsoft.Web.WebView2.WinForms.dll"]
    # Framework csc and Mono both accept the dash-prefixed options.
    subprocess.run([*compiler, "-nologo", "-optimize+", "-target:winexe", "-platform:x64",
                    "-out:LCA.exe", "-win32icon:desktop.ico", "-codepage:65001",
                    *["-r:" + ref for ref in refs], "Desktop.cs", "Studio.cs", "Vault.cs"], cwd=work, env=env, check=True)
    binary = (work / "LCA.exe").read_bytes()
    pe = struct.unpack_from("<I", binary, 60)[0]
    if (binary[pe:pe+6] != b"PE\0\0\x64\x86" or struct.unpack_from("<H", binary, pe+92)[0] != 2):
        raise SystemExit("Expected Windows x64 GUI application")
    metadata = {"entryPoint": "LCA.exe", "webView2Sdk": SDK, "nugetSha256": SHA256,
                "requires": ["Windows x64", ".NET Framework 4.8", "Microsoft Edge WebView2 Runtime"]}
    (work / "DESKTOP.json").write_text(json.dumps(metadata, indent=2) + "\n", encoding="utf-8")
    guide = (HERE / "桌面版使用指南.txt").read_text(encoding="utf-8")
    (work / "桌面版使用指南.txt").write_bytes(guide.replace("\n", "\r\n").encode("utf-8-sig"))
    for name in HOST:
        shutil.copyfile(work / name, root / name)


def inventory(root):
    files = []
    folders = []
    for path in root.rglob("*"):
        name = path.relative_to(root)
        if (path.is_symlink() or any(ch in str(name) for ch in '"$*?<>|:\r\n') or
                name.parts[0].lower() in {"data", "vault", "uninstall.exe"} or
                path.name.lower().endswith((".lapx", ".lcab")) or
                "receipt-signing-private" in path.name.lower() or path.name.lower() == "code-table.json"):
            raise SystemExit("Invalid desktop build input tree")
        (folders if path.is_dir() else files).append(str(name).replace("/", "\\"))
    return files, folders


def installer(work, root, output):
    files, folders = inventory(root)
    if any(name not in files for name in HOST):
        raise SystemExit("Desktop host missing")
    # Never recursively delete a program directory. Only named package files
    # are uninstalled. Empty folders are removed from the bottom up.
    remove = [f'Delete "$INSTDIR\\{name}"' for name in sorted(files)]
    remove.extend(f'RMDir "$INSTDIR\\{name}"' for name in sorted(folders, reverse=True))
    (work / "remove.nsh").write_text("\n".join(remove) + "\n", encoding="utf-8-sig")
    about = json.loads((root / "PORTABLE.json").read_text(encoding="utf-8"))
    version = str(about["sourceRevision"])[:8]
    if len(version) != 8 or not all(c in "0123456789abcdef" for c in version):
        raise SystemExit("Missing source revision")
    if about.get("workingTree"):
        version += "-dev"
    nsis = shutil.which("makensis")
    env = os.environ.copy()
    if WINDOWS:
        nsis = nsis or str(Path(os.environ["ProgramFiles(x86)"]) / "NSIS/makensis.exe")
    elif env.get("LCA_TOOLCHAIN_ROOT"):
        prefix = Path(env["LCA_TOOLCHAIN_ROOT"]).resolve()
        nsis = prefix / "usr/bin/makensis"
        env["NSISDIR"] = str(prefix / "usr/share/nsis")
    if not nsis:
        raise SystemExit("Install NSIS 3 first")
    switch = "/" if WINDOWS else "-"
    (work / "setup.nsi").write_text((HERE / "setup.nsi").read_text(encoding="utf-8"), encoding="utf-8-sig")
    subprocess.run([nsis, switch+"V2",
                    switch+"DPAYLOAD="+str(root), switch+"DREVISION="+version, "setup.nsi"],
                   cwd=work, env=env, check=True)
    payload = work / "desktop-installer.exe"
    if not payload.is_file():
        raise SystemExit("NSIS output missing")
    payload.rename(output)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--portable", required=True, type=Path)
    parser.add_argument("--out", type=Path)
    parser.add_argument("--desktop-zip", type=Path, help="Create an additional portable ZIP with LCA.exe")
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--host-only", action="store_true")
    group.add_argument("--installer-only", action="store_true")
    args = parser.parse_args()
    root = args.portable.resolve(strict=True)
    required = ["node.exe", "app/dist/cli/lca.js", "PORTABLE.json", "models/manifest.json"]
    if not all((root / f).is_file() for f in required):
        parser.error("Expected a fresh Windows portable build")
    output = None
    archive = args.desktop_zip.resolve() if args.desktop_zip else None
    if archive:
        if archive.exists() or archive.is_relative_to(root) or archive.suffix.lower() != ".zip":
            parser.error("Choose a new ZIP path outside the source directory")
        archive.parent.mkdir(parents=True, exist_ok=True)
    if not args.host_only:
        if args.out is None:
            parser.error("--out is required for installer builds")
        output = args.out.resolve()
        if output.exists() or output.is_relative_to(root) or output.suffix.lower() != ".exe":
            parser.error("Choose a new .exe path outside the source directory")
        output.parent.mkdir(parents=True, exist_ok=True)
    if not args.installer_only and any((root / f).exists() for f in HOST):
        parser.error("Refusing to overwrite an existing desktop host")
    with tempfile.TemporaryDirectory(dir=output.parent if output else None) as temp:
        work = Path(temp)
        icon(work / "desktop.ico")
        if not args.installer_only:
            compile_host(work, root)
        if output:
            installer(work, root, output)
        if archive:
            files, _ = inventory(root)
            if any(name not in files for name in HOST):
                raise SystemExit("Desktop host missing")
            with tempfile.TemporaryDirectory(dir=archive.parent) as staging:
                payload = Path(staging) / "desktop.zip"
                with zipfile.ZipFile(payload, "x", zipfile.ZIP_DEFLATED, compresslevel=5) as bundle:
                    for name in sorted(files):
                        relative = name.replace("\\", "/")
                        bundle.write(root / relative, relative)
                payload.rename(archive)


if __name__ == "__main__":
    main()
