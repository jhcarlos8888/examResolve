// Descubrimiento único del binario Brave para scripts Node.
// Mantiene la misma lista de candidatos que scripts/brave-session.sh.
import { existsSync } from 'node:fs';
import { join } from 'node:path';

/** Busca en PATH los mismos nombres que scripts/brave-session.sh. */
function fromPath(name) {
  for (const dir of String(process.env.PATH || '').split(':')) {
    if (!dir) continue;
    const candidate = join(dir, name);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/** @returns {string | null} */
export function findBrave() {
  const candidates = [
    process.env.BRAVE_EXECUTABLE,
    fromPath('brave-browser-stable'),
    fromPath('brave-browser'),
    '/usr/bin/brave-browser-stable',
    '/usr/bin/brave-browser',
    '/opt/brave.com/brave/brave-browser',
  ];
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) return candidate;
  }
  return null;
}

/** @returns {string} */
export function requireBrave() {
  const brave = findBrave();
  if (!brave) {
    console.error('[ERROR] No encontré Brave. Define BRAVE_EXECUTABLE.');
    process.exit(1);
  }
  return brave;
}
