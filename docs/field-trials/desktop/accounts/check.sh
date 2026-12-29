#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")"
: "${KIT:?Set KIT to your extracted test directory}"
export KIT
: "${CLI:=$KIT/app/dist/cli/lca.js}"
export CLI
export PYTHONDONTWRITEBYTECODE=1
sha256sum -c frozen.sha256
test -f "$CLI"
dest=$1
shift
python3 -B run.py "$dest" "$@"
if test ! -f "$dest/evidence.xlsx"; then exit 2; fi
python3 -B receive.py evidence.xlsx "$dest/evidence.xlsx" >"$dest/readback.json"
python3 -B check.py "$dest"
