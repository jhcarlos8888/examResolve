#!/usr/bin/env bash
# Sesión Brave independiente: el navegador NO es hijo del MCP.
# El MCP se conecta por CDP y puede desconectarse sin cerrar la ventana.
#
# Uso:
#   ./scripts/brave-session.sh start|ensure|stop|status|endpoint
#
# Variables:
#   PW_BROWSER_MODE=visible|background   (por defecto visible)
#   BRAVE_AGENT_PROFILE=<ruta>           (por defecto runtime/brave-profile)
#   BRAVE_EXECUTABLE=<ruta>              (autodetectado si no se indica)
#   PW_SESSION_DIR=<ruta>                (por defecto runtime/sessions)
set -euo pipefail
# El perfil guarda cookies y sesiones autenticadas: solo el propietario.
umask 077

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PROFILE_DIR="${BRAVE_AGENT_PROFILE:-$ROOT_DIR/runtime/brave-profile}"
OUTPUT_DIR="${PLAYWRIGHT_OUTPUT_DIR:-$ROOT_DIR/runtime/playwright-output}"
SESSION_DIR="${PW_SESSION_DIR:-$ROOT_DIR/runtime/sessions}"
MANIFEST="$SESSION_DIR/current.json"
LOG="$SESSION_DIR/brave.log"
PORT_FILE="$PROFILE_DIR/DevToolsActivePort"
MODE="${PW_BROWSER_MODE:-visible}"
COMMAND="${1:-ensure}"

case "$MODE" in
  background|headless) MODE=background ;;
  visible|headed) MODE=visible ;;
  *) echo "[ERROR] PW_BROWSER_MODE debe ser visible o background (recibido: $MODE)" >&2; exit 2 ;;
esac

mkdir -p "$PROFILE_DIR" "$OUTPUT_DIR" "$SESSION_DIR"
chmod 700 "$PROFILE_DIR" "$OUTPUT_DIR" "$SESSION_DIR" 2>/dev/null || true

find_brave() {
  local candidate
  for candidate in "${BRAVE_EXECUTABLE:-}" \
    "$(command -v brave-browser-stable 2>/dev/null || true)" \
    "$(command -v brave-browser 2>/dev/null || true)" \
    /usr/bin/brave-browser-stable /usr/bin/brave-browser /opt/brave.com/brave/brave-browser
  do
    if [[ -n "$candidate" && -x "$candidate" ]]; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done
  return 1
}

manifest_field() {
  node -e 'const fs=require("fs");try{const m=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));const v=m[process.argv[2]];process.stdout.write(v===undefined||v===null?"":String(v))}catch{process.stdout.write("")}' "$MANIFEST" "$1" 2>/dev/null || true
}

pid_alive() {
  local pid="${1:-}"
  [[ "$pid" =~ ^[0-9]+$ ]] && kill -0 "$pid" 2>/dev/null
}

# Comprueba que el PID sigue siendo el navegador de ESTE perfil y de ESTE
# usuario antes de enviarle señales. Nunca se tocan procesos ajenos.
verify_manifest_process() {
  local pid="$1" started="${2:-}" executable="${3:-}"
  [[ "$pid" =~ ^[0-9]+$ ]] || return 1
  local args=(verify --pid "$pid" --profile "$PROFILE_DIR")
  [[ -n "$started" ]] && args+=(--started-at "$started")
  [[ -n "$executable" ]] && args+=(--executable "$executable")
  node "$ROOT_DIR/scripts/brave-proc.mjs" "${args[@]}" >/dev/null 2>&1
}

kill_group() {
  local pid="${1:-}"
  [[ "$pid" =~ ^[0-9]+$ ]] || return 0
  if kill -0 -- "-$pid" 2>/dev/null; then
    kill -TERM -- "-$pid" 2>/dev/null || true
    local waited=0
    while kill -0 -- "-$pid" 2>/dev/null && (( waited < 30 )); do
      sleep 0.1
      waited=$((waited + 1))
    done
    kill -KILL -- "-$pid" 2>/dev/null || true
  fi
}

port_of_profile() {
  [[ -f "$PORT_FILE" ]] || return 1
  local port
  port="$(head -n 1 "$PORT_FILE" 2>/dev/null || true)"
  [[ "$port" =~ ^[0-9]+$ ]] || return 1
  (( port > 0 && port < 65536 )) || return 1
  printf '%s\n' "$port"
}

cdp_ok() {
  local port="${1:-}"
  [[ "$port" =~ ^[0-9]+$ ]] || return 1
  node -e 'fetch("http://127.0.0.1:"+process.argv[1]+"/json/version",{signal:AbortSignal.timeout(1200)}).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))' "$port" >/dev/null 2>&1
}

session_alive() {
  local pid port
  pid="$(manifest_field pid)"
  port="$(manifest_field port)"
  pid_alive "$pid" || return 1
  verify_manifest_process "$pid" "$(manifest_field startedAt)" "$(manifest_field executable)" || return 1
  cdp_ok "${port:-$(port_of_profile || true)}"
}

current_pid_from_lock() {
  local lock="$PROFILE_DIR/SingletonLock" target
  [[ -L "$lock" ]] || return 1
  target="$(readlink "$lock" 2>/dev/null || true)"
  local pid="${target##*-}"
  [[ "$pid" =~ ^[0-9]+$ ]] && printf '%s\n' "$pid"
}

profile_busy_by_other() {
  local lock="$PROFILE_DIR/SingletonLock" target pid
  [[ -L "$lock" ]] || return 1
  target="$(readlink "$lock" 2>/dev/null || true)"
  pid="${target##*-}"
  pid_alive "$pid" || return 1
  # Si el PID es el de nuestra propia sesión, no está "ocupado por otro".
  [[ "$pid" == "$(manifest_field pid)" ]] && return 1
  # Un PID reutilizado que no sea un Brave de este perfil no bloquea el arranque.
  verify_manifest_process "$pid" "" "" || return 1
  printf '%s\n' "$pid"
}

prepare_display() {
  if [[ "$MODE" != visible ]]; then
    echo "[examResolve] Brave en segundo plano (headless); no abre ventana." >&2
    return 0
  fi
  if [[ -z "${XAUTHORITY:-}" ]]; then
    local auth
    auth="$(ls -t "${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"/.mutter-Xwaylandauth.* 2>/dev/null | head -1 || true)"
    if [[ -z "$auth" && -f "$HOME/.Xauthority" ]]; then auth="$HOME/.Xauthority"; fi
    if [[ -n "$auth" ]]; then export XAUTHORITY="$auth"; fi
  fi
  export DISPLAY="${DISPLAY:-${BRAVE_AGENT_DISPLAY:-:0}}"
  if ! command -v xdpyinfo >/dev/null || ! xdpyinfo >/dev/null 2>&1; then
    echo "[ERROR] No hay DISPLAY accesible para la ventana visible. Usa PW_BROWSER_MODE=background o inicia una sesión gráfica." >&2
    exit 2
  fi
  echo "[examResolve] Brave visible en DISPLAY=${DISPLAY}. La automatización va por CDP y no depende del foco." >&2
}

cleanup_profile_processes() {
  # Solo procesos cuyo argv contiene ESTE perfil y superan la verificación de
  # propietario/perfil. Es la red de seguridad si setsid bifurcó y el PID de
  # lanzamiento ya no es el del navegador.
  local pids pid
  pids="$(pgrep -f -- "--user-data-dir=$PROFILE_DIR" 2>/dev/null || true)"
  for pid in $pids; do
    if verify_manifest_process "$pid" "" ""; then
      kill_group "$pid"
    fi
  done
}

clean_window_placement() {
  # V93: si el perfil no está en uso, evita que una preferencia maximizada
  # tape la pantalla. Solo se toca el perfil dedicado y nunca con otro PID vivo.
  local prefs="$PROFILE_DIR/Default/Preferences"
  [[ "$MODE" == visible && -f "$prefs" ]] || return 0
  node -e '
    const fs=require("fs");
    const file=process.argv[1];
    try{
      const data=JSON.parse(fs.readFileSync(file,"utf8"));
      if(data.browser && data.browser.window_placement){
        delete data.browser.window_placement;
        fs.writeFileSync(file, JSON.stringify(data), {mode:0o600});
      }
    }catch{/* un perfil nuevo o un JSON en escritura no debe impedir el arranque */}
  ' "$prefs" 2>/dev/null || true
}

write_manifest() {
  local pid="$1" port="$2" executable="${3:-}"
  node -e '
    const fs=require("fs");
    const m={
      pid:Number(process.argv[1]),
      port:Number(process.argv[2]),
      profile:process.argv[3],
      mode:process.argv[4],
      startedAt:process.argv[5],
      executable:process.argv[6],
      display:process.env.DISPLAY||"",
      endpoint:"http://127.0.0.1:"+process.argv[2]
    };
    fs.writeFileSync(process.argv[7], JSON.stringify(m,null,2)+"\n", {mode:0o600});
  ' "$pid" "$port" "$PROFILE_DIR" "$MODE" "$(date -Iseconds)" "$executable" "$MANIFEST"
  chmod 600 "$MANIFEST" 2>/dev/null || true
}

start_session() {
  local busy
  busy="$(profile_busy_by_other || true)"
  if [[ -n "$busy" ]]; then
    echo "[ERROR] El perfil Brave ya está en uso por otro proceso (PID $busy). Cierra esa instancia o usa BRAVE_AGENT_PROFILE." >&2
    exit 1
  fi

  prepare_display
  clean_window_placement
  local brave
  brave="$(find_brave)" || { echo "[ERROR] Brave no encontrado (BRAVE_EXECUTABLE=...)." >&2; exit 1; }
  local node_major
  node_major="$(node -p 'Number(process.versions.node.split(".")[0])' 2>/dev/null || echo 0)"
  (( node_major >= 20 )) || { echo "[ERROR] Se requiere Node.js 20+." >&2; exit 1; }

  # Si el perfil quedó bloqueado por un proceso ya muerto, retira el rastro.
  # No se toca nada si el PID del lock sigue vivo (lo comprobó profile_busy_by_other).
  if [[ -L "$PROFILE_DIR/SingletonLock" ]]; then
    local old_pid
    old_pid="$(current_pid_from_lock || true)"
    if [[ -n "$old_pid" ]] && ! pid_alive "$old_pid"; then
      rm -f "$PROFILE_DIR/SingletonLock"
    fi
  fi
  rm -f "$PORT_FILE"

  local args=(
    --user-data-dir="$PROFILE_DIR"
    --remote-debugging-address=127.0.0.1
    --remote-debugging-port=0
    --no-first-run
    --no-default-browser-check
    --disable-backgrounding-occluded-windows
    --disable-renderer-backgrounding
    --disable-background-timer-throttling
  )
  if [[ "$MODE" == visible ]]; then
    args+=(--window-size=1120,700 --window-position=1120,0)
  else
    args+=(--headless=new)
  fi

  echo "[examResolve] Iniciando sesión Brave independiente (${MODE})..." >&2
  # setsid + nohup: la sesión sobrevive al MCP, a OpenCode y a la terminal.
  setsid nohup "$brave" "${args[@]}" about:blank >>"$LOG" 2>&1 < /dev/null &
  local launch_pid=$!

  local waited=0 port="" pid="$launch_pid"
  while (( waited < 100 )); do
    port="$(port_of_profile || true)"
    if [[ -n "$port" ]] && cdp_ok "$port"; then break; fi
    sleep 0.1
    waited=$((waited + 1))
  done
  if [[ -z "$port" ]] || ! cdp_ok "$port"; then
    echo "[ERROR] Brave no expuso CDP en 10 s. Revisa $LOG" >&2
    # setsid desacopla el navegador del PID de lanzamiento: se limpia el
    # grupo completo para no dejar un Brave huérfano sin manifiesto.
    kill_group "$launch_pid"
    local orphan_pid
    orphan_pid="$(current_pid_from_lock || true)"
    if [[ -n "$orphan_pid" ]] && verify_manifest_process "$orphan_pid" "" "$brave"; then
      kill_group "$orphan_pid"
    fi
    cleanup_profile_processes
    rm -f "$MANIFEST" "$PORT_FILE"
    exit 1
  fi

  local lock_pid
  lock_pid="$(current_pid_from_lock || true)"
  if [[ -n "$lock_pid" ]] && pid_alive "$lock_pid"; then pid="$lock_pid"; fi
  write_manifest "$pid" "$port" "$brave"
  echo "[examResolve] Sesión Brave lista: PID $pid, CDP http://127.0.0.1:$port" >&2
}

stop_session() {
  local pid port started executable
  pid="$(manifest_field pid)"
  port="$(manifest_field port)"
  started="$(manifest_field startedAt)"
  executable="$(manifest_field executable)"
  if ! pid_alive "$pid"; then
    rm -f "$MANIFEST" "$PORT_FILE"
    echo "[examResolve] No había una sesión Brave activa." >&2
    return 0
  fi
  if ! verify_manifest_process "$pid" "$started" "$executable"; then
    echo "[AVISO] El PID $pid no pertenece a esta sesión Brave (perfil, hora de inicio, ejecutable o propietario distinto). No se envía ninguna señal." >&2
    rm -f "$MANIFEST" "$PORT_FILE"
    return 3
  fi
  echo "[examResolve] Cerrando sesión Brave PID $pid..." >&2
  kill -TERM "$pid" 2>/dev/null || true
  local waited=0
  while pid_alive "$pid" && (( waited < 50 )); do
    sleep 0.1
    waited=$((waited + 1))
  done
  if pid_alive "$pid"; then
    kill -KILL "$pid" 2>/dev/null || true
  fi
  rm -f "$MANIFEST" "$PORT_FILE"
  echo "[examResolve] Sesión Brave cerrada." >&2
}

status_session() {
  local pid port endpoint mode started executable verified=false
  pid="$(manifest_field pid)"
  port="$(manifest_field port)"
  endpoint="$(manifest_field endpoint)"
  mode="$(manifest_field mode)"
  started="$(manifest_field startedAt)"
  executable="$(manifest_field executable)"
  if pid_alive "$pid" && verify_manifest_process "$pid" "$started" "$executable"; then
    verified=true
  fi
  if pid_alive "$pid" && cdp_ok "${port:-$(port_of_profile || true)}"; then
    printf '{"running":true,"pid":%s,"port":%s,"endpoint":"%s","mode":"%s","startedAt":"%s","profile":"%s","verified":%s}\n' \
      "$pid" "${port:-0}" "$endpoint" "$mode" "$started" "$PROFILE_DIR" "$verified"
    return 0
  fi
  printf '{"running":false,"profile":"%s"}\n' "$PROFILE_DIR"
  return 1
}

ensure_session() {
  if session_alive; then
    local pid port mode
    pid="$(manifest_field pid)"
    port="$(manifest_field port)"
    mode="$(manifest_field mode)"
    if [[ -n "$mode" && "$mode" != "$MODE" ]]; then
      echo "[AVISO] Ya hay una sesión Brave en modo '$mode'; se reutiliza sin reiniciarla. Para cambiarla: ./scripts/brave-session.sh stop" >&2
    fi
    echo "[examResolve] Reutilizando sesión Brave PID $pid, CDP http://127.0.0.1:$port" >&2
    return 0
  fi
  local pid
  pid="$(manifest_field pid)"
  if pid_alive "$pid"; then
    echo "[ERROR] El PID $pid del manifiesto sigue vivo pero no se pudo verificar como la sesión Brave de este perfil. No se reinicia automáticamente; revisa ./scripts/brave-session.sh status o usa otro BRAVE_AGENT_PROFILE." >&2
    exit 1
  fi
  rm -f "$MANIFEST"
  start_session
}

case "$COMMAND" in
  start|ensure) ensure_session ;;
  stop) stop_session ;;
  status) status_session ;;
  endpoint)
    if session_alive; then
      port="$(manifest_field port)"
      printf 'http://127.0.0.1:%s\n' "$port"
    else
      echo "[ERROR] No hay sesión Brave activa." >&2
      exit 1
    fi
    ;;
  -h|--help|help)
    sed -n '2,17p' "${BASH_SOURCE[0]}"
    ;;
  *) echo "[ERROR] Comando desconocido: $COMMAND (usa start|ensure|stop|status|endpoint)" >&2; exit 2 ;;
esac
