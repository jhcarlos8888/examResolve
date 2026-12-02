// Health and bounded recovery of the project's Playwright MCP via OpenCode v2.
// Never reload the shared service or stop Brave.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const homeBin = join(homedir(), '.opencode', 'bin', 'opencode');
const cli = process.env.OPENCODE_BIN || (existsSync(homeBin) ? homeBin : 'opencode');
const query = new URLSearchParams({ 'location[directory]': root }).toString();
const mode = process.argv[2] || 'recover';
const path = '/api/mcp?' + query;
function api(method, endpoint) {
  const result = spawnSync(cli, ['api', method, endpoint], {
    cwd: root, encoding: 'utf8', timeout: 70000, maxBuffer: 1024 * 1024,
  });
  if (result.error || result.status !== 0) {
    throw new Error('OpenCode API: ' + (result.error?.message || result.stderr?.trim() || 'exit ' + result.status));
  }
  return result.stdout;
}
function status() {
  const value = JSON.parse(api('GET', path));
  if (value.location?.directory !== root || !Array.isArray(value.data)) {
    throw new Error('Respuesta de OpenCode sin ubicación verificada');
  }
  const server = value.data.find(x => x.name === 'playwright');
  if (!server) throw new Error('Playwright no está configurado en esta ubicación');
  if (!server.status?.status) throw new Error('Estado MCP no reconocido');
  return server.status;
}
try {
  if (!['status', 'recover'].includes(mode) || process.argv.length > 3) {
    throw new Error('Uso: node scripts/mcp-health.mjs [status|recover]');
  }
  let current = status();
  if (current.status === 'connected') {
    console.log('[MCP] Playwright conectado');
  } else if (mode === 'status') {
    console.error('[MCP] Playwright: ' + current.status + (current.error ? ' — ' + current.error : ''));
    process.exitCode = 1;
  } else {
    // Do not override an explicitly disabled server or an unknown state.
    if (current.status !== 'failed') throw new Error('No se reconecta automáticamente un MCP en estado ' + current.status);
    for (let attempt = 1; attempt <= 2; attempt++) {
      console.error('[MCP] Reconexión localizada ' + attempt + '/2');
      try {
        api('POST', '/api/experimental/mcp/playwright/connect?' + query);
      } catch (err) {
        console.error('[MCP] ' + err.message);
      }
      current = status();
      if (current.status === 'connected') break;
      if (current.status !== 'failed') break;
      if (attempt < 2) await delay(1000);
    }
    if (current.status !== 'connected') throw new Error('No se recuperó Playwright: ' + current.status + (current.error ? ' — ' + current.error : ''));
    console.log('[MCP] Playwright conectado nuevamente; Brave no se ha reiniciado');
  }
} catch (err) {
  console.error('[MCP] ' + err.message);
  process.exitCode = 1;
}
