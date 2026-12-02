#!/usr/bin/env bash
# Inventario visual desde la sesión Brave ya abierta (sirve para --current).
#
# Conecta por CDP, inyecta (o actualiza) scripts/vision-detect-page.js en la
# pestaña activa y en sus iframes same-origin, y devuelve el JSON de
# `__examVisionDetect`. Los iframes cross-origin se reportan como
# inaccesibles: no se intenta evadir el aislamiento del navegador.
#
# Uso:
#   ./scripts/vision-detect.sh [--url filtro] [--root selector] [--ensure-only]
#
# Variables:
#   PW_CDP_ENDPOINT   endpoint CDP (por defecto el de la sesión manifestada)
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
for arg in "$@"; do
  if [[ "$arg" == "--help" || "$arg" == "-h" ]]; then
    exec node "$ROOT_DIR/scripts/vision-detect.mjs" --help
  fi
done
ENDPOINT="${PW_CDP_ENDPOINT:-}"
if [[ -z "$ENDPOINT" ]]; then
  ENDPOINT="$(bash "$ROOT_DIR/scripts/brave-session.sh" endpoint)"
fi

exec node "$ROOT_DIR/scripts/vision-detect.mjs" --endpoint "$ENDPOINT" "$@"
