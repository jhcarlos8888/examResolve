---
description: Detecta y resuelve el examen de la URL indicada o de la pestaña activa (modos --semi / --auto)
---

Resuelve un examen siguiendo la skill `exam-resolver`
(`.opencode/skills/exam-resolver/SKILL.md`). Cárgala y aplica su flujo completo:
detección → inventario visual → lectura → respuesta → verificación → avance → reporte.

Entrada del usuario: `$ARGUMENTS`

Interpreta la entrada así:

1. **URL** (empieza por `http://` o `https://`): `browser_navigate` a esa URL.
2. **`--current`** o ausencia de URL: lista las pestañas con `browser_tabs` y
   trabaja sobre la pestaña activa. Si no queda claro cuál es el examen,
   pregunta al usuario antes de actuar.
3. **Modo**:
   - `--semi` → modo semiautomático (confirmar cada respuesta con `question`).
   - `--auto` → modo automático (responder todo sin pausar).
   - Sin flag → modo `semi` (default de la skill).
4. **`--notes "texto"`** → instrucciones adicionales del usuario. Si no viene
   en la entrada, **pregunta con `question` antes de empezar** si existen
   instrucciones adicionales y conserva la respuesta.
5. **Navegador**: `--visible` (default) abre una ventana Brave real e
   independiente; `--background` trabaja sin ventana. La ventana no se cierra
   al terminar OpenCode: usa `./scripts/brave-session.sh stop`.

Reglas inalterables:

- Antes de responder cada pregunta ejecuta `./scripts/vision-detect.sh --root
  "<contenedor>"` (funciona con `--current`: inyecta el detector en la pestaña
  y sus iframes same-origin). Alternativa sin shell: `browser_evaluate` con
  `(root) => window.__examVisionDetect(root)`. Delega a `exam-vision` solo si
  `recommendedModel` es `visual`; con `unknown` acota al contenedor o aplica R5.
- Si la detección no encuentra examen en la página, dilo y no inventes preguntas.
- Verifica cada selección antes de avanzar.
- No evadas protecciones anti-automatización; reporta el bloqueo y para.
- Termina con el reporte de resultados de la skill.
