// Build-only network access: npm ci uses the committed integrity lock, and
// the Node release archive is checked against the official SHASUMS256.txt.
// The candidate itself is offline. No developer vault or dist is copied.
import AdmZip from 'adm-zip';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  statSync, writeFileSync,
} from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { buildReleaseManifest, RELEASE_MANIFEST_NAME, sha256File, verifyDirAgainstSpecs } from '../src/dist/release.ts';

const target = process.argv[2] ?? 'win32-x64';
if (!['win32-x64', 'linux-x64'].includes(target)) throw new Error('expected win32-x64 or linux-x64');
const windows = target === 'win32-x64';
const local = process.argv.includes('--working-tree');
const repo = resolve(import.meta.dirname, '../../..');
const evidence = resolve(process.env.LCA_BUILD_ROOT ?? join(dirname(repo), '施工门禁'));
const label = windows ? 'windows-portable' : 'linux-portable';
const parent = join(evidence, label);
mkdirSync(parent, { recursive: true });
const root = mkdtempSync(join(parent, 'candidate-'));
const source = join(root, 'frozen-source'), frozen = join(source, 'packages/engine');
const portable = join(root, 'portable'), app = join(portable, 'app');
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
// Windows bsdtar crashed on the hosted runner. The repository's locked
// ZIP reader/writer also avoids shell expansion of non-ASCII checkout paths.
const tar = 'tar';

function command(exe: string, args: string[], cwd = root): string {
  const result = spawnSync(exe, args, {
    cwd, encoding: 'utf8', windowsHide: true, timeout: 360000, maxBuffer: 8 * 1024 * 1024,
  });
  if (result.status !== 0 || result.error) {
    process.stderr.write(result.stderr ?? '');
    if (exe === process.execPath) process.stderr.write(result.stdout ?? '');
    throw new Error(`portable_build_command_failed:${basename(exe)}:${result.status ?? 'timeout'}`);
  }
  return result.stdout.trim();
}

const revision = command('git', ['rev-parse', 'HEAD'], repo);
const inputs = ['LICENSE', 'NOTICE', 'THIRD_PARTY_NOTICES.md', 'dsh-bundle', 'models/manifest.json',
  'models/ner-cn-v3/manifest.json', 'models/pdf-font-noto-sans-sc/manifest.json',
  ...['package.json', 'package-lock.json', 'src', 'dsh', 'licenses', 'rules', 'THIRD_PARTY_NOTICES.md',
    'tsconfig.json', 'tools/build-dsh-bundle.ts'].map(name => 'packages/engine/' + name)];
mkdirSync(source);
if (local) {
  for (const name of inputs) cpSync(join(repo, name), join(source, name), {
    recursive: true, filter: path => !relative(repo, path).split(sep).includes('node_modules'),
  });
} else {
  const snapshot = join(root, 'source.zip');
  command('git', ['archive', '--format=zip', '--output', snapshot, revision, '--', ...inputs], repo);
  new AdmZip(snapshot).extractAllTo(source, false);
}

// Neither a three-line LFS pointer nor a different model with an edited manifest can pass.
const masters = ['ner-cn-v3', 'pdf-font-noto-sans-sc'].map(asset => join(repo, 'models', asset));
for (const dir of masters) {
  const manifest = join(dir, 'manifest.json');
  if (!readFileSync(manifest).equals(readFileSync(join(source, relative(repo, manifest)))))
    throw new Error('portable_asset_manifest_drift');
}
const release = await buildReleaseManifest(masters);
const ner = release.assets['ner-cn-v3'].files['model_int8pc.onnx'];
if (ner.bytes !== 152835832 || ner.sha256 !== '22182b3d3b7230ddd0a52eb4762a091466ca0493caa6e4547b465d43fde0546f')
  throw new Error('portable_ner_pin_mismatch');

const nodeVersion = 'v26.15.1';
const prefix = `node-${nodeVersion}-${windows ? 'win' : 'linux'}-x64`;
const archive = prefix + (windows ? '.zip' : '.tar.xz');
const runtimeUrl = `https://nodejs.org/dist/${nodeVersion}/${archive}`;
const runtimePin = windows
  ? 'd2547f11d5f9b9d227c73ae32ce7c47ea9acfdf1fe77421268909c5e0c37de1e'
  : '382e7f8a496c242fcfa2063d23d7904cb5b0629a6cb059e26548f047511e41ae';
const cached = process.env.LCA_NODE_ARCHIVES;
const runtime = join(cached ? resolve(cached) : root, archive);
if (!cached) command('curl', ['-fsSL', '--proto', '=https', '--proto-redir', '=https', runtimeUrl, '-o', runtime]);
if ((await sha256File(runtime)).sha256 !== runtimePin) throw new Error('portable_node_archive_integrity_failed');
const exe = windows ? 'node.exe' : 'bin/node';
const runtimeFiles = [prefix + '/' + exe, prefix + '/LICENSE'];
if (windows) {
  const dist = new AdmZip(runtime);
  for (const file of runtimeFiles) dist.extractEntryTo(file, root, true, false);
} else command(tar, ['-xf', runtime, ...runtimeFiles]);
mkdirSync(app, { recursive: true });
const node = join(portable, windows ? 'node.exe' : 'node');
cpSync(join(root, prefix, exe), node);
cpSync(join(root, prefix, 'LICENSE'), join(portable, 'NODE-LICENSE.txt'));

const ci = ['ci', '--prefer-offline', '--ignore-scripts', '--include=dev', '--include=optional', '--no-audit',
  '--no-fund', '--os=' + (windows ? 'win32' : 'linux'), '--cpu=x64'];
if (process.platform === 'win32') command('cmd.exe', ['/d','/c','npm.cmd', ...ci], frozen);
else command('npm', ci, frozen);
command(process.execPath, ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.json'], frozen);
command(process.execPath, ['tools/build-dsh-bundle.ts'], frozen);
for (const name of ['dist', 'dsh', 'rules', 'licenses', 'package.json', 'package-lock.json', 'THIRD_PARTY_NOTICES.md'])
  cpSync(join(frozen, name), join(app, name), { recursive: true });
for (const name of ['LICENSE', 'NOTICE']) cpSync(join(source, name), join(app, name));
cpSync(join(source, 'THIRD_PARTY_NOTICES.md'), join(app, 'PROJECT-THIRD-PARTY-NOTICES.md'));
for (const name of ['package.json', 'index.js', 'client/client.js', 'cordis.patch.yml', 'README.md'])
  cpSync(join(source, 'dsh-bundle', name), join(portable, 'dsh-bundle', name));

for (const name of ['LICENSE', 'NOTICE']) cpSync(join(source, name), join(portable, 'dsh-bundle', name));
// A host may stage just the plugin. Its anonymizerRoot still points at the
// separately extracted portable folder (models and native runtime included).
const plugin = join(root, `legal-cn-anonymizer-dsh-${revision.slice(0, 8)}${local ? '-dev' : ''}.zip`);
const zip = (dest: string, dir: string, cwd: string) => {
  const zipFile = new AdmZip();
  zipFile.addLocalFolder(join(cwd, dir), dir);
  zipFile.writeZip(dest);
};
zip(plugin, 'dsh-bundle', portable);

const lock = JSON.parse(readFileSync(join(frozen, 'package-lock.json'), 'utf8'));
const dependencies: {path: string; name: string; version: string; license: unknown}[] = [];
for (const [path, spec] of Object.entries(lock.packages) as [string, any][]) {
  if (!path || spec.dev) continue;
  const installed = join(frozen, path), dest = join(app, path);
  if (!existsSync(join(installed, 'package.json'))) {
    if (spec.optional) continue;
    throw new Error('portable_required_package_missing:' + path);
  }
  const manifest = JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8'));
  if (manifest.version !== spec.version) throw new Error('portable_installed_version_mismatch');
  if (manifest.name === 'buffers' && manifest.version === '0.1.1' && !manifest.license) {
    if (hash(readFileSync(join(installed, 'index.js'))) !== '97801e296ba5f3c32242f647e1daac5917e300367fed7935ab1e62f40adb1b8a')
      throw new Error('portable_buffers_license_evidence_missing');
    manifest.license = 'MIT/X11';
  }
  if (/AGPL/i.test(JSON.stringify(manifest.license ?? ''))) throw new Error('portable_agpl_dependency_refused');
  mkdirSync(dirname(dest), { recursive: true });
  cpSync(installed, dest, {
    recursive: true, filter: file => {
      const parts = relative(installed, file).split(sep);
      if (parts.includes('node_modules')) return false; // nested deps get their own lock entry
      if (manifest.name === 'onnxruntime-node' && parts[0] === 'bin' && parts[1] === 'napi-v6')
        return (!parts[2] || parts[2] === (windows ? 'win32' : 'linux')) && (!parts[3] || parts[3] === 'x64');
      return true;
    },
  });
  dependencies.push({ path, name: manifest.name, version: manifest.version, license: manifest.license ?? 'UNKNOWN' });
}
const native = [
  'onnxruntime-node/bin/napi-v6/' + (windows ? 'win32' : 'linux') + '/x64',
  '@napi-rs/canvas-' + (windows ? 'win32-x64-msvc' : 'linux-x64-gnu'),
  '@img/sharp-' + (windows ? 'win32' : 'linux') + '-x64/lib',
];
for (const dir of native) {
  if (!readdirSync(join(app, 'node_modules', dir)).some(name => name.endsWith('.node')))
    throw new Error('portable_native_binding_absent:' + dir);
}

const models = join(portable, 'models');
mkdirSync(models);
for (const [assetId, asset] of Object.entries(release.assets)) {
  const dest = join(models, assetId);
  mkdirSync(dest);
  for (const name of Object.keys(asset.files)) cpSync(join(repo, 'models', assetId, name), join(dest, name));
  await verifyDirAgainstSpecs(dest, asset.files);
}
writeFileSync(join(models, RELEASE_MANIFEST_NAME), JSON.stringify(release, null, 2));
const modelManifest = JSON.parse(readFileSync(join(source, 'models/manifest.json'), 'utf8'));
const perception: Record<string, unknown> = { manifest_version: modelManifest.manifest_version };
let perceptionFiles = 0, perceptionBytes = 0;
for (const kind of ['ocr', 'face', 'signature', 'seal']) {
  const pins = modelManifest[kind]?.files;
  if (!Array.isArray(pins) || !pins.length) throw new Error('portable_perception_asset_manifest_missing');
  for (const pin of pins) {
    if (!/^models\/[\w./-]+$/.test(pin.path) || pin.path.split('/').includes('..'))
      throw new Error('portable_asset_path_invalid');
    const data = readFileSync(join(repo, pin.path));
    if (hash(data) !== pin.sha256) throw new Error('portable_perception_asset_integrity_failed');
    mkdirSync(dirname(join(portable, pin.path)), { recursive: true });
    writeFileSync(join(portable, pin.path), data);
    perceptionFiles++; perceptionBytes += data.length;
  }
  perception[kind] = { files: pins };
}
writeFileSync(join(models, 'manifest.json'), JSON.stringify(perception, null, 2));
if (windows) {
  writeFileSync(join(portable, 'lca.cmd'), [
    '@echo off', 'setlocal DisableDelayedExpansion',
    'if not defined LCA_VAULT_ROOT if exist "%~dp0data\\vault\\" set "LCA_VAULT_ROOT=%~dp0data\\vault"',
    'if not defined LCA_RELEASE_CHANNEL set "LCA_RELEASE_CHANNEL=%~dp0models"',
    'if "%~1"=="" goto studio',
    '"%~dp0node.exe" "%~dp0app\\dist\\cli\\lca.js" %*',
    'exit /b %errorlevel%', ':studio',
    '"%~dp0node.exe" "%~dp0app\\dist\\cli\\lca.js" studio',
    'if errorlevel 1 pause', '',
  ].join('\r\n'));
} else {
  chmodSync(node, 0o755);
  writeFileSync(join(portable, 'lca'), `#!/bin/sh
set -eu
umask 077
base=$(CDPATH= cd -P -- "\${0%/*}" && pwd)
if [ -d "$base/data/vault" ] && [ -z "\${LCA_VAULT_ROOT:-}" ]; then export LCA_VAULT_ROOT="$base/data/vault"; fi
export LCA_RELEASE_CHANNEL="\${LCA_RELEASE_CHANNEL:-$base/models}"
if [ "$#" -eq 0 ]; then set -- studio; fi
exec "$base/node" "$base/app/dist/cli/lca.js" "$@"
`, { mode: 0o755 });
}
writeFileSync(join(portable, '使用说明.txt'), '\uFEFF' + [
  (windows ? 'Windows x64' : 'Linux x64 (glibc)') + ' 本地法律文书脱敏工具 · 测试候选版',
  '请完整解压到个人可读写的短路径目录。运行时已包含 Node、模型和字体，无需联网。',
  windows ? '桌面版双击 LCA.exe。仅含命令行的工具包可运行 lca.cmd，保持命令窗口开启。' : '在解压目录运行 ./lca，保持终端开启。',
  '在本机工作台选择文件，核对识别建议，补遮漏检，检查金额和日期，签署后导出。',
  '自动识别可能漏检。未复核、验证失败或缺模型时不得交付。',
  '关闭前请将已导出文件保存到合适位置。不要转发本地链接、整个运行目录或 data 文件夹。',
  '新安装默认将资料放在用户主目录的 .legal-cn-anonymizer/vault 中。升级前先关闭程序并单独备份资料库。',
  '旧版如有 data/vault，继续优先使用该资料库。请勿复制含 data 的程序目录给他人，也不要直接合并资料库。',
  '如设置过 LCA_VAULT_ROOT，私有库在该目录。卸载时先另存所需输出和私有库，再移除程序目录。',
  '删除私有库将无法还原。使用 DSH 插件另见 dsh-bundle/README.md。',
  windows ? '自检命令：.\\lca.cmd doctor' : '自检命令：./lca doctor', '',
].join('\r\n'));
writeFileSync(join(portable, 'DEPENDENCIES.json'), JSON.stringify(dependencies, null, 2));
const metadata = { target, sourceRevision: revision, workingTree: local, nodeVersion, runtimeUrl,
  runtimePin, nodeSha256: hash(readFileSync(node)), nodeLicenseSha256: hash(readFileSync(join(portable, 'NODE-LICENSE.txt'))),
  dependencies: dependencies.length, unknownLicenses: dependencies.filter(item => item.license === 'UNKNOWN').map(item => item.name),
  perceptionFiles, perceptionBytes, ner };
writeFileSync(join(portable, 'PORTABLE.json'), JSON.stringify(metadata, null, 2));

let files = 0, bytes = 0;
function walk(path: string) {
  for (const item of readdirSync(path, { withFileTypes: true })) {
    const next = join(path, item.name);
    if (item.isSymbolicLink()) throw new Error('portable_unresolved_link');
    if (item.isDirectory()) walk(next);
    else {
      if (/receipt-signing-private|code-table\.json|\.lapx$/i.test(item.name)) throw new Error('portable_private_artifact_refused');
      files++; bytes += statSync(next).size;
    }
  }
}
walk(portable);
const output = join(root, `legal-cn-anonymizer-${target}-${revision.slice(0, 8)}${local ? '-dev' : ''}${windows ? '.zip' : '.tar.gz'}`);
if (windows) zip(output, 'portable', root);
else command(tar, ['-I', 'gzip -1', '-cf', output, 'portable']);
const result = { ...metadata, productionRelease: false, files, bytes, portable, output,
  archive: await sha256File(output), plugin, pluginArchive: await sha256File(plugin), runtimeTest: 'NOT_RUN' };
writeFileSync(join(root, 'build-evidence.json'), JSON.stringify(result, null, 2));
writeFileSync(join(evidence, `prod-${label}-session.json`), JSON.stringify({ root, portable, revision, output, plugin }));
console.log(JSON.stringify(result));
