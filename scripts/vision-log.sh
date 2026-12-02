#!/usr/bin/env bash
# Registra un análisis visual con la lista blanca y redacción de vision-cache.
# Se expone como script del proyecto para que el agente no dependa de
# `node scripts/vision-cache.mjs` ni de una aprobación interactiva.
#
# Uso:
#   ./scripts/vision-log.sh '{"model":"...","reason":"...","images":1,"result":"...","errors":""}'
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
exec node "$ROOT_DIR/scripts/vision-cache.mjs" log "$@"
