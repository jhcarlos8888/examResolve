#!/usr/bin/env bash
# Pausa acotada entre preguntas (ritmo V95). Existe como script del proyecto
# para que el agente no necesite `shell sleep` ni una aprobación interactiva.
set -euo pipefail

SECONDS_TO_WAIT="${1:-0}"
if [[ ! "$SECONDS_TO_WAIT" =~ ^[0-9]+$ ]] || (( SECONDS_TO_WAIT > 600 )); then
  echo "[ERROR] Uso: ./scripts/pause.sh <segundos 0-600>" >&2
  exit 2
fi
if (( SECONDS_TO_WAIT == 0 )); then
  exit 0
fi
sleep "$SECONDS_TO_WAIT"
