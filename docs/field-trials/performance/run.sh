#!/bin/sh
# From the repository root, with Node 26, the locked engine dependencies
# and real model files installed. Output path must be a new directory.
set -eu
root=$(pwd)
out=${1:?Please give a new output directory}
cpu=${2:-2}
base=${4:-6bbc83dff77eea39e5424a4283243d5136a5a45b}
candidate=${3:-8c5489bc68de8bf5b137296333b8b239446634bf}
mkdir "$out"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
runner="$root/docs/field-trials/performance/measure.mjs"
for name in base candidate; do
  ref=$base
  if [ "$name" = candidate ]; then ref=$candidate; fi
  mkdir "$work/$name"
  git archive "$ref" packages/engine/src packages/engine/package.json packages/engine/rules | tar xf - -C "$work/$name"
  ln -s "$root/models" "$work/$name/models"
  ln -s "$root/packages/engine/node_modules" "$work/$name/packages/engine/node_modules"
done
taskset -c "$cpu" node "$runner" "$work/base/packages/engine" "$work/inputs" prepare
if [ "${5:-}" = docx ]; then
  set -- docx
  # Alternate the order. Every run starts a new CLI and a private empty vault.
  for entry in base1 candidate1 candidate2 base2 base3 candidate3; do
    taskset -c "$cpu" python3 "$(dirname "$runner")/docx-review.py" \
      "$work/${entry%?}/packages/engine" "$work/inputs/docx" > "$out/$entry-review.json"
  done
  for entry in base1 candidate1 candidate2 base2 base3 candidate3; do
    taskset -c "$cpu" node "$runner" "$work/${entry%?}/packages/engine" "$work/inputs" docx-open > "$out/$entry-open.json"
  done
else
  set -- xlsx docx short kilo
fi
for kind do
  for name in base candidate; do
    taskset -c "$cpu" node "$runner" "$work/$name/packages/engine" "$work/inputs" "$kind" > "$out/$name-$kind.json"
  done
done
