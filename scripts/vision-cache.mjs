// Caché acotada de resultados visuales por hash de contenido.
// No guarda imágenes: solo la respuesta estructurada y sus metadatos.
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const KEY_RE = /^[a-f0-9]{64}$/;

/** @param {Buffer|string} value */
export function contentHash(value) {
  return createHash('sha256').update(value).digest('hex');
}

export function defaultCacheDir(root = ROOT) {
  return join(root, 'runtime', 'vision-cache');
}

export function defaultLogPath(root = ROOT) {
  return join(root, 'runtime', 'vision-log.jsonl');
}

/**
 * @param {string} key
 * @param {{dir?: string, maxAgeMs?: number}} [options]
 */
export function getCached(key, options = {}) {
  if (!KEY_RE.test(key)) return null;
  const dir = options.dir || defaultCacheDir();
  const file = join(dir, key + '.json');
  if (!existsSync(file)) return null;
  try {
    const record = JSON.parse(readFileSync(file, 'utf8'));
    const maxAgeMs = options.maxAgeMs ?? 24 * 60 * 60 * 1000;
    if (Date.now() - Number(record.storedAt || 0) > maxAgeMs) {
      unlinkSync(file);
      return null;
    }
    return record.value ?? null;
  } catch {
    return null;
  }
}

/**
 * @param {string} key
 * @param {unknown} value
 * @param {{dir?: string, maxEntries?: number}} [options]
 */
export function putCached(key, value, options = {}) {
  if (!KEY_RE.test(key)) throw new Error('cache key inválida (se esperaba SHA-256 hex)');
  const dir = options.dir || defaultCacheDir();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, key + '.json');
  writeFileSync(file, JSON.stringify({ key, storedAt: Date.now(), value }), { mode: 0o600 });
  evict(dir, options.maxEntries ?? 32);
  return file;
}

/** @param {string} dir @param {number} maxEntries */
export function evict(dir, maxEntries) {
  if (!existsSync(dir)) return [];
  const files = readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .map((name) => ({ name, file: join(dir, name), mtime: statSync(join(dir, name)).mtimeMs }))
    .sort((a, b) => a.mtime - b.mtime);
  const removed = [];
  while (files.length > maxEntries) {
    const item = files.shift();
    if (!item) break;
    try {
      unlinkSync(item.file);
      removed.push(item.name);
    } catch {
      // La evicción es best-effort; el siguiente put lo reintenta.
    }
  }
  return removed;
}

/** @param {string} dir */
export function cacheStats(dir) {
  if (!existsSync(dir)) return { entries: 0, bytes: 0 };
  const files = readdirSync(dir).filter((name) => name.endsWith('.json'));
  const bytes = files.reduce((total, name) => total + statSync(join(dir, name)).size, 0);
  return { entries: files.length, bytes };
}

/**
 * Campos admitidos en `runtime/vision-log.jsonl`. Es una lista blanca: las
 * claves internas del proveedor (`sessionID`, `messageID`, `snapshot`, ...)
 * se descartan aunque el punto de llamada las pase por error.
 */
export const LOG_ALLOWED_KEYS = [
  'model', 'reason', 'images', 'image', 'durationMs', 'result', 'errors',
  'tokens', 'recommendedModel', 'confidence', 'question', 'questionIndex',
  'url', 'source', 'frame', 'status',
];

const SENSITIVE_TOKEN = /\b(?:ses|msg|prt)_[A-Za-z0-9]{6,}\b/g;
const SENSITIVE_FIELD = /((?:session|message|snapshot|token|authorization|cookie)[A-Za-z0-9_]*\s*[:=]\s*)("[^"]*"|\{[^{}]*\}|\[[^\[\]]*\]|[^,}\s]+)/gi;
const SENSITIVE_NAME = /\b(sessionID|sessionId|messageID|messageId|snapshot|accessToken|refreshToken|authorization|cookie)\b/g;

/** @param {unknown} value */
export function redactSensitive(value) {
  return String(value)
    .replace(SENSITIVE_TOKEN, '[redactado]')
    .replace(SENSITIVE_FIELD, '$1"[redactado]"')
    .replace(SENSITIVE_NAME, 'campo')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 1200);
}

/**
 * Deja solo campos permitidos y redacta identificadores de sesión.
 * @param {Record<string, unknown>} entry
 * @param {{root?: string}} [options]
 */
export function sanitizeVisionEntry(entry, options = {}) {
  const clean = {};
  const root = options.root || ROOT;
  for (const key of Object.keys(entry || {})) {
    if (!LOG_ALLOWED_KEYS.includes(key)) continue;
    const value = entry[key];
    if (key === 'image' && typeof value === 'string' && value) {
      // Las rutas se relativizan antes de normalizar espacios para no
      // romper nombres de directorio con espacios.
      const absolute = resolve(value);
      const relPath = relative(root, absolute);
      clean.image = relPath.startsWith('..') ? basename(absolute) : relPath;
    } else if (typeof value === 'number' || typeof value === 'boolean' || value === null) {
      clean[key] = value;
    } else if (typeof value === 'string') {
      clean[key] = redactSensitive(value);
    } else {
      clean[key] = redactSensitive(JSON.stringify(value));
    }
  }
  return clean;
}

/**
 * Registra una decisión visual sin imágenes ni credenciales.
 * @param {Record<string, unknown>} entry
 * @param {{root?: string}} [options]
 */
export function logVision(entry, options = {}) {
  const root = options.root || ROOT;
  const path = defaultLogPath(root);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const clean = sanitizeVisionEntry(entry, { root });
  appendFileSync(path, JSON.stringify({ at: new Date().toISOString(), ...clean }) + '\n', { mode: 0o600 });
  return path;
}

/**
 * Reescribe un log existente aplicando la lista blanca. Se usa una sola vez
 * para retirar identificadores que versiones anteriores pudieran haber
 * guardado; no borra entradas, solo elimina claves sensibles.
 * @param {string} [file]
 * @param {string} [root]
 */
export function scrubVisionLog(file = defaultLogPath(), root = ROOT) {
  if (!existsSync(file)) return { entries: 0, rewritten: 0 };
  const lines = readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean);
  const output = [];
  let rewritten = 0;
  for (const line of lines) {
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    const clean = sanitizeVisionEntry(parsed, { root });
    const next = JSON.stringify({ at: typeof parsed.at === 'string' ? parsed.at : new Date().toISOString(), ...clean });
    if (next !== JSON.stringify({ at: parsed.at, ...parsed })) rewritten += 1;
    output.push(next);
  }
  writeFileSync(file, output.join('\n') + (output.length ? '\n' : ''), { mode: 0o600 });
  return { entries: output.length, rewritten };
}

function parseFlag(args, name, fallback) {
  const index = args.indexOf(name);
  if (index < 0 || !args[index + 1]) return fallback;
  return args[index + 1];
}

function main() {
  const [, , command, ...args] = process.argv;
  const dir = resolve(parseFlag(args, '--dir', defaultCacheDir()));
  if (command === 'stats') {
    console.log(JSON.stringify(cacheStats(dir)));
    return;
  }
  if (command === 'get') {
    const key = args[0];
    const value = getCached(key, { dir });
    if (value === null) {
      console.error('cache miss');
      process.exit(1);
    }
    console.log(JSON.stringify(value));
    return;
  }
  if (command === 'put') {
    const key = args[0];
    const value = JSON.parse(args[1] || 'null');
    const file = putCached(key, value, { dir, maxEntries: Number(parseFlag(args, '--max', '32')) });
    console.log(file);
    return;
  }
  if (command === 'log') {
    const entry = JSON.parse(args[0] || '{}');
    console.log(logVision(entry, { root: resolve(parseFlag(args, '--root', ROOT)) }));
    return;
  }
  if (command === 'scrub') {
    const root = resolve(parseFlag(args, '--root', ROOT));
    const file = resolve(parseFlag(args, '--file', defaultLogPath(root)));
    console.log(JSON.stringify(scrubVisionLog(file, root)));
    return;
  }
  console.error('Uso: node scripts/vision-cache.mjs stats|get <key>|put <key> <json>|log <json>|scrub [--dir RUTA] [--max N] [--file RUTA] [--root RUTA]');
  process.exit(2);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
