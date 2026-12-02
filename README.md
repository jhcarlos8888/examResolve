# examResolve — OpenCode, agentes multimodelo y Playwright MCP

Herramienta local para **prácticas, simulacros y pruebas de QA autorizadas**. OpenCode coordina preguntas de una página usando Brave y Playwright MCP: detecta el cuestionario, lee enunciados y opciones, propone respuestas, verifica que cada selección quedó registrada, avanza y deja un informe. No puede garantizar acertar cualquier examen.

**Novedad principal:** Brave abre una **ventana real y visible por defecto**, pero la automatización va por CDP, así que **no depende del foco**. La sesión es independiente del MCP: puedes cerrar OpenCode y la ventana sigue abierta hasta que ejecutes `./scripts/brave-session.sh stop`. También puedes observarla sin ventana con el **visor privado de solo lectura** o lanzar un modo `--background` explícito.

> Solo utiliza páginas que permitan este tipo de automatización. No intentes evitar proctoring, antibots, controles de acceso, restricciones de capturas o medidas de seguridad.

## Requisitos e instalación

Linux, Brave, Node.js 20+, npm, npx y OpenCode 2.x. Para los agentes DeepSeek y GLM configurados se requiere acceso a los modelos correspondientes de **OpenCode Go**; las cuotas y precios dependen del plan y pueden cambiar.

~~~bash
git clone https://github.com/jhcarlos8888/examResolve.git
cd examResolve
npm install
npm run doctor
npm run check
~~~

Se usa `playwright-core` para las pruebas y el MCP `@playwright/mcp@0.0.83` fijado por versión para la sesión del agente. `scripts/install-browser.sh` permite verificar la disponibilidad del MCP.

## Primer uso

~~~bash
# Práctica autorizada con confirmación antes de cada respuesta:
./scripts/resolve.sh https://ejemplo.org/simulacro --semi

# Ejecución automática autorizada, pero con verificaciones:
./scripts/resolve.sh https://ejemplo.org/simulacro --auto

# Continuar sobre la pestaña ya abierta por el agente:
./scripts/resolve.sh --current --semi
~~~

- **Semi (por defecto):** propone la respuesta y te pregunta antes de seleccionarla.
- **Auto:** no pide confirmación por cada respuesta, pero conserva las comprobaciones y la política de ritmo de la skill.
- Al empezar, el agente pregunta si hay **instrucciones adicionales** y el ritmo. Puedes adelantarlas con `--notes "texto"`.
- Ambos modos verifican el estado real de la página antes de avanzar y se detienen ante contenido ilegible o controles del sitio.
- Brave abre visible por defecto; si necesitas iniciar sesión, la ventana ya está disponible. Usa `--background` para trabajar sin ventana.

También puedes entrar en OpenCode con `./scripts/run.sh` y escribir `/resolver URL --semi` o `/resolver --current --auto` dentro de OpenCode. El agente primero confirma que existe un examen y no inventa preguntas si está en otra página.

## Navegador visible e independiente

### Ventana real por defecto

~~~bash
./scripts/resolve.sh https://ejemplo.org/simulacro --auto
# Alternativa con interfaz OpenCode:
./scripts/run.sh
~~~

`scripts/brave-session.sh` lanza Brave como proceso independiente (`setsid`), con perfil dedicado, CDP en loopback y manifiesto en `runtime/sessions/current.json`. `scripts/playwright-mcp-brave.sh` se conecta por `--cdp-endpoint`; cerrar el MCP u OpenCode **no** cierra la ventana. La automatización no requiere que la ventana tenga el foco: puedes cambiar a otra aplicación y el agente sigue trabajando. El gestor de ventanas puede elevar la ventana una vez al abrirla; no se promete "nunca roba el foco".

~~~bash
./scripts/brave-session.sh status   # PID, puerto y endpoint
./scripts/brave-session.sh stop     # cierra SOLO esta sesión
~~~

Antes de abrir la ventana, la sesión limpia `browser.window_placement` del perfil dedicado si no hay otro PID usándolo (fix V93), para que una preferencia maximizada no tape la pantalla. No toca el perfil personal de Brave.

### Sin ventana, si lo prefieres

~~~bash
./scripts/resolve.sh https://ejemplo.org/simulacro --auto --background
PW_BROWSER_MODE=background ./scripts/run.sh
~~~

### Visor en vivo, solo cuando quieras

En **otra terminal**, desde el proyecto:

~~~bash
npm run watch
~~~

Se imprime un enlace parecido a `http://127.0.0.1:PUERTO/?key=TOKEN`. Abre esa URL en tu navegador personal **cuando decidas observar la ejecución**. El visor muestra una lista de pestañas y capturas que se actualizan aproximadamente cada 1,5 segundos. No hace clic, no envía respuestas y no activa ventanas del agente.

Para abrir directamente el visor por decisión tuya:

~~~bash
npm run watch:open
~~~

Si el agente todavía no abrió Brave, el visor indica que está esperando la sesión. Puedes cerrar solo el visor con Ctrl+C: el agente sigue trabajando en su navegador.

**Seguridad del visor:** el servidor HTTP y CDP se limitan a `127.0.0.1`. El visor genera un token aleatorio por arranque, usa cabeceras sin caché y no guarda las imágenes capturadas. **No compartas el enlace con token** ni expongas el puerto CDP a otras máquinas; CDP por sí mismo otorga amplio acceso al navegador a procesos locales.

### Cambiar de modo y perfil

~~~bash
PW_BROWSER_MODE=visible ./scripts/run.sh          # modo por defecto
./scripts/resolve.sh https://ejemplo.org/simulacro --semi --background
./scripts/brave-session.sh stop                    # cierra y permite empezar limpio
~~~

Un MCP ya arrancado conserva el endpoint de la sesión; si necesitas cambiar de modo, cierra la sesión con `brave-session.sh stop` y vuelve a lanzar. No se puede convertir en ventana visible una sesión headless ya viva: reiníciala. Para observarla sin ventana usa el visor.

Brave usa un perfil persistente y separado del navegador personal: `runtime/brave-profile/`. Guarda cookies y sesiones autenticadas entre ejecuciones, pero no garantiza que una página exacta siga abierta tras un reinicio. **No abras dos instancias con el mismo perfil** y no elimines ese directorio sin saber que perderás tus sesiones.

## Arquitectura de modelos y subagentes

~~~text
OpenCode 2.x
  exam-operator — DeepSeek V4.1 Flash (OpenCode Go)
      ├── Pregunta textual clara → responde directamente
      ├── Texto ambiguo o difícil → exam-reviewer — GLM 5.3 Flash (Go)
      └── Gráfica/imagen/canvas → exam-vision — Nemotron 3.5 Super VL Free
                   │                    (OpenCode, modelo visual)
                   └── Captura del navegador vía Playwright MCP
                                   ↓
              Brave dedicado (visible por defecto, sesión independiente)
                                   ↓
                 CDP localhost → visor opcional
~~~

| Agente | Modelo concreto | Responsabilidad |
| --- | --- | --- |
| `exam-operator` | `opencode-go/deepseek-v4.1-flash` | Orquestación, respuestas normales y comprobación |
| `exam-reviewer` | `opencode-go/glm-5.3-flash` | Segunda opinión independiente ante dudas |
| `exam-vision` | `opencode/nemotron-3.5-super-vl-free` | Lectura de fotografías, gráficos, diagramas, canvas, SVG y tablas visuales |

La configuración está en `opencode.json` y las instrucciones de cada agente en `.opencode/agents/`. La configuración global de OpenCode del usuario **no se modifica**.

**Cambio automático por pregunta:** el operador no cambia el modelo de su sesión activa. Cuando necesita visión o revisión, invoca al subagente indicado, espera el resultado y decide qué seleccionar. No se llama a los tres modelos para todas las preguntas, evitando latencia y gasto innecesarios. Como la delegación es instruida a un modelo de IA, debe validarse en pruebas reales; no es una garantía algorítmica absoluta.

**Visión de Playwright no es comprensión visual:** `--caps vision` permite acciones por coordenadas. La interpretación semántica la hace el modelo multimodal cuando **recibe de verdad** una captura. Si una imagen es ilegible o el subagente no puede verla, el agente debe reconocer el límite y no adivinar.

El modelo visual gratuito identificado pertenece al catálogo público **OpenCode**, no al listado de modelos Go gratuitos. DeepSeek y GLM Go están sujetos a las condiciones del plan. Comprueba la disponibilidad actual con:

~~~bash
/home/jcherre/.opencode/bin/opencode models
~~~

En OpenCode 2.x, `opencode models opencode-go` es un comando **inválido**: `models` ya no acepta ese argumento. Para pruebas puntuales desde CLI, `opencode run --model proveedor/modelo "mensaje"` sí admite un modelo específico.

### Detección visual automática

Antes de leer las opciones, el agente ejecuta
`./scripts/vision-detect.sh --root "<contenedor de la pregunta>"`. El script
conecta por CDP, inyecta (o actualiza) el detector en la pestaña y en sus
iframes same-origin y devuelve JSON. Por eso funciona también con `--current`
sobre una pestaña cargada antes de arrancar el MCP. Sin shell puede usarse
`browser_evaluate` con `(root) => window.__examVisionDetect(root)`; si la
función no existe, el agente debe ejecutar el script, no continuar a ciegas.

El resultado incluye `recommendedModel` (`textual`, `visual` o `unknown`),
`status` (`ok`, `ambiguous`, `unknown`), `scope`, `questionSelectors`,
`frames` (`inspected`/`inaccessible`), categorías (`image`, `svg`, `canvas`,
`option-image`, `diagram`, `background`), elementos relevantes con `frame` y
`selector`, decorativos descartados y avisos de imagen ilegible o dinámica.

- `textual` → DeepSeek responde sin llamar al modelo visual.
- `visual` → se delega a `exam-vision` con la pregunta y el `selector`.
- `unknown` → hay frames inaccesibles o varias preguntas visibles: se acota el
  contenedor; si el frame sigue inaccesible, R5 (no se adivina ni se evade el
  aislamiento del navegador).
- `declaredIllegible` o confianza baja → R5: no se adivina.
- Los resultados se pueden cachear por hash de contenido con
  `scripts/vision-cache.mjs`; no se guardan imágenes. El registro aplica lista
  blanca de campos y redacta identificadores de sesión.

Los simuladores `visual-examen.html` (PNG, JPEG, `<picture>`, SVG, canvas,
dinámica, ilegible y opciones con imagen), `iframe-examen.html` (examen
embebido), `dual-examen.html` (dos preguntas visibles) e `iframe-opaca.html`
(iframe aislado) cubren los casos de regresión.

## Flujo operativo y estrategias

1. Detecta si la URL o pestaña contiene una evaluación real, y distingue preguntas de filtros, login y controles decorativos.
2. Lee el enunciado, opciones, contexto, elementos visibles e iframes.
3. Delega a `exam-vision` cuando el contenido de una gráfica o imagen es indispensable; a `exam-reviewer` ante incertidumbre textual importante.
4. En modo semi, solicita aprobación antes de cambiar la selección.
5. Interactúa con la página y **verifica el valor real** (radio/checkbox marcado, texto guardado o estado interno) antes de avanzar.
6. Repite, recoge la puntuación visible y documenta aciertos, errores, bloqueos y pendientes, sin inventar resultados.

| Ruta | Tecnología | Ejemplo |
| --- | --- | --- |
| R1 | Snapshot de accesibilidad | Radios, botones y textos |
| R2 | Buscar dentro del snapshot | Páginas extensas |
| R3 | DOM, eventos nativos y comprobación | SPA, controles personalizados |
| R4 | Capturas multimodales y coordenadas | Imágenes, gráficos, canvas |
| R5 | Reportar y detener | Bloqueos, protección o contenido ilegible |

Las reglas específicas para Moodle, Dexway, Articulate Storyline, Clevry y NetAcad se cargan de las referencias cuando se reconoce su estructura. No garantizan compatibilidad con cualquier versión ni autorizan eludir controles de seguridad.

## Estructura del proyecto

| Archivo/directorio | Para qué sirve |
| --- | --- |
| `opencode.json` | Modelo, agente principal, permisos OpenCode V2 y MCP |
| `.opencode/agents/` | Operador DeepSeek, revisor GLM, especialista visual |
| `.opencode/skills/exam-resolver/SKILL.md` | Flujo central, control de ritmo y dispatcher de plataformas |
| `.opencode/skills/exam-resolver/references/` | Reglas y patrones de cada plataforma, audio y visión |
| `.opencode/command/resolver.md` | Comando `/resolver` |
| `AGENTS.md` | Instrucciones generales y límites operativos |
| `scripts/brave-session.sh` | Ciclo de vida de la sesión Brave independiente (`start|stop|status|ensure`) |
| `scripts/playwright-mcp-brave.sh` | Conecta el MCP por CDP a la sesión existente |
| `scripts/playwright-mcp.config.json` | Configuración del MCP; las opciones de ventana viven en `brave-session.sh` |
| `scripts/vision-detect-page.js` y `vision-detect.mjs` | Inventario visual programático (imágenes, SVG, canvas, dinámicas, decorativas) |
| `scripts/vision-cache.mjs` | Caché acotada por contenido y registro de análisis visual |
| `scripts/watch-browser.mjs` y `monitor.html` | Visor privado de solo lectura |
| `scripts/resolve.sh` y `scripts/run.sh` | Flujos de inicio |
| `scripts/smoke.mjs` | Pruebas de los simuladores, incluido el visual |
| `scripts/browser-regression.mjs` | Pruebas reales del visor, foco y conexión CDP |
| `scripts/mcp-regression.mjs` | Prueba MCP real por JSON-RPC y persistencia del navegador |
| `scripts/vision-regression.mjs` | Pruebas de detección visual y caché |
| `scripts/session-regression.mjs` | Ventana visible, persistencia tras matar el MCP y foco ajeno |
| `docs/capacidades-playwright.md` | Matriz detallada R1–R5 |
| `docs/pruebas-reales.md` | Registro histórico de hallazgos y sesiones |
| `docs/urls-recon*.txt` y `scripts/recon.mjs` | Reconocimiento estructural de páginas |
| `resolveLogs/` | Registro de sesiones; resúmenes seleccionados versionados |
| `runtime/` | Perfil y capturas locales; excluido de Git |

## Diagnóstico y pruebas

~~~bash
npm run doctor         # Revisa sistema, modelos configurados, archivos, MCP y sesión Brave
npm run typecheck      # Comprobación TypeScript de scripts
npm test               # Simuladores textuales y visual (Brave headless)
npm run test:browser   # CDP, token, capturas y foco
npm run test:mcp       # MCP real y persistencia tras matar el MCP
npm run test:vision    # Detección de imágenes, SVG, canvas, dinámicas y caché
npm run test:session   # Ventana visible, persistencia y foco ajeno
npm run vision:model   # Comprobación puntual de Nemotron VL con imagen real (consume cuota)
npm run check          # Typecheck y todas las baterías locales
~~~

**Qué cubren las pruebas:** radios, múltiples respuestas, selects, texto, iframes, SPA, imágenes raster, `<picture>`, SVG, canvas, imágenes dinámicas, decorativas e ilegibles, opciones con imagen, detección textual/visual, caché acotada, CDP, capturas en vivo, foco ajeno, ventana visible, persistencia tras matar el MCP y el protocolo MCP real. El total depende de la plataforma y del modo de navegador; `npm run check` informa los conteos de las suites ejecutadas. **Qué NO cubren:** la exactitud de todos los modelos de IA, sus respuestas reales, las delegaciones en todas las plataformas ni los cambios de páginas ajenas. Probar primero con simuladores propios.

Para una prueba manual local, ejecuta en otra terminal:

~~~bash
python3 -m http.server 8765 --directory simulators
~~~

Después inicia `./scripts/run.sh` y escribe `/resolver http://127.0.0.1:8765/index.html --semi`.

## Preguntas frecuentes y solución de errores

**«opencode no encontrado»:** los scripts reconocen también `~/.opencode/bin/opencode`. Verifica con `~/.opencode/bin/opencode --version`.

**«El navegador no aparece»:** ejecuta `./scripts/brave-session.sh status`. Si no hay sesión, `ensure` la crea al arrancar el MCP. Si no hay `DISPLAY`, usa `--background` o inicia una sesión gráfica. El modo se fija al crear la sesión; para cambiarlo, `./scripts/brave-session.sh stop` y vuelve a lanzar.

**«La automatización se detuvo al cambiar de aplicación»:** no debería: las acciones van por CDP y no dependen del foco. Revisa que no hayas cerrado la sesión ni el MCP; `./scripts/brave-session.sh status` debe mostrar `running:true`.

**«El visor está esperando»:** la sesión Brave aún no se creó, terminó o `BRAVE_AGENT_PROFILE` apunta a otro directorio. Inicia una acción de navegación del agente o `./scripts/brave-session.sh ensure`.

**«Perfil ocupado»:** cierra otra sesión del agente que use `runtime/brave-profile/`. No compartas el perfil entre dos servidores. `brave-session.sh` rechaza un perfil ocupado por otro PID en vez de matarlo.

**«El modelo no ve las imágenes»:** comprueba la invocación de `exam-vision` y que `browser_take_screenshot` le entregue una captura como imagen. Consulta `references/audio-y-visual.md`. Sin imagen legible, reporta y detente.

**«No aparece Playwright MCP»:** asegúrate de abrir el proyecto desde su raíz y de que OpenCode cargó `opencode.json`. En V2 los comandos pueden consultar el servicio global en lugar de la sesión del proyecto. Revisa `opencode debug config` y la interfaz de MCP dentro de esa sesión.

**Timeout o acción dudosa:** el MCP tiene 60 segundos para catálogo y ejecución. Verifica el estado del DOM antes de reintentar; un fallo de herramienta no implica que el clic anterior se haya revertido.

**Cambios que no surten efecto:** reinicia la sesión o recarga OpenCode: un MCP ya arrancado conserva los argumentos con los que se inició.

## Privacidad y uso seguro

- No captures credenciales ni guardes tokens del sitio en archivos versionados. El perfil dedicado contiene cookies y es información sensible.
- No compartas el enlace del visor; aunque la página del visor es de lectura, el puerto CDP local es privilegiado.
- Antes de publicar commits, revisa `resolveLogs/*/sesion*.md`: los resúmenes podrían contener preguntas y datos identificables.
- No evadas sistemas de vigilancia, anti-bots, límites de intentos ni bloqueos de captura.
- Los resultados de IA son probabilísticos: verifica la respuesta y no declares puntuación sin evidencia.
- `auto` no implica permisos ilimitados ni asegura que nunca haya que intervenir.
- El visor no permite hacer login, pulsar controles ni reanudar un examen manualmente; para eso usa el modo visible.

Consulta la [licencia](LICENSE), las [capacidades Playwright](docs/capacidades-playwright.md) y el [historial de pruebas reales](docs/pruebas-reales.md).

### Recuperación localizada de Playwright MCP (OpenCode 2.1.4)

Si OpenCode indica `Connection closed: MCP server process exited` mientras Brave sigue activo,
consulta `npm run mcp:status` y ejecuta `npm run mcp:recover` desde este proyecto.
La recuperación usa la API experimental del OpenCode local para reconectar únicamente
Playwright en esta ubicación; verifica el estado posterior y limita los intentos a dos.
No recarga el servicio compartido, no cierra Brave, no cambia modelos ni permisos.
`./scripts/run.sh` aplica esta comprobación al iniciar con el servicio compartido;
las conexiones privadas o a servidores alternativos quedan fuera.
Si el fallo sucede durante una sesión abierta, ejecuta manualmente `npm run mcp:recover`
en otra terminal. No hay un supervisor continuo ni se repiten acciones del navegador.
Si la API cambia o el estado no se recupera, el comando devuelve un error explícito.
Prueba de regresión: `npm run test:mcp:health`.
