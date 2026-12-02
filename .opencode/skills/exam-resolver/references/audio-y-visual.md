# Preguntas visuales y de audio

Reglas para dos tipos de pregunta que el flujo genérico no cubre:
contenido **visual** (imágenes, canvas, SVG) y contenido **auditivo**
(listening, TEXTO, doblaje).

`SKILL.md` tiene el resumen; este archivo tiene el desarrollo completo con
los fragmentos de código.

## Preguntas visuales (imágenes/gráficos)

1. Intenta siempre antes extraer texto: `alt`, `title`, `figcaption`,
   `aria-label`, `data-*`, el texto del contenedor y el **nombre de archivo
   del `src`** si es descriptivo (`usb-port.jpg`) — todo vía
   `browser_evaluate`.
2. **Delegación especializada automática:** el agente principal
   `exam-operator` usa DeepSeek Flash para texto, pero cuando una respuesta
   depende de información visual debe invocar `exam-vision` (Nemotron
   3.5 Super VL Free). Este subagente usa `browser_take_screenshot` del
   MCP compartido y devuelve transcripción, ejes/leyendas, opción,
   razonamiento y confianza. Evita tomar capturas de pantalla completa si
   es posible capturar el elemento específico a mejor resolución.
3. **Fallo de visión:** si el subagente no recibe la imagen, informa
   "pregunta visual no legible", solicita intervención manual o usa
   solo las partes realmente legibles; no adivines ni confundas
   `--caps vision` con la capacidad multimodal del modelo.
4. Verifica la selección igual que en cualquier otro tipo (nunca asumas que
   el click acertó).

La decisión de **qué** respuesta es correcta la tomas tú con tu conocimiento
del tema. Si no sabes la respuesta con razonable confianza, elige la mejor
justificada y, en modo `semi`, dilo explícitamente.

## Detección programática (Paso 0, obligatorio)

El detector vive en `scripts/vision-detect-page.js`. El MCP lo carga con
`--init-script` (solo afecta a documentos nuevos), así que para una pestaña ya
abierta o un examen embebido se ejecuta:

```bash
./scripts/vision-detect.sh --root "<selector del contenedor de la pregunta>"
```

El script conecta por CDP a la sesión Brave, **inyecta o actualiza** el
detector en la pestaña y en sus iframes same-origin y devuelve el mismo JSON.
Alternativa sin shell: `browser_evaluate` con
`(root) => window.__examVisionDetect(root)`; si la función no existe, no
continúes a ciegas. Los iframes cross-origin o aislados se reportan en
`frames.inaccessible`: no se intenta leerlos ni evadir el aislamiento.

La respuesta es serializable y contiene:

| Campo | Uso |
| --- | --- |
| `recommendedModel` | `textual` (DeepSeek), `visual` (delegar a `exam-vision`) o `unknown` |
| `status` | `ok`, `ambiguous` (varias preguntas visibles) o `unknown` |
| `scope` | `{ mode, selector, scoped, questionCandidates }` delimita el contenedor analizado |
| `questionSelectors[]` | contenedores candidatos cuando hay más de uno visible |
| `frames` | `{ inspected, inaccessible, details, urls }`; un iframe cross-origin nunca se fuerza |
| `categories` | `image`, `svg`, `canvas`, `diagram`, `option-image`, `background` |
| `relevant[]` | elementos dentro de la pregunta/opciones, con `frame`, `selector`, tamaño, `alt`, `caption`, `confidence`, `canvasNonBlank`, `dynamic` |
| `decorative[]` | logos, avatares, iconos y elementos fuera del contenedor (`outsideScope`) |
| `counts` | imágenes, SVG, canvas, `picture`, opciones con imagen, dinámicas |
| `dynamicSources[]` | cambios de `src`/`srcset` detectados entre inventarios |
| `declaredIllegible` | el autor marcó la imagen como ilegible: R5, no adivinar |

Regla de decisión:

1. `recommendedModel: "textual"` → responde sin llamar a `exam-vision`. La
   confianza solo es 0.9 cuando se inspeccionó el contenedor de la pregunta;
   sin contenedor reconocible baja a 0.7.
2. `recommendedModel: "visual"` → invoca `exam-vision` una vez por pregunta,
   con el `selector` y el contexto; no captures toda la página si el elemento
   es suficiente.
3. `recommendedModel: "unknown"` → hay frames inaccesibles o varias preguntas
   visibles. Acota con `questionSelectors`/`--root`; si el frame sigue siendo
   inaccesible, no lo forces y aplica R5.
4. `declaredIllegible` o `confidence` baja → intenta una captura legible; si
   sigue sin serlo, R5 y reporta.
5. `dynamic: true` → espera la carga, vuelve a inventariar y captura el estado
   final; no analices el estado intermedio.

La misma lógica se prueba en `scripts/vision-regression.mjs` contra
`simulators/visual-examen.html` (PNG, JPEG, SVG, canvas, dinámica, decorativa,
ilegible y opciones con imagen). No hay una segunda implementación.

## Caché, registro y selección de modelo

- La caché vive en `runtime/vision-cache/` y se indexa por SHA-256 del
  contenido, no por URL. Es acotada (`maxEntries`, por defecto 32) y no guarda
  imágenes. Usa `node scripts/vision-cache.mjs stats|get|put` si necesitas
  inspeccionarla.
- Registra cada análisis con
  `./scripts/vision-log.sh '{"model":"opencode/nemotron-3.5-super-vl-free","reason":"...","images":1,"result":"...","errors":"","tokens":null}'`
  (envuelve `vision-cache.mjs log` y respeta la política de `./scripts/*`).
  `logVision` aplica una lista blanca de campos y redacta tokens `ses_`/`msg_`:
  `runtime/vision-log.jsonl` no guarda `sessionID`, `messageID`, `snapshot`,
  cookies ni credenciales. `node scripts/vision-cache.mjs scrub` reescribe un
  log antiguo con las mismas reglas.
- Un modelo no disponible no se sustituye en silencio: se detiene y se
  reporta. La comprobación puntual es `npm run vision:model`, que envía una
  imagen real de `simulators/assets/` a Nemotron VL y registra el resultado.
  Solo se acepta la prueba si la salida contiene `part.text` del modelo: un
  exit code 0 o el stream JSON crudo sin texto no acreditan la recepción.
  Consume cuota y no forma parte de `npm run check`.

## Preguntas con audio / listening (inglés con audio)

Detecta audio en: elementos `<audio>`/`<source>`, iframes de
youtube/soundcloud, botones "Play audio"/"▶ Play"/"Listen", marcadores
`transcript`, y juegos TTS. Ladder de resolución:

1. **Transcript en la página** → ¡caso fácil! (hallado en testme.com:
   botón "Show transcript" por pregunta). Pulsa todos los toggles, lee el
   texto de cada audio y responde normalmente. Verificado: **5/5**.
2. **Transcript oculto en DOM**: busca `[class*=transcript]`,
   `[id*=script]`, `<track kind=...>`, atributos `data-transcript`, o texto
   tipo "See transcript"/"Transcription" vía `browser_evaluate`.
3. **Juegos TTS (speechSynthesis)**: si no hay `<audio>`, la voz es
   sintetizada. Engancha `speechSynthesis.speak` ANTES de reproducir para
   capturar el texto hablado (hallado en talkdrill.com):

   ```js
   () => {
     window.__tts = [];
     const orig = speechSynthesis.speak.bind(speechSynthesis);
     speechSynthesis.speak = (u) => { window.__tts.push(String(u.text || '')); return orig(u); };
   }
   ```

   Luego haz clic en "Play/Passage", espera, y lee `window.__tts`.
4. **Audio sin transcript y sin TTS** (hallado en oxfordonlineenglish 24
   preguntas, ielts-up): el modelo no puede oír audio. **R5**: reporta
   "preguntas de audio sin transcripción" y ofrece al usuario resolverlas
   manualmente, o preguntar si el sitio ofrece pistas (p. ej. "Show hint"
   de ielts-up). **Nunca adivines respuestas de audio.**
5. Si la UI del juego no avanza tras reproducir (entorno sin dispositivo de
   audio), reporta el bloqueo junto con el transcript capturado.
