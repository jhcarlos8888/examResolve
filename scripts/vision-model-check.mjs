// Verificación puntual de que Nemotron VL recibe una imagen real.
// No forma parte de `npm run check`: consume cuota y requiere autorización.
import { existsSync, mkdtempSync, rmSync, statSync, accessSync, constants } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { logVision, redactSensitive } from './vision-cache.mjs';

/**
 * Resuelve un ejecutable sin depender de que el nombre desnudo exista en el
 * CWD. Si `name` contiene `/` se comprueba tal cual; si no, se recorre
 * `pathString` como hace el shell. Exportada para probarla de forma
 * determinista (sin tocar el PATH real del proceso).
 * @param {string} name
 * @param {string} [pathString]
 * @returns {string|null}
 */
export function findExecutable(name, pathString = process.env.PATH || '') {
  if (!name) return null;
  if (name.includes('/')) {
    try {
      if (!statSync(name).isFile()) return null;
      accessSync(name, constants.X_OK);
      return name;
    } catch {
      return null;
    }
  }
  for (const dir of String(pathString).split(':')) {
    if (!dir) continue;
    const candidate = join(dir, name);
    try {
      if (!statSync(candidate).isFile()) continue;
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // No existe o no es ejecutable en este directorio: siguiente entrada.
    }
  }
  return null;
}

/**
 * Localiza el binario de OpenCode con la misma precedencia que `resolve.sh`:
 * `OPENCODE_BIN` explícito, luego `PATH` y, por último, la ruta de instalación
 * habitual del usuario. Devuelve `null` si no hay ninguno ejecutable.
 * @param {{env?: Record<string, string|undefined>}} [options]
 * @returns {string|null}
 */
export function resolveOpenCode(options = {}) {
  const env = options.env || process.env;
  const explicit = env.OPENCODE_BIN;
  if (explicit) return findExecutable(explicit, env.PATH || '');
  const fromPath = findExecutable('opencode', env.PATH || '');
  if (fromPath) return fromPath;
  if (!env.HOME) return null;
  return findExecutable(join(env.HOME, '.opencode', 'bin', 'opencode'), env.PATH || '');
}

/** Extrae solo las partes de texto de la salida JSON de `opencode run`. */
export function extractText(stdout) {
  const parts = [];
  for (const line of String(stdout).split(/\r?\n/)) {
    try {
      const obj = JSON.parse(line);
      const text = obj?.part?.text;
      if (typeof text === 'string' && text.trim()) parts.push(text.trim());
    } catch {
      // Las líneas que no son JSON (logs, avisos) se ignoran aquí.
    }
  }
  return parts.join(' ').trim();
}

/**
 * Decide si una ejecución del modelo visual es una prueba válida.
 * Exige texto real del modelo (`part.text`), no solo un exit code 0 ni el
 * stream JSON crudo: una salida vacía o sin contenido útil no acredita que
 * Nemotron VL haya recibido y leído la imagen.
 * @param {{status: number|null, stdout?: string, stderr?: string, signal?: string|null}} run
 */
export function classifyModelResponse(run) {
  const stdout = String(run.stdout || '');
  const stderr = String(run.stderr || '');
  const responseText = extractText(stdout);
  const providerError = /"type"\s*:\s*"error"|rate.?limit|quota|unauthorized|forbidden|model.*not.*found/i.test(stdout + ' ' + stderr);
  const useful = responseText.length >= 8 && /[0-9A-Za-zÁÉÍÓÚÜÑáéíóúüñ]/.test(responseText);
  let failReason = '';
  if (providerError) failReason = 'el proveedor devolvió un error de cuota, autorización o modelo';
  else if (run.status !== 0) failReason = `opencode terminó con código ${run.status}${run.signal ? ' (' + run.signal + ')' : ''}`;
  else if (!responseText) failReason = 'la salida no contiene `part.text` del modelo (no se acepta el stream JSON crudo)';
  else if (!useful) failReason = 'el texto del modelo está vacío o no es una interpretación utilizable';
  return { ok: !failReason, responseText, providerError, failReason };
}

function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const model = process.env.EXAM_VISION_MODEL || 'opencode/nemotron-3.5-super-vl-free';
  const image = resolve(process.env.EXAM_VISION_IMAGE || join(root, 'simulators', 'assets', 'diagram.png'));
  const opencode = resolveOpenCode();

  if (!existsSync(image)) {
    console.error('[FAIL] No existe la imagen de control:', image);
    process.exitCode = 1;
    return;
  }
  if (!opencode) {
    console.error('[FAIL] No encuentro el ejecutable de OpenCode en OPENCODE_BIN, PATH ni ~/.opencode/bin.');
    process.exitCode = 1;
    return;
  }

  const models = spawnSync(opencode, ['models'], { encoding: 'utf8', timeout: 60000 });
  const modelAvailable = models.status === 0 && String(models.stdout).split(/\r?\n/).includes(model);
  if (!modelAvailable) {
    console.error('[FAIL] El modelo visual no aparece en `opencode models`:', model);
    console.error(String(models.stderr || models.stdout).slice(-800));
    process.exitCode = 1;
    return;
  }
  console.log('[OK] modelo disponible en el catálogo:', model);
  console.log('[OK] imagen de control:', image);

  const tmp = mkdtempSync(join(tmpdir(), 'examresolve-vision-model-'));
  try {
    const prompt = [
      'Analiza la imagen adjunta. Responde en una sola frase, en español:',
      'qué tipo de gráfico es y qué barra o categoría es la más alta.',
      'No inventes datos que no sean visibles.',
    ].join(' ');
    const started = Date.now();
    const run = spawnSync(
      opencode,
      ['run', '--model', model, '--format', 'json', '--file', image, '--', prompt],
      {
        cwd: tmp,
        encoding: 'utf8',
        timeout: 180000,
        env: { ...process.env, PW_BROWSER_MODE: 'background' },
        maxBuffer: 8 * 1024 * 1024,
      },
    );
    const durationMs = Date.now() - started;
    const verdict = classifyModelResponse({ status: run.status, stdout: run.stdout, stderr: run.stderr, signal: run.signal });
    const excerpt = redactSensitive(verdict.responseText);
    logVision({
      model,
      reason: 'verificación explícita de recepción de imagen real',
      images: 1,
      image,
      durationMs,
      result: excerpt || '(sin texto del modelo)',
      errors: verdict.providerError ? redactSensitive(String(run.stderr || run.stdout || '').slice(-1200)) : '',
      tokens: null,
    });
    if (!verdict.ok) {
      console.error('[FAIL] Nemotron VL no devolvió una interpretación utilizable.');
      console.error('motivo:', verdict.failReason);
      console.error('exit:', run.status, 'signal:', run.signal);
      console.error('stderr:', String(run.stderr || '').slice(-1200));
      console.error('texto del modelo:', excerpt || '(vacío)');
      process.exitCode = 1;
    } else {
      console.log('[OK] Nemotron VL recibió la imagen y respondió en', durationMs, 'ms');
      console.log('[OK] respuesta:', excerpt);
      console.log('[OK] registro: runtime/vision-log.jsonl');
      process.exitCode = 0;
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
