#!/usr/bin/env bash
set -euo pipefail
ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"
exec bash "$ROOT_DIR/packaging/bootstrap/instalar_y_ejecutar.sh" "$@"
