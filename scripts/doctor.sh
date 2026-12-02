#!/usr/bin/env bash
set -euo pipefail
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

# OpenCode instalado en ~/.opencode/bin puede no estar en PATH de servicios no interactivos.
if ! command -v opencode >/dev/null 2>&1 && [[ -x "$HOME/.opencode/bin/opencode" ]]; then
  export PATH="$HOME/.opencode/bin:$PATH"
fi

ok=0
fail=0
warn=0

pass() { ok=$((ok+1)); echo "[OK] $1"; }
bad()  { fail=$((fail+1)); echo "[FAIL] $1"; }
soft() { warn=$((warn+1)); echo "[AVISO] $1"; }

check_cmd() {
  local name="$1"
  if command -v "$name" >/dev/null 2>&1; then
    pass "$name -> $(command -v "$name")"
  else
    bad "$name no encontrado"
  fi
}

echo "== Dependencias del sistema =="
for c in opencode node npm npx python3; do check_cmd "$c"; done

BRAVE=""
for p in "${BRAVE_EXECUTABLE:-}" /usr/bin/brave-browser-stable /usr/bin/brave-browser \
         /opt/brave.com/brave/brave-browser "$(command -v brave-browser-stable 2>/dev/null || true)" \
         "$(command -v brave-browser 2>/dev/null || true)"; do
  if [[ -n "$p" && -x "$p" ]]; then BRAVE="$p"; break; fi
done
if [[ -n "$BRAVE" ]]; then
  pass "Brave -> $BRAVE"
else
  bad "Brave no encontrado (define BRAVE_EXECUTABLE=/ruta/al/brave-browser)"
fi

if command -v node >/dev/null 2>&1; then
  major="$(node -p 'process.versions.node.split(".")[0]')"
  if (( major >= 20 )); then
    pass "Node $(node -v)"
  else
    bad "Node 20+ requerido; tienes $(node -v)"
  fi
fi

echo
echo "== Configuración =="
if [[ -f opencode.json ]] && node -e 'JSON.parse(require("fs").readFileSync("opencode.json","utf8"))'; then
  pass "opencode.json válido"
else
  bad "opencode.json inválido o ausente"
fi

if node -e '
  const c = JSON.parse(require("fs").readFileSync("opencode.json","utf8"));
  const p = c.mcp?.servers?.playwright;
  if (!p) { console.error("falta mcp.servers.playwright"); process.exit(1); }
  if (p.disabled === true) { console.error("playwright deshabilitado"); process.exit(1); }
  if (!Array.isArray(p.command) || p.command.length < 2) { console.error("sin comando MCP"); process.exit(1); }
  if ((p.timeout?.catalog ?? 0) < 30000 || (p.timeout?.execution ?? 0) < 30000) {
    console.error("timeout MCP insuficiente"); process.exit(1);
  }
  if (c.model !== "opencode-go/deepseek-v4.1-flash" || c.default_agent !== "exam-operator") {
    console.error("modelo o agente principal no esperado"); process.exit(1);
  }
  if (!Array.isArray(c.permissions)) { console.error("permisos v2 ausentes"); process.exit(1); }
' 2>/dev/null; then
  pass "mcp.servers.playwright habilitado, V2 y timeouts de 60 s"
else
  bad "mcp.servers.playwright mal configurado (OpenCode V2)"
fi

if [[ -f scripts/playwright-mcp-brave.sh ]] && grep -Fq -- '--cdp-endpoint' scripts/playwright-mcp-brave.sh; then
  pass "el MCP se conecta por CDP a una sesión Brave independiente"
else
  bad "el MCP no usa --cdp-endpoint (el navegador seguiría acoplado al MCP)"
fi

if [[ -f scripts/playwright-mcp-brave.sh ]] && grep -Fq 'PW_BROWSER_MODE:-visible' scripts/playwright-mcp-brave.sh; then
  pass "Brave visible es el modo por defecto"
else
  bad "Brave visible no es el modo por defecto"
fi

if [[ -f .opencode/agents/exam-vision.md ]] && grep -Fq 'opencode/nemotron-3.5-super-vl-free' .opencode/agents/exam-vision.md; then
  pass "modelo visual Nemotron VL configurado en exam-vision"
else
  bad "exam-vision no apunta a opencode/nemotron-3.5-super-vl-free"
fi

if node -e '
  const p = JSON.parse(require("fs").readFileSync("package.json", "utf8"));
  if (!p.scripts || !p.scripts["test:vision"] || !p.scripts["test:session"] || !p.scripts["test:cli"]) process.exit(1);
  if (!p.engines || !p.engines.node) process.exit(1);
  if (p.devDependencies?.["@playwright/mcp"] !== "0.0.83") process.exit(1);
' 2>/dev/null; then
  pass "package.json declara test:vision/test:session/test:cli, engines y MCP fijado"
else
  bad "package.json sin test:vision/test:session/engines"
fi

if [[ -f tsconfig.json ]]; then
  pass "tsconfig.json presente"
else
  bad "tsconfig.json ausente (npm run typecheck no funcionará)"
fi

echo
echo "== Dependencias de npm =="
if [[ -d node_modules/playwright-core ]]; then
  pass "playwright-core instalado"
else
  bad "playwright-core ausente → ejecuta: npm install"
fi
if [[ -d node_modules/@types/node ]]; then
  pass "@types/node instalado"
else
  bad "@types/node ausente → ejecuta: npm install"
fi
if [[ -x node_modules/.bin/tsc ]]; then
  pass "typescript instalado"
else
  bad "typescript ausente → ejecuta: npm install"
fi
if [[ -x node_modules/.bin/playwright-mcp ]]; then
  if node -e '
    const l = JSON.parse(require("fs").readFileSync("package-lock.json", "utf8"));
    const e = l.packages?.["node_modules/@playwright/mcp"];
    if (!e || e.version !== "0.0.83" || !e.integrity) process.exit(1);
  ' 2>/dev/null; then
    pass "@playwright/mcp 0.0.83 instalado con integridad en el lock"
  else
    bad "@playwright/mcp local no coincide con la version e integridad fijadas"
  fi
else
  bad "@playwright/mcp local ausente → ejecuta: npm ci"
fi

echo
echo "== Scripts del flujo =="
for s in resolve.sh run.sh playwright-mcp-brave.sh brave-session.sh doctor.sh install-browser.sh \
         vision-detect.sh vision-log.sh pause.sh; do
  if [[ -f "scripts/$s" && -x "scripts/$s" ]]; then
    pass "scripts/$s (ejecutable)"
  elif [[ -f "scripts/$s" ]]; then
    bad "scripts/$s no es ejecutable → chmod +x scripts/$s"
  else
    bad "scripts/$s ausente"
  fi
done

for s in recon.mjs smoke.mjs watch-browser.mjs browser-regression.mjs mcp-regression.mjs \
         vision-detect.mjs vision-detect-page.js vision-cache.mjs vision-regression.mjs \
         session-regression.mjs vision-model-check.mjs test-server.mjs brave-path.mjs \
         brave-proc.mjs cli-regression.mjs; do
  if [[ -f "scripts/$s" ]]; then
    pass "scripts/$s"
  else
    bad "scripts/$s ausente"
  fi
done

for js in scripts/*.mjs scripts/*.js; do
  if node --check "$js" 2>/dev/null; then
    pass "sintaxis OK: $js"
  else
    bad "error de sintaxis en $js"
  fi
done

echo
echo "== Piezas de la skill =="
for f in .opencode/skills/exam-resolver/SKILL.md \
         .opencode/command/resolver.md \
         .opencode/agents/exam-operator.md \
         .opencode/agents/exam-reviewer.md \
         .opencode/agents/exam-vision.md \
         scripts/monitor.html \
         docs/capacidades-playwright.md; do
  if [[ -f "$f" ]]; then pass "$f"; else bad "$f ausente"; fi
done

missing_refs=0
for f in .opencode/skills/exam-resolver/references/*.md; do
  [[ -e "$f" ]] || { bad "references/ vacío: la skill no tiene archivos de referencia"; missing_refs=1; }
done
if (( missing_refs == 0 )); then
  pass "references/ con $(ls -1 .opencode/skills/exam-resolver/references/*.md 2>/dev/null | wc -l) archivos"
fi

# La skill no debe crecer sin límite: el núcleo se lee en cada invocación.
skill_lines="$(wc -l < .opencode/skills/exam-resolver/SKILL.md 2>/dev/null || echo 0)"
if (( skill_lines > 350 )); then
  soft "SKILL.md tiene $skill_lines líneas (>350): mueve el detalle a references/"
else
  pass "SKILL.md tiene $skill_lines líneas (núcleo legible)"
fi

echo
echo "== Simuladores y runtime =="
sims=0
for f in simulators/*.html; do
  [[ -e "$f" ]] || continue
  sims=$((sims+1))
done
if (( sims >= 6 )); then
  pass "$sims simuladores locales para validar la cadena (incluye visual-examen.html)"
else
  bad "solo $sims simuladores (se esperan 6+, incluido visual-examen.html)"
fi

if [[ -f simulators/visual-examen.html && -f simulators/assets/diagram.png && -f simulators/assets/photo.jpg ]]; then
  pass "fixtures visuales reales (PNG/JPEG) presentes"
else
  bad "faltan fixtures visuales en simulators/assets/"
fi

if mkdir -p runtime/.doctor-test 2>/dev/null && rmdir runtime/.doctor-test 2>/dev/null; then
  pass "runtime/ es escribible"
elif [[ -d runtime ]]; then
  bad "runtime/ no es escribible: el perfil de Brave fallará"
else
  bad "runtime/ no existe (créalo con mkdir -p runtime)"
fi

if [[ -x scripts/brave-session.sh ]]; then
  if scripts/brave-session.sh status >/dev/null 2>&1; then
    pass "sesión Brave independiente activa: $(scripts/brave-session.sh status 2>/dev/null | head -c 240)"
  else
    soft "no hay sesión Brave activa; se creará al lanzar el MCP (visible por defecto)"
  fi
fi

echo
echo "Resultado: $ok OK, $warn avisos, $fail fallos."
if (( fail > 0 )); then exit 1; fi