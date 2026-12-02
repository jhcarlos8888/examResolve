# Capacidades de Playwright MCP (v0.0.83) y estrategias por escenario

Referencia operativa del agente: qué herramienta usar según el tipo de página y
las protecciones que encuentre. El servidor se arranca con
`scripts/playwright-mcp-brave.sh`, que se conecta por `--cdp-endpoint` a la
sesión Brave independiente creada por `scripts/brave-session.sh` (perfil
persistente + todas las caps). La automatización no requiere que la ventana
tenga el foco.

Verificado por sonda stdio contra `@playwright/mcp@0.0.83`: **72 herramientas**.

## Sesión Brave y detección visual

- `brave-session.sh start|ensure|stop|status` posee el navegador. Matar el MCP
  no cierra la ventana; `stop` cierra solo el PID del manifiesto
  `runtime/sessions/current.json`.
- El MCP se inicia con `--init-script scripts/vision-detect-page.js`, que solo
  alcanza documentos nuevos. Para una pestaña ya abierta (`--current`) o un
  examen embebido, `./scripts/vision-detect.sh --root "<contenedor>"` conecta
  por CDP e **inyecta o actualiza** el detector en la pestaña y en sus iframes
  same-origin. La alternativa `browser_evaluate` usa
  `(root) => window.__examVisionDetect(root)` y exige que la función exista.
- El inventario se acota al contenedor de la pregunta (`scope`); si hay varias
  preguntas visibles devuelve `status: "ambiguous"` y `questionSelectors`.
  Los iframes cross-origin o aislados se reportan en `frames.inaccessible` y
  producen `recommendedModel: "unknown"`: no se intenta evadir el aislamiento.
- `recommendedModel: "textual"` → no se invoca el modelo visual.
  `recommendedModel: "visual"` → se delega a `exam-vision` con el `selector`.
  `recommendedModel: "unknown"` → acotar el contenedor o aplicar R5.

## Caps activas

| Cap | Herramientas que añade | Uso en exámenes |
| --- | --- | --- |
| `vision` | `browser_mouse_*` (mover, click, drag, rueda por coordenadas) | Páginas cuyo árbol de accesibilidad no expone controles útiles |
| `testing` | `browser_verify_value`, `browser_verify_element_visible`, `browser_verify_text_visible`, `browser_verify_list_visible`, `browser_generate_locator` | Verificar que la respuesta quedó seleccionada antes de avanzar |
| `network` | `browser_route`, `browser_route_list`, `browser_unroute`, `browser_network_state_set` | Diagnosticar si el examen falla por llamadas API; simular respuestas |
| `storage` | `browser_cookie_*`, `browser_localstorage_*`, `browser_sessionstorage_*`, `browser_storage_state`, `browser_set_storage_state` | Mantener login/sesión del examen entre ejecuciones |
| `devtools` | `browser_start/stop_tracing`, `browser_start/stop_video`, `browser_highlight`, `browser_annotate`, `browser_resume` | Depurar páginas stubborn; grabar trazas de una sesión |
| `pdf` | `browser_pdf_save` | Exportar el set de preguntas a PDF (captura de solo lectura) |
| `config` | `browser_get_config` | Inspeccionar la config resuelta del MCP |

Herramientas **core** (siempre presentes, sin cap): `browser_navigate`,
`browser_snapshot`, `browser_find`, `browser_click`, `browser_hover`,
`browser_drag`, `browser_type`, `browser_fill_form`, `browser_select_option`,
`browser_press_key`, `browser_take_screenshot`, `browser_tabs`,
`browser_handle_dialog`, `browser_file_upload`, `browser_console_messages`,
`browser_network_requests`, `browser_network_request`, `browser_evaluate`,
`browser_run_code_unsafe`, `browser_wait_for`, `browser_resize`, `browser_close`.

Nota: el `--help` de 0.0.83 declara solo `vision, pdf, devtools`, pero
`network, storage, testing, config` también se aceptan y registran sus
herramientas (sonido verificado con sonda MCP).

## Escalera de estrategias (de menor a mayor costo de tokens)

El agente debe subir escalones solo cuando el anterior falle:

```text
R1  browser_snapshot            → árbol de accesibilidad + refs (preferida)
R2  browser_find                → buscar texto dentro de la página sin snapshot completo
R3  browser_evaluate            → leer/manipular DOM por JS cuando el a11y tree es pobre
R4  vision (screenshot + xy)    → cuando ni refs ni DOM sirven para interactuar
R5  reportar bloqueo            → detenerse; nunca evadir protecciones
```

`browser_run_code_unsafe` es una variante de R3 para operaciones por lote
(recorrer varias preguntas con la API de Playwright en una sola llamada).

> **Importante sobre R4 y el modelo**: `browser_take_screenshot` devuelve la
> imagen al modelo. Si el modelo activo **no soporta entrada de imagen** (p.
> ej. `zen-proxy/mimo-v2.6-flash-free`), la captura no se puede leer y R4
> queda inutilizado para *comprender* la página — el error típico es
> *"Cannot read image (this model does not support image input)"*.
> Alternativas sin visión: extraer `alt`/`src` descriptivos con R3, usar los
> `[box=...]` del snapshot (`--snapshot-boxes`) para **hacer** clicks por
> coordenadas sin mirar, y R5 con propuesta de cambiar a un modelo
> multimodal para preguntas puramente visuales.

## Entorno de ejecución: el sandbox de `execute`

Las tools del MCP se invocan **dentro de `{ code }`** de la tool `execute`.
Ese sandbox es restringido y esto manda sobre cualquier ganas de esperar:

- **NO hay timers**: `setTimeout`, `setInterval`, `queueMicrotask` no existen →
  `ReferenceError: Unknown identifier 'setTimeout'`. **No escribas esperas con
  timers**; si necesitas esperar, usa `shell` con `sleep <n>` entre llamadas, o
  no esperes y lee el estado real.
- **NO hay `import`, ni acceso a filesystem, ni `Date` con timers.** Todo el
  I/O externo pasa por `tools.*`.
- Una llamada que falla a mitad **no revierte lo ya ejecutado**: si el bloque
  hizo un `click` y después revienta, **el clic sí ocurrió** (ver V86). La
  excepción corta el resto del bloque, no el efecto ya aplicado.

## `ref` del snapshot: caducan con cada navegación

Los `ref` (`f6e450`, `f10e133`, …) son identificadores del **árbol de
accesibilidad de un snapshot concreto**. Sirven solo mientras la página no
navegue:

- Tras cualquier navegación (clic de avance, `browser_navigate`, reload, o un
  clic que "falló" pero sí navegó), los `ref` previos quedan **obsoletos**:
  `Error: Ref f6e450 not found in the current page snapshot`.
- **Antes de reintentar, lee `location.href`** con `browser_evaluate` y
  compáralo con la URL que esperabas. Un clic que devolvió error **puede haber
  navegado igualmente** (patrón R16/V83): reintentar a ciegas sobre un `ref`
  viejo dispara un **segundo clic sobre la página ya avanzada**, donde ese
  mismo botón puede significar otra cosa ("Terminar intento…").
- **Prefiere selectores estables** a `ref` cuando vayas a repetir la acción en
  un bucle: `#mod_quiz-next-nav`, `text=Siguiente página`, o un selector CSS
  único. El `ref` es cómodo para un clic único sobre un elemento que acabas de
  snapshotear, no para flujos multi-paso.

## Matriz escenario → estrategia

| Escenario | Estrategia | Herramientas concretas |
| --- | --- | --- |
| Página normal con radios/botones | R1 | `browser_snapshot` → `browser_click` sobre el ref del radio |
| Página muy larga (muchas preguntas visibles) | R1+R2 | `browser_find` por enunciado u opción |
| Controles sin rol accesible (divs clickeables, SPA) | R3 | `browser_evaluate` para localizar nodos; clicking por selector o R4 |
| Sitio **bloquea screenshots** | R1+R3 (+boxes) | El snapshot se emite con `[box=x,y,w,h]`; `browser_evaluate` lee el DOM; click por ref o por coordenadas del box sin captura |
| Framework **ignora** cambios sintéticos (`checked=true` a mano) | R1/R3 con click real | Preferir `browser_click` (click real de Playwright). Fallback en JS: `el.click()` y luego disparar `input`+`change` con `bubbles:true` |
| Examen dentro de **iframe** | R1 | El snapshot incluye el frame; los refs funcionan igualmente. Alternativa: `browser_evaluate` con acceso al `contentDocument` |
| **Drag & drop** (matching, ordenar) | R4 | `browser_mouse_drag_xy` con coordenadas del snapshot/box |
| Dropdown / select | R1 | `browser_select_option`; fallback R3 con `el.value=...` + `input`/`change` |
| Verificación de la respuesta | testing | `browser_verify_value` / `browser_verify_element_visible`; o `browser_evaluate` leyendo `:checked` |
| El botón "Siguiente" no responde / llamada API falla | diagnóstico | `browser_network_requests` + `browser_console_messages` |
| **Clic devuelve `TimeoutError` o `Ref … not found`** | diagnóstico | **No reintentar a ciegas**: leer `location.href` primero (el clic navegó); un `ref` ya no sirve tras navegar → selector estable |
| Se pierde la sesión del examen | storage + perfil | El perfil `runtime/brave-profile/` ya persiste cookies; `browser_cookie_list/set` para inspección/reparación |
| Ventana de diálogo/alert del sitio | R1 | `browser_handle_dialog` |
| **Pregunta con imagen, SVG o canvas** | R3 + visión | `./scripts/vision-detect.sh --root "<contenedor>"` (o `browser_evaluate` con `(root) => window.__examVisionDetect(root)`); si `recommendedModel=visual`, delegar a `exam-vision` con el `selector` |
| **Imagen decorativa (logo/avatar/icono)** | R3 | El inventario la clasifica como decorativa; no se captura ni se envía al modelo visual |
| **Imagen dinámica o canvas** | R3 + espera | Re-inventariar tras la carga; capturar el estado final y verificar el resultado |
| **Preguntas con audio / listening** | R3 → R5 | Buscar transcript (toggle "Show transcript", `[class*=transcript]`, `<track>`, `data-transcript`); si es TTS, envolver `speechSynthesis.speak` antes de reproducir para capturar el texto; sin transcript → **R5** (nunca adivinar) |
| Página que rechaza automatización o capturas | R5 | Reportar el obstáculo y detenerse (ver Límites) |

## Patrones de `browser_evaluate` para formularios

Leer todas las preguntas de la página:

```js
() => [...document.querySelectorAll('input[type=radio]')].map(r => ({
  name: r.name, value: r.value,
  label: r.closest('label')?.innerText || r.parentElement.innerText
}))
```

Marcar una opción disparando los eventos que escuchan los frameworks:

```js
(el) => {
  el.click();
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}
```

Verificar la selección actual:

```js
() => [...document.querySelectorAll('input[type=radio]:checked')]
       .map(r => r.closest('label')?.innerText || r.value)
```

Preferencia: si `browser_click` sobre el ref funciona, úsalo — es el click
real del navegador y el más compatible con frameworks.

## Límites (no negociables)

- No evadir anti-automation, anti-screenshot, DRM, proctoring ni controles de
  acceso. Si la página los activa → reportar y parar.
- No extraer credenciales ni estado oculto del navegador.
- Las caps `devtools`/`network` son para diagnóstico propio, no para suplir
  protecciones del sitio.

## Costo de tokens

Todas las caps registran sus tools en el contexto del modelo. Si una sesión
resulta muy pesada, degrada solo esa ejecución:

```bash
PW_CAPS=vision,testing ./scripts/run.sh
```
