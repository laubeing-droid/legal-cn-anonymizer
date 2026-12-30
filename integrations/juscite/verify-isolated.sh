#!/usr/bin/env bash
# Run in a disposable copy of the caller's clean, authorised Juscite checkout.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
source_dir=$(cd "${1:?请提供已取齐依赖包的 Juscite 源码目录}" && pwd)
expected=${JUSCITE_REVISION:-$(git -C "$source_dir" rev-parse HEAD)}
case "$expected" in
  7fde0b338104dcc597436daf77afc1e5c78a8905|e02b580828ccc4905f5ae89376ff9e1311b0d3dc) ;;
  *) echo "请核对接线版本，勿直接应用至其他分支" >&2; exit 1 ;;
esac
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
paths=(
  runtime
  plugins/dsh-engine/cases/{interviews.js,lib/shared.js}
  plugins/dsh-engine/cases/lib/interviews/{supplement-kv,supplement-service,tts,utils}.js
  plugins/dsh-engine/knowledge/{index.js,ks-host.mjs}
  plugins/dsh-engine/knowledge/ks/outbound-gate.mjs
  plugins/dsh-engine/docs/upstream/ooxml-redline/vendor/docxodus-14.3.0.tgz
  plugins/dsh-engine/knowledge/{materials-owner.mjs,retrieval-plan.mjs}
  plugins/dsh-engine/knowledge/upstream/knowledge-store-ref/main/knowledge/retrieval/rerankService.js
  plugins/dsh-engine/workspace/materials-lib
  plugins/dsh-engine/workspace/{material-{ocr,jobs},admission,browser/registry,lib/shared,intake-document,review-context,research-record,video/shared/admissionLimits}.js
  plugins/dsh-engine/workspace/{images.js,extract.mjs,pdf-text-order.mjs,tabular-digest.js}
  plugins/dsh-engine/workspace/{intake-document-worker,chronicle-intake}.py
  plugins/dsh-engine/workspace/research/{pi-adapter,rec-extras,core-transport,core-utils}.js
  plugins/dsh-engine/workspace/upstream/quote-locator/extraction-quality.js
  plugins/dsh-engine/workspace/upstream/opencontracts/parsers/{llamaparse_parser,docling_parser_rest,docxodus_parser,shared,warp_ingest_parser}.mjs
  plugins/dsh-engine/workspace/video/{adapters.js,context.js,worker-client.js,xfyun-standard.js,layout.lock.json}
  plugins/dsh-engine/workspace/video/main/services/transcription
)
vendor=plugins/dsh-engine/workspace/vendor/doc-worker-deps/xlsx
if [[ "${2:-}" == --host-xlsx ]]; then
  test "$(git -C "$source_dir" rev-parse "$expected:$vendor")" = 0cd63315fcd1eae7c38bee499dad8fa32f5b5b39
  paths+=("$vendor")
fi
# Read the frozen tree. Never copy a working directory, local config, or uncommitted files.
git -C "$source_dir" archive "$expected" -- "${paths[@]}" | tar xf - -C "$work"
cd "$work"
cp plugins/dsh-engine/knowledge/ks/outbound-gate.mjs "$work/control-gate.mjs"
if [[ "${LCA_SPEECH_TRIAL:-}" == 1 ]]; then
  cp -R plugins/dsh-engine/cases "$work/voice-control"
fi
git apply --check "$here/outbound.patch"
git apply "$here/outbound.patch"
for file in plugins/dsh-engine/{knowledge/retrieval-plan.mjs,workspace/materials-lib/{ocr-runner,mj-vision}.js,workspace/images.js,workspace/video/adapters.js}; do
  node --check "$file"
done
cd runtime
if [[ "${2:-}" == --host-xlsx ]]; then
  echo '仅在临时目录使用该提交随附的 SheetJS 0.20.3，未经 CDN 压缩包一致性认证' >&2
  tar czf host-xlsx.tgz -C "$work/${vendor%/*}" xlsx
  node --input-type=module <<'JS'
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
const pkg=JSON.parse(readFileSync('package.json','utf8'));
const lock=JSON.parse(readFileSync('package-lock.json','utf8'));
const entry=lock.packages['node_modules/xlsx'];
if (entry.version !== '0.20.3') throw Error('xlsx_version_changed');
entry.resolved=pkg.dependencies.xlsx=lock.packages[''].dependencies.xlsx='file:host-xlsx.tgz';
entry.integrity='sha512-'+createHash('sha512').update(readFileSync('host-xlsx.tgz')).digest('base64');
writeFileSync('package.json',JSON.stringify(pkg));
writeFileSync('package-lock.json',JSON.stringify(lock));
JS
elif [[ -n "${2:-}" ]]; then
  echo '可选参数 --host-xlsx' >&2
  exit 2
fi
npm ci --ignore-scripts --no-fund --no-audit >&2
npm run build >&2
node "$here/mcp-trial.mjs" "$work" >&2
if [[ -n "${JUSCITE_OFFICE_PYTHON:-}" ]]; then
  node "$here/ocr-trial.mjs" "$work" > "$work/ocr-trial.json"
  export LCA_OCR_TRIAL="$work/ocr-trial.json"
fi
if [[ "${LCA_SPEECH_TRIAL:-}" == 1 ]]; then
  node "$here/speech-trial.mjs" "$work" "$work/voice-control" > "$work/speech-trial.json"
  export LCA_SPEECH_RESULT="$work/speech-trial.json"
fi
node "$here/ks-trial.mjs" "$work" > "$work/ks-trial.json"
LCA_KS_TRIAL="$work/ks-trial.json" node "$here/replay.mjs" "$work"
