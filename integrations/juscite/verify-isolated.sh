#!/usr/bin/env bash
# Run in a disposable copy of the caller's clean, authorised Juscite checkout.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
source_dir=$(cd "${1:?请提供已取齐依赖包的 Juscite 源码目录}" && pwd)
expected=7fde0b338104dcc597436daf77afc1e5c78a8905
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
paths=(
  runtime
  plugins/dsh-engine/docs/upstream/ooxml-redline/vendor/docxodus-14.3.0.tgz
  plugins/dsh-engine/knowledge/{materials-owner.mjs,retrieval-plan.mjs}
  plugins/dsh-engine/knowledge/upstream/knowledge-store-ref/main/knowledge/retrieval/rerankService.js
  plugins/dsh-engine/workspace/materials-lib/{mj-vision.js,mat-common.js,ocr-runner.js}
  plugins/dsh-engine/workspace/lib/shared.js
  plugins/dsh-engine/workspace/video/{adapters.js,context.js,worker-client.js,xfyun-standard.js,layout.lock.json}
  plugins/dsh-engine/workspace/video/main/services/transcription
)
(
  cd "$source_dir"
  test "$(git rev-parse HEAD)" = "$expected" || { echo "请使用指定版本的隔离检出，勿直接应用至其他分支" >&2; exit 1; }
  git diff --quiet HEAD -- "${paths[@]}"
  git ls-files --full-name -z -- "${paths[@]}" | tar --null -T - -cf - | tar xf - -C "$work"
)
cd "$work"
git apply --check "$here/outbound.patch"
git apply "$here/outbound.patch"
for file in plugins/dsh-engine/{knowledge/retrieval-plan.mjs,workspace/materials-lib/{ocr-runner,mj-vision}.js,workspace/video/adapters.js}; do
  node --check "$file"
done
cd runtime
if [[ "${2:-}" == "--omit-xlsx" ]]; then
  echo '本次仅在隔离副本移除未被接线测试使用的 SheetJS CDN 依赖' >&2
  node --input-type=module <<'JS'
import {readFileSync,writeFileSync} from 'node:fs';
for(const path of ['package.json','package-lock.json']){
  const value=JSON.parse(readFileSync(path,'utf8'));
  if(path==='package.json')delete value.dependencies.xlsx;
  else {delete value.packages[''].dependencies.xlsx;delete value.packages['node_modules/xlsx'];}
  writeFileSync(path,JSON.stringify(value));
}
JS
fi
npm ci --ignore-scripts --no-fund --no-audit >&2
npm run build >&2
node "$here/replay.mjs" "$work"
