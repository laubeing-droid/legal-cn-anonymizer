#!/usr/bin/env bash
# Run from the disposable Juscite archive, after building Electron and the
# runtime. Never use the desktop owner's clipboard, bus or credential store.
set -euo pipefail
kit=$(cd "$(dirname "$0")" && pwd)
[[ ! -e .git && -x electron/electron && -d shell-source/out/main ]]
: "${LCA_PLAYWRIGHT_ROOT:?provide a directory with playwright-core}"
for bin in node xclip xvfb-run dbus-run-session gnome-keyring-daemon; do command -v "$bin" >/dev/null; done
export LCA_PLAYWRIGHT_ROOT
xvfb-run -a -s '-screen 0 1500x1000x24' dbus-run-session -- bash -eu -c '
  tmp=$(mktemp -d)
  trap "rm -rf -- \"\$tmp\"" EXIT
  export HOME=$tmp XDG_RUNTIME_DIR=$tmp GNOME_KEYRING_CONTROL=$tmp/keyring
  head -c 48 /dev/urandom | base64 | gnome-keyring-daemon --unlock --components=secrets >/dev/null
  LCA_EDITOR_TRIAL=1 node "$1/runtime-trial.mjs"
' _ "$kit"
