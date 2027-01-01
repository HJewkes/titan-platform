#!/usr/bin/env bash
# Installs aw-reinstall.service and the aw-reinstall-check timer as systemd --user units, and enables the timer.
# Run once by the owner; a manual reinstall is still `systemctl --user start aw-reinstall`.
# Usage: aw-reinstall-install.sh [--dry-run]
set -euo pipefail

DRY=0
[ "${1:-}" = "--dry-run" ] && DRY=1
SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/ops/systemd"
DEST="$HOME/.config/systemd/user"

step() { if [ "$DRY" = 1 ]; then echo "[dry-run] $*"; else echo "+ $*"; "$@"; fi; }

step mkdir -p "$DEST"
for unit in aw-reinstall.service aw-reinstall-check.service aw-reinstall-check.timer; do
  step install -m 0644 "$SRC/$unit" "$DEST/$unit"
done
step systemctl --user daemon-reload
step systemctl --user enable --now aw-reinstall-check.timer
