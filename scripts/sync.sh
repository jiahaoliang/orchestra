#!/usr/bin/env bash
# Sync shared/ (Single Source of Truth) into self-contained plugin directories.
# Note: intentionally syncs only the active Bash CLI (shared/bin/orch) and
# shared/templates/; shared/bin/orch.mjs remains staged until explicitly enabled.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
SRC_ORCH=$ROOT/shared/bin/orch
SRC_TPL=$ROOT/shared/templates
TARGETS=(
  "$ROOT/plugins/orchestra"
  "$ROOT/plugins/orchestra-agy"
)

CHECK=0
case "${1:-}" in
  "") ;;
  --check) CHECK=1 ;;
  -h | --help)
    echo "usage: bash scripts/sync.sh [--check]"
    exit 0
    ;;
  *)
    echo "sync.sh: unknown option '$1'" >&2
    exit 2
    ;;
esac

[ -x "$SRC_ORCH" ] || { echo "sync.sh: missing executable $SRC_ORCH" >&2; exit 1; }
[ -d "$SRC_TPL" ] || { echo "sync.sh: missing directory $SRC_TPL" >&2; exit 1; }

drifted=0
for dst in "${TARGETS[@]}"; do
  [ -d "$dst" ] || { echo "sync.sh: missing target plugin $dst" >&2; exit 1; }
  if [ "$CHECK" = 1 ]; then
    if ! [ -x "$dst/bin/orch" ] || ! cmp -s "$SRC_ORCH" "$dst/bin/orch"; then
      echo "DRIFT: $dst/bin/orch differs from shared/bin/orch (or is not executable)" >&2
      drifted=1
    fi
    if ! diff -rq "$SRC_TPL" "$dst/templates" >/dev/null 2>&1; then
      echo "DRIFT: $dst/templates differs from shared/templates" >&2
      drifted=1
    fi
  else
    mkdir -p "$dst/bin" "$dst/templates"
    cp "$SRC_ORCH" "$dst/bin/orch"
    chmod +x "$dst/bin/orch"
    for f in "$dst/templates"/*; do
      [ -e "$f" ] || continue
      base=$(basename "$f")
      [ -e "$SRC_TPL/$base" ] || rm -f "$f"
    done
    cp "$SRC_TPL"/* "$dst/templates/"
    echo "synced: ${dst#"$ROOT"/}"
  fi
done

if [ "$CHECK" = 1 ]; then
  [ "$drifted" = 0 ] || exit 1
  echo "sync.sh: all plugins match shared/"
fi
