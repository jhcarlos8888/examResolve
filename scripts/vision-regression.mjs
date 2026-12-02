// Regresión de detección visual: imágenes reales, SVG, canvas, dinámicas,
// decorativas, ilegibles, opciones con imagen y caché acotada.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { requireBrave } from './brave-path.mjs';
import { serveDir } from './test-server.mjs';
import { detectVisualContent, VISUAL_DETECT_VERSION } from './vision-detect.mjs';
import {
  cacheStats,
  contentHash,
  getCached,
  logVision,
  putCached,
  scrubVisionLog,
  sanitizeVisionEntry,
} from './vision-cache.mjs';
import { classifyModelResponse, extractText, findExecutable, resolveOpenCode } from './vision-model-check.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const simDir = join(root, 'simulators');
let passed = 0;
const check = (cond, msg, detail = '') => {
  assert.ok(cond, `${msg}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
  console.log('[OK]', msg);
};

/** @param {import('playwright-core').Page} page @param {number} index */
async function showQuestion(page, index) {
  await page.evaluate((i) => {
    document.querySelectorAll('.question').forEach((section, j) => section.classList.toggle('active', j === i));
  }, index);
}

const { server, base } = await serveDir(simDir);
let browser;
try {
  browser = await chromium.launch({
    executablePath: requireBrave(),
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const page = await browser.newPage();
  await page.goto(`${base}/visual-examen.html`);

  await showQuestion(page, 0);
  let det = await detectVisualContent(page);
  check(det.recommendedModel === 'textual', 'pregunta textual no activa visión');
  check(det.hasRelevantVisual === false, 'pregunta textual no tiene visual relevante');
  check(det.decorative.some((c) => /logo/i.test(c.fileName)), 'logo decorativo fuera de la pregunta');

  await showQuestion(page, 1);
  det = await detectVisualContent(page);
  check(det.recommendedModel === 'visual', 'imagen raster activa visión');
  check(det.relevant.some((c) => c.category === 'image'), 'imagen <img> clasificada');
  check(det.counts.picture >= 1, 'elemento <picture> contabilizado');
  const photo = await page.evaluate(() => {
    const img = /** @type {HTMLImageElement | null} */ (document.querySelector('.question.active img'));
    return img ? { naturalWidth: img.naturalWidth, naturalHeight: img.naturalHeight, src: img.currentSrc } : null;
  });
  check(Boolean(photo && photo.naturalWidth > 0), 'la imagen raster se decodifica de verdad', JSON.stringify(photo));

  await showQuestion(page, 2);
  det = await detectVisualContent(page);
  check(det.recommendedModel === 'visual', 'gráfico activa visión');
  check(det.relevant.some((c) => /diagram/i.test(c.fileName)), 'gráfico de barras PNG clasificado');

  await showQuestion(page, 3);
  det = await detectVisualContent(page);
  check(det.recommendedModel === 'visual', 'SVG activa visión');
  check(det.relevant.some((c) => c.category === 'svg' && c.svgShapes > 0), 'SVG inline con formas');

  await showQuestion(page, 4);
  det = await detectVisualContent(page);
  check(det.recommendedModel === 'visual', 'canvas activa visión');
  check(
    det.relevant.some((c) => c.category === 'canvas' && c.canvasNonBlank === true),
    'canvas con píxeles no uniformes',
  );

  await page.waitForTimeout(700);
  await showQuestion(page, 5);
  det = await detectVisualContent(page);
  check(det.recommendedModel === 'visual', 'imagen dinámica activa visión');
  check(
    det.relevant.some((c) => c.dynamic === true) || det.counts.dynamic > 0,
    'cambio de src detectado como dinámico',
  );

  await showQuestion(page, 6);
  det = await detectVisualContent(page);
  check(det.recommendedModel === 'textual', 'pregunta textual con logo sigue siendo textual');

  await showQuestion(page, 7);
  det = await detectVisualContent(page);
  check(det.categories.includes('option-image'), 'opciones de respuesta con imagen');
  check(det.counts.optionImages >= 2, 'las dos opciones visuales son relevantes');

  await showQuestion(page, 8);
  det = await detectVisualContent(page);
  check(det.recommendedModel === 'visual', 'imagen ilegible sigue requiriendo visión');
  check(det.relevant.some((c) => c.declaredIllegible), 'la imagen ilegible se marca para no adivinar');
  check(det.confidence <= 0.5, 'la confianza baja cuando la imagen es ilegible');

  const png = await fetch(`${base}/assets/diagram.png`);
  const pngBytes = Buffer.from(await png.arrayBuffer());
  check(png.status === 200 && png.headers.get('content-type') === 'image/png', 'MIME PNG servido correctamente');
  check(pngBytes.length > 1000, 'PNG real con bytes suficientes', String(pngBytes.length));
  const jpg = await fetch(`${base}/assets/photo.jpg`);
  check(jpg.status === 200 && jpg.headers.get('content-type') === 'image/jpeg', 'MIME JPEG servido correctamente');

  // --- A: iframes accesibles e inaccesibles; acotado por pregunta ---
  await page.goto(`${base}/iframe-examen.html`);
  det = await detectVisualContent(page);
  check(det.frames.inspected >= 2, 'el detector desciende al iframe accesible', JSON.stringify(det.frames.urls));
  check(det.status === 'ambiguous' && det.recommendedModel === 'unknown', 'varias preguntas visibles no se clasifican en bloque');
  check(Array.isArray(det.questionSelectors) && det.questionSelectors.length >= 4, 'expone los contenedores de pregunta');

  det = await detectVisualContent(page, { root: '.q:nth-of-type(1)' });
  check(det.recommendedModel === 'textual' && det.scope.scoped, 'la primera pregunta del iframe es textual');
  check(det.confidence >= 0.8, 'confianza alta solo porque el contenedor fue inspeccionado', String(det.confidence));

  det = await detectVisualContent(page, { root: '.q:nth-of-type(2)' });
  check(det.recommendedModel === 'visual', 'la imagen dentro del iframe activa visión');
  check(det.relevant.some((c) => /iframe/.test(c.frame)), 'el elemento relevante se atribuye al iframe', JSON.stringify(det.relevant.map((c) => c.frame)));
  check(det.relevant.every((c) => c.frame === det.relevant[0].frame), 'no se mezclan elementos de otros frames');

  await page.goto(`${base}/dual-examen.html`);
  det = await detectVisualContent(page);
  check(det.status === 'ambiguous' && det.questionSelectors.length === 2, 'dos preguntas visibles exigen selector explícito');
  det = await detectVisualContent(page, { root: '#q1' });
  check(det.recommendedModel === 'textual', 'pregunta textual con imagen ajena al lado sigue siendo textual');
  det = await detectVisualContent(page, { root: '#q2' });
  check(det.recommendedModel === 'visual', 'pregunta visual acotada por selector');
  check(det.relevant.every((c) => /q2/.test(c.selector)), 'la imagen se atribuye a la pregunta 2 y no a la 1', JSON.stringify(det.relevant.map((c) => c.selector)));

  await page.goto(`${base}/iframe-anidado.html`);
  det = await detectVisualContent(page, { root: '#q-anidada' });
  check(det.recommendedModel === 'visual', 'la imagen de un iframe dentro del contenedor activa visión');
  check(det.counts.relevant >= 1, 'el iframe anidado aporta elementos relevantes', String(det.counts.relevant));
  const relevantKeys = new Set(det.relevant.map((c) => `${c.frame}|${c.selector}`));
  check(
    det.decorative.every((c) => !relevantKeys.has(`${c.frame}|${c.selector}`)),
    'un elemento relevante del iframe no reaparece como decorativo',
    JSON.stringify(det.decorative.map((c) => `${c.frame}|${c.selector}`)),
  );
  check(
    det.decorative.every((c) => c.outsideScope !== true),
    'no se marca como fuera de alcance nada del iframe ya analizado dentro del contenedor',
  );

  await page.goto(`${base}/iframe-opaca.html`);
  det = await detectVisualContent(page);
  check(det.recommendedModel === 'unknown', 'un iframe aislado impide afirmar que la pregunta sea textual');
  check(det.frames.inaccessible >= 1, 'el iframe inaccesible se reporta explícitamente');
  check(det.confidence <= 0.3, 'sin evidencia suficiente la confianza no es alta', String(det.confidence));

  const injectedVersion = await page.evaluate(() => Number(/** @type {any} */ (window).__examVisionVersion || 0));
  check(injectedVersion === VISUAL_DETECT_VERSION, 'el detector inyectado declara su versión', String(injectedVersion));

  const sample = [
    '{"type":"text","part":{"text":"Es un gráfico de barras."}}',
    '{"type":"text","part":{"text":"La barra B es la más alta."}}',
  ].join('\n');
  check(
    extractText(sample) === 'Es un gráfico de barras. La barra B es la más alta.',
    'extrae solo el texto de la respuesta JSON del modelo',
  );
  check(classifyModelResponse({ status: 0, stdout: sample }).ok, 'una respuesta con part.text acredita el modelo');
  check(!classifyModelResponse({ status: 0, stdout: '' }).ok, 'una salida vacía no acredita el modelo');
  check(
    !classifyModelResponse({ status: 0, stdout: '{"type":"text","part":{}}' }).ok,
    'una salida sin part.text no acredita el modelo aunque el exit code sea 0',
  );
  check(
    !classifyModelResponse({ status: 0, stdout: '{"type":"error","error":{"message":"rate limit"}}' }).ok,
    'un error del proveedor no acredita el modelo',
  );

  const execRoot = mkdtempSync(join(tmpdir(), 'examresolve-exec-'));
  try {
    const binDir = join(execRoot, 'bin');
    const emptyDir = join(execRoot, 'vacio');
    mkdirSync(binDir);
    mkdirSync(emptyDir);
    const fake = join(binDir, 'opencode');
    writeFileSync(fake, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    check(
      findExecutable('opencode', `${emptyDir}:${binDir}`) === fake,
      'findExecutable resuelve opencode recorriendo PATH, no el CWD',
    );
    check(findExecutable('opencode', emptyDir) === null, 'findExecutable no inventa un binario ausente del PATH');
    check(resolveOpenCode({ env: { PATH: binDir, OPENCODE_BIN: emptyDir } }) === null, 'OPENCODE_BIN rechaza un directorio aunque tenga permiso de ejecución');
    check(
      resolveOpenCode({ env: { PATH: binDir } }) === fake,
      'resolveOpenCode prefiere el binario del PATH',
    );
    check(
      resolveOpenCode({ env: { PATH: emptyDir, OPENCODE_BIN: fake } }) === fake,
      'OPENCODE_BIN mantiene prioridad sobre PATH',
    );
    check(
      resolveOpenCode({ env: { PATH: emptyDir } }) === null,
      'resolveOpenCode devuelve null en vez de un nombre desnudo sin PATH ni HOME',
    );
  } finally {
    rmSync(execRoot, { recursive: true, force: true });
  }

  const logRoot = mkdtempSync(join(tmpdir(), 'examresolve-vision-log-'));
  try {
    logVision(
      {
        model: 'opencode/nemotron-3.5-super-vl-free',
        sessionID: 'ses_abc123456789',
        messageID: 'msg_abcdef123456',
        snapshot: { secret: true },
        result: 'respuesta ok ses_deadbeef123456',
        errors: '',
      },
      { root: logRoot },
    );
    const logPath = join(logRoot, 'runtime', 'vision-log.jsonl');
    const logText = readFileSync(logPath, 'utf8');
    check(!/sessionID|messageID|snapshot|secret/.test(logText), 'el registro descarta identificadores internos');
    check(!/(ses|msg|prt)_[A-Za-z0-9]{6,}/.test(logText), 'el registro redacta identificadores internos');
    const clean = sanitizeVisionEntry({ model: 'm', result: 'x', snapshot: 'no' });
    check(!('snapshot' in clean) && clean.model === 'm', 'la lista blanca de campos se aplica');

    writeFileSync(
      logPath,
      JSON.stringify({ at: new Date().toISOString(), model: 'm', sessionID: 'ses_vieja123456', result: 'ok' }) + '\n',
      { mode: 0o600 },
    );
    const scrub = scrubVisionLog(logPath, logRoot);
    const scrubbed = readFileSync(logPath, 'utf8');
    check(scrub.rewritten === 1 && !/sessionID|ses_vieja/.test(scrubbed), 'scrub retira identificadores de un log existente');
  } finally {
    rmSync(logRoot, { recursive: true, force: true });
  }

  const cacheDir = mkdtempSync(join(tmpdir(), 'examresolve-vision-cache-'));
  try {
    const key = contentHash(pngBytes);
    check(key.length === 64, 'hash de contenido SHA-256');
    putCached(key, { answer: 'B' }, { dir: cacheDir, maxEntries: 2 });
    check(getCached(key, { dir: cacheDir })?.answer === 'B', 'cache hit por contenido');
    putCached(contentHash('segundo'), { answer: 'A' }, { dir: cacheDir, maxEntries: 2 });
    putCached(contentHash('tercero'), { answer: 'C' }, { dir: cacheDir, maxEntries: 2 });
    const stats = cacheStats(cacheDir);
    check(stats.entries === 2, 'caché acotada por maxEntries', JSON.stringify(stats));
  } finally {
    rmSync(cacheDir, { recursive: true, force: true });
  }

  console.log(`Regresión visual: ${passed} OK, 0 fallos`);
} catch (err) {
  console.error('[FAIL] Regresión visual:', err?.message || err);
  process.exitCode = 1;
} finally {
  if (browser) await browser.close().catch(() => {});
  await new Promise((resolveClose) => server.close(resolveClose));
}
