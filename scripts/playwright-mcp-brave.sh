#!/usr/bin/env bash
# Arranca Playwright MCP conectado por CDP a una sesión Brave independiente.
# La sesión Brave la posee scripts/brave-session.sh, no este proceso: cerrar
# el MCP (o OpenCode) NO cierra la ventana del navegador.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUTPUT_DIR="${PLAYWRIGHT_OUTPUT_DIR:-$ROOT_DIR/runtime/playwright-output}"
MCP_CONFIG="${PW_MCP_CONFIG:-$ROOT_DIR/scripts/playwright-mcp.config.json}"
MODE="${PW_BROWSER_MODE:-visible}"
mkdir -p "$OUTPUT_DIR"

case "$MODE" in
  background|headless) MODE=background ;;
  visible|headed) MODE=visible ;;
  *) echo "[ERROR] PW_BROWSER_MODE debe ser visible o background (recibido: $MODE)" >&2; exit 2 ;;
esac
export PW_BROWSER_MODE="$MODE"

# Crea o reutiliza la sesión independiente. El navegador queda desacoplado.
bash "$ROOT_DIR/scripts/brave-session.sh" ensure
ENDPOINT="$(bash "$ROOT_DIR/scripts/brave-session.sh" endpoint)"

NODE_MAJOR="$(node -p 'Number(process.versions.node.split(".")[0])' 2>/dev/null || echo 0)"
if (( NODE_MAJOR < 20 )); then echo "[ERROR] Se requiere Node.js 20+." >&2; exit 1; fi

CAPS="${PW_CAPS:-vision,testing,network,storage,devtools,pdf,config}"
config_args=()
if [[ -f "$MCP_CONFIG" ]]; then config_args=(--config "$MCP_CONFIG"); fi
init_args=()
if [[ -f "$ROOT_DIR/scripts/vision-detect-page.js" ]]; then
  init_args=(--init-script "$ROOT_DIR/scripts/vision-detect-page.js")
fi

# Versión fijada en package.json/package-lock.json (devDependency exacta).
# Se usa el binario local; npx solo como último recurso si falta node_modules.
MCP_PKG_VERSION="0.0.83"
if [[ -x "$ROOT_DIR/node_modules/.bin/playwright-mcp" ]]; then
  MCP_BIN=("$ROOT_DIR/node_modules/.bin/playwright-mcp")
else
  echo "[AVISO] @playwright/mcp no está instalado localmente; se usa npx con la versión fijada. Ejecuta npm ci para reproducibilidad." >&2
  MCP_BIN=(npx -y "@playwright/mcp@$MCP_PKG_VERSION")
fi

# --cdp-endpoint conecta a la sesión ya abierta. No se pasan --headless,
# --user-data-dir ni --executable-path: el MCP no es dueño del navegador.
exec "${MCP_BIN[@]}" \
  --cdp-endpoint "$ENDPOINT" \
  --output-dir "$OUTPUT_DIR" \
  --caps "$CAPS" \
  --snapshot-boxes \
  "${init_args[@]}" \
  "${config_args[@]}"
