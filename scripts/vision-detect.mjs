// Driver Node de la detección visual. La lógica vive una sola vez en
// scripts/vision-detect-page.js (también cargada por Playwright MCP).
//
// Además de la API para pruebas, expone un CLI que conecta por CDP a la
// sesión Brave ya abierta. Así `--current` funciona aunque la pestaña se
// hubiera cargado antes de arrancar el MCP: el script se inyecta antes de
// invocarlo, en la pestaña y en sus iframes same-origin.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';

export const VISUAL_PAGE_SCRIPT = readFileSync(
  fileURLToPath(new URL('./vision-detect-page.js', import.meta.url)),
  'utf8',
);

export const VISUAL_DETECT_VERSION = 3;

/** @param {string} a @param {string} b */
function sameOrigin(a, b) {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
}

/**
 * Inyecta (o actualiza) el detector en un frame. El propio script es
 * idempotente por versión, así que una pestaña precargada se autocura.
 * @param {import('playwright-core').Frame} frame
 */
export async function ensureVisualPageScript(frame) {
  await frame.evaluate(VISUAL_PAGE_SCRIPT);
  return frame.evaluate(() => Number(/** @type {any} */ (window).__examVisionVersion || 0));
}

/** @param {import('playwright-core').Frame} frame @param {string|null} root */
async function runInFrame(frame, root) {
  await ensureVisualPageScript(frame);
  return frame.evaluate((arg) => {
    const api = /** @type {any} */ (window).__examVisionDetect;
    if (typeof api !== 'function') throw new Error('window.__examVisionDetect no está disponible');
    return api(arg === null ? undefined : arg);
  }, root ?? null);
}

/**
 * Ejecuta el inventario visual en una página de Playwright.
 * Recorre la página principal (que ya desciende a iframes same-origin por
 * contentDocument) y agrega los frames same-origin no cubiertos. Los frames
 * cross-origin se reportan como inaccesibles; no se intenta evadirlos.
 * @param {import('playwright-core').Page} page
 * @param {{root?: string|null}} [options]
 * @returns {Promise<any>}
 */
export async function detectVisualContent(page, options = {}) {
  const root = options.root ?? null;
  const main = page.mainFrame();
  const pageUrl = page.url();
  const frames = page.frames();
  const sameOriginFrames = frames.filter((frame) => frame === main || sameOrigin(frame.url(), pageUrl));

  // Autocuración: una pestaña abierta antes del MCP no tenía el init-script.
  await Promise.allSettled(sameOriginFrames.map((frame) => ensureVisualPageScript(frame)));

  const base = await runInFrame(main, root);
  const extra = [];
  const inaccessible = [...((base.frames && base.frames.details) || [])];

  const inspectedUrls = new Set(((base.frames && base.frames.urls) || []).map(String));
  if (!root) {
    for (const frame of frames) {
      if (frame === main) continue;
      const url = frame.url();
      if (!url || url === 'about:blank') continue;
      if (inspectedUrls.has(url)) continue;
      if (!sameOrigin(url, pageUrl)) {
        inaccessible.push({ label: 'page.frame', src: url, reason: 'frame cross-origin: no inspeccionado' });
        continue;
      }
      try {
        extra.push(await runInFrame(frame, null));
      } catch (err) {
        inaccessible.push({ label: 'page.frame', src: url, reason: 'frame no inspeccionable: ' + (err && err.message ? err.message : String(err)) });
      }
    }
  }

  if (extra.length === 0) {
    base.frames = noDuplicates(base.frames, inaccessible);
    if (inaccessible.length > 0 && !base.hasRelevantVisual && base.status === 'ok') {
      base.status = 'unknown';
      base.recommendedModel = 'unknown';
      base.confidence = 0.2;
      base.reasons.push('hay frames no inspeccionados: no se puede afirmar que la pregunta sea textual');
    }
    return base;
  }

  return mergeResults(base, extra, inaccessible);
}

/** @param {any} frames @param {any[]} inaccessible */
function noDuplicates(frames, inaccessible) {
  const details = [];
  const seen = new Set();
  for (const item of inaccessible) {
    const key = String(item.label) + '|' + String(item.src);
    if (seen.has(key)) continue;
    seen.add(key);
    details.push(item);
  }
  return { ...(frames || {}), inaccessible: details.length, details };
}

/** @param {any} base @param {any[]} extra @param {any[]} inaccessible */
function mergeResults(base, extra, inaccessible) {
  const all = [base, ...extra];
  const visual = all.filter((r) => r && r.hasRelevantVisual);
  const merged = { ...base };
  merged.relevant = all.flatMap((r) => (r && r.relevant) || []);
  merged.decorative = all.flatMap((r) => (r && r.decorative) || []);
  merged.dynamicSources = all.flatMap((r) => (r && r.dynamicSources) || []);
  merged.reasons = Array.from(new Set(all.flatMap((r) => (r && r.reasons) || [])));
  merged.counts = { ...(base.counts || {}) };
  for (const r of extra) {
    for (const [key, value] of Object.entries((r && r.counts) || {})) {
      merged.counts[key] = Number(merged.counts[key] || 0) + Number(value || 0);
    }
  }
  merged.categories = Array.from(new Set(merged.relevant.map((c) => c.category)));
  merged.hasRelevantVisual = visual.length > 0;
  merged.frames = noDuplicates(base.frames, inaccessible);
  if (all.some((r) => r && r.status === 'ambiguous')) {
    // Si alguna vista no se pudo acotar, no se atribuyen sus visuales.
    merged.status = 'ambiguous';
    merged.recommendedModel = 'unknown';
    merged.confidence = 0;
    return merged;
  }
  if (merged.hasRelevantVisual) {
    merged.status = 'ok';
    merged.recommendedModel = 'visual';
    const confidences = merged.relevant.map((c) => c.confidence);
    merged.confidence = Math.round((confidences.reduce((a, b) => a + b, 0) / confidences.length) * 100) / 100;
    if (merged.frames.inaccessible > 0) merged.confidence = Math.min(merged.confidence, 0.8);
    return merged;
  }
  if (merged.frames.inaccessible > 0 || all.some((r) => r && r.status === 'unknown')) {
    merged.status = 'unknown';
    merged.recommendedModel = 'unknown';
    merged.confidence = 0.2;
    return merged;
  }
  merged.status = 'ok';
  merged.recommendedModel = 'textual';
  merged.confidence = Math.min(...all.map((r) => Number(r && r.confidence) || 0.7));
  return merged;
}

/** Devuelve el fragmento exacto que el agente puede pasar a browser_evaluate. */
export function visualInventoryFunctionSource() {
  return '(root) => window.__examVisionDetect(root)';
}

/** @param {string[]} argv */
function parseArgs(argv) {
  const out = { endpoint: '', url: '', root: null, ensureOnly: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') out.help = true;
    else if (arg === '--ensure-only') out.ensureOnly = true;
    else if (arg === '--endpoint') out.endpoint = argv[++i] || '';
    else if (arg === '--url') out.url = argv[++i] || '';
    else if (arg === '--root') out.root = argv[++i] || '';
    else throw new Error('Argumento desconocido: ' + arg);
  }
  return out;
}

function pickPage(browser, filter) {
  const pages = browser.contexts().flatMap((context) => context.pages()).filter((page) => !page.url().startsWith('devtools://'));
  if (filter) {
    const match = pages.find((page) => page.url().includes(filter));
    if (match) return match;
  }
  return pages[pages.length - 1] || null;
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error('[ERROR]', err && err.message ? err.message : err);
    console.error('Uso: node scripts/vision-detect.mjs --endpoint http://127.0.0.1:PORT [--url filtro] [--root selector] [--ensure-only]');
    process.exitCode = 2;
    return;
  }
  if (args.help) {
    console.log('Uso: node scripts/vision-detect.mjs --endpoint http://127.0.0.1:PORT [--url filtro] [--root selector] [--ensure-only]');
    return;
  }
  if (!args.endpoint) {
    console.error('[ERROR] Falta --endpoint (o usa ./scripts/vision-detect.sh).');
    process.exitCode = 2;
    return;
  }
  let browser;
  try {
    browser = await chromium.connectOverCDP(args.endpoint, { timeout: 10000 });
    const page = pickPage(browser, args.url);
    if (!page) throw new Error('no hay pestañas abiertas en la sesión Brave');
    if (args.ensureOnly) {
      const frames = page.frames().filter((frame) => sameOrigin(frame.url(), page.url()) || frame === page.mainFrame());
      const versions = await Promise.allSettled(frames.map((frame) => ensureVisualPageScript(frame)));
      console.log(JSON.stringify({ url: page.url(), injected: versions.filter((v) => v.status === 'fulfilled').length, failed: versions.filter((v) => v.status === 'rejected').length }));
      return;
    }
    const result = await detectVisualContent(page, { root: args.root });
    console.log(JSON.stringify(result, null, 2));
  } catch (err) {
    console.error('[ERROR] detección visual:', err && err.message ? err.message : err);
    process.exitCode = 1;
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
