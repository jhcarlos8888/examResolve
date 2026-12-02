#!/usr/bin/env bash
set -euo pipefail
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"
usage() {
  cat <<'MSG'
Uso:
  ./scripts/resolve.sh https://URL [--semi|--auto] [--notes "instrucciones"] [--visible|--background]
  ./scripts/resolve.sh --current [--semi|--auto] [--notes "instrucciones"] [--visible|--background]
  ./scripts/resolve.sh ... --print-prompt   # muestra el prompt y no lanza OpenCode
Modo de navegador por defecto: --visible (ventana Brave real, desacoplada del MCP).
La ventana permanece abierta al terminar OpenCode; ciérrala con:
  ./scripts/brave-session.sh stop
Para mirar sin ventana: --background. Para observar sin tocar el foco: npm run watch.
MSG
}
URL=""
TARGET="auto"
MODE=""
NOTES=""
PRINT_PROMPT=0
FORCE=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    -h|--help) usage; exit 0 ;;
    --current) TARGET=current; shift ;;
    --semi) MODE=--semi; shift ;;
    --auto) MODE=--auto; shift ;;
    --visible) export PW_BROWSER_MODE=visible; shift ;;
    --background) export PW_BROWSER_MODE=background; shift ;;
    --print-prompt) PRINT_PROMPT=1; shift ;;
    --force) FORCE=1; shift ;;
    --notes=*) NOTES="${1#--notes=}"; shift ;;
    --notes)
      [[ $# -ge 2 ]] || { echo "[ERROR] --notes requiere un texto entre comillas." >&2; exit 2; }
      NOTES="$2"; shift 2 ;;
    http://*|https://*) URL="$1"; shift ;;
    *) echo "[ERROR] Argumento desconocido: $1" >&2; usage; exit 2 ;;
  esac
done
if [[ -z "$URL" && "$TARGET" == auto ]]; then
  echo "[ERROR] Indica una URL o --current." >&2; usage; exit 2
fi
if [[ -z "${PW_BROWSER_MODE:-}" ]]; then export PW_BROWSER_MODE=visible; fi

if [[ "$FORCE" == 1 ]]; then
  bash "$ROOT_DIR/scripts/brave-session.sh" stop || true
fi

if ! command -v opencode >/dev/null 2>&1 && [[ -x "$HOME/.opencode/bin/opencode" ]]; then
  export PATH="$HOME/.opencode/bin:$PATH"
fi
OPENCODE_BIN="$(command -v opencode 2>/dev/null || true)"
if [[ -z "$OPENCODE_BIN" && -x "$HOME/.opencode/bin/opencode" ]]; then
  OPENCODE_BIN="$HOME/.opencode/bin/opencode"
fi
if [[ -z "$OPENCODE_BIN" && "$PRINT_PROMPT" != 1 ]]; then
  echo "[ERROR] No encuentro opencode." >&2; exit 1
fi

ARGS="${URL:---current}"
if [[ -n "$MODE" ]]; then ARGS="$ARGS $MODE"; fi
MODE_TEXT="semi (confirmar cada selección)"
if [[ "$MODE" == --auto ]]; then MODE_TEXT="auto (sin confirmación por pregunta)"; fi
NOTES_TEXT="${NOTES:-ninguna; pregúntalas al usuario antes de empezar}"
PROMPT="Usa el agente exam-operator y la skill exam-resolver. Entrada: $ARGS. Modo: $MODE_TEXT. Instrucciones adicionales del usuario: $NOTES_TEXT. Detecta el examen primero; antes de responder en simuladores locales o evaluaciones de práctica autorizadas, ejecuta el inventario visual con ./scripts/vision-detect.sh --root \"<selector del contenedor de la pregunta>\"; si el detector ya está inyectado, puedes usar browser_evaluate con (root) => window.__examVisionDetect(root) pasando ese selector explícito; si la función no existe, ejecuta el script. Ante recommendedModel unknown, status ambiguous o frames inaccesibles, acota el contenedor o detente sin adivinar. Delega a exam-vision SOLO si recommendedModel es visual; consulta exam-reviewer para razonamientos ambiguos; espera sus resultados antes de actuar. Verifica cada selección antes de avanzar. No eludas protecciones de sitios ni inventes respuestas ilegibles."

if [[ "$PRINT_PROMPT" == 1 ]]; then
  printf '%s\n' "$PROMPT"
  exit 0
fi

echo "[examResolve] navegador: ${PW_BROWSER_MODE}; $MODE_TEXT"
if [[ -n "$NOTES" ]]; then echo "[examResolve] instrucciones adicionales: $NOTES"; fi
# La sesión Brave se crea antes de OpenCode y sobrevive al MCP.
bash "$ROOT_DIR/scripts/brave-session.sh" ensure
if [[ "$MODE" == --auto ]]; then exec "$OPENCODE_BIN" --auto --prompt "$PROMPT"; fi
exec "$OPENCODE_BIN" --prompt "$PROMPT"
