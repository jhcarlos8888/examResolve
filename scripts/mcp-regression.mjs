// Prueba E2E del MCP real (JSON-RPC stdio) conectado por CDP a una sesión
// Brave independiente. Al matar el MCP, el navegador debe seguir vivo.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { serveDir } from './test-server.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const tmp = mkdtempSync(join(tmpdir(), 'examresolve-mcp-'));
const profile = join(tmp, 'profile');
const output = join(tmp, 'output');
const sessions = join(tmp, 'sessions');
const manifest = join(sessions, 'current.json');
// Con DISPLAY se prueba el modo visible real (el mismo que usa el usuario);
// sin entorno gráfico se declara background en el propio resultado.
const mode = process.env.PW_BROWSER_MODE || (process.env.DISPLAY ? 'visible' : 'background');
const env = {
  ...process.env,
  PW_BROWSER_MODE: mode,
  BRAVE_AGENT_PROFILE: profile,
  PLAYWRIGHT_OUTPUT_DIR: output,
  PW_SESSION_DIR: sessions,
  PW_MCP_CONFIG: join(root, 'scripts', 'playwright-mcp.config.json'),
};
let proc;
const pending = new Map();
let counter = 0;
let ok = 0;
const pass = (claim, description, detail = '') => {
  assert.ok(claim, `${description}${detail ? ` — ${detail}` : ''}`);
  console.log('[OK]', description);
  ok += 1;
};
async function call(method, params = {}, timeout = 45000) {
  const id = ++counter;
  return new Promise((resolveCall, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(method + ' timeout'));
    }, timeout);
    pending.set(id, { resolve: resolveCall, reject, timer });
    proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
}
function rpcInit(child) {
  const lines = createInterface({ input: child.stdout });
  lines.on('line', (line) => {
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (msg.id === undefined || !pending.has(msg.id)) return;
    const entry = pending.get(msg.id);
    pending.delete(msg.id);
    clearTimeout(entry.timer);
    if (msg.error) entry.reject(new Error(JSON.stringify(msg.error)));
    else entry.resolve(msg.result);
  });
}
function listText(result) {
  return (result?.content || []).map((x) => (x.type === 'text' ? x.text : '')).join(' ');
}
const alive = (pid) => {
  try { process.kill(pid, 0); return true; } catch { return false; }
};
const cdpOk = async (endpoint) => {
  try {
    const res = await fetch(endpoint + '/json/version', { signal: AbortSignal.timeout(1500) });
    return res.ok;
  } catch {
    return false;
  }
};

const { server, port } = await serveDir(join(root, 'simulators'));
try {
  const started = spawnSync('bash', [join(root, 'scripts', 'brave-session.sh'), 'start'], {
    cwd: root, env, encoding: 'utf8', timeout: 30000,
  });
  pass(started.status === 0, 'sesión Brave independiente iniciada', started.stderr?.slice(-400));
  const session = JSON.parse(readFileSync(manifest, 'utf8'));
  pass(session.mode === mode, `la sesión Brave se abre en modo ${mode}`, String(session.mode));

  proc = spawn('bash', ['./scripts/playwright-mcp-brave.sh'], {
    cwd: root,
    env,
    detached: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  rpcInit(proc);
  let errors = '';
  proc.stderr.on('data', (x) => { errors += x.toString(); });
  proc.once('error', (e) => {
    for (const x of pending.values()) { clearTimeout(x.timer); x.reject(e); }
    pending.clear();
  });
  proc.once('exit', (c) => {
    for (const x of pending.values()) { clearTimeout(x.timer); x.reject(new Error('MCP salió (' + c + '): ' + errors.slice(-1500))); }
    pending.clear();
  });

  const hi = await call('initialize', {
    protocolVersion: '2025-03-26',
    capabilities: {},
    clientInfo: { name: 'examresolve-mcp-regression', version: '1.0.0' },
  });
  pass(Boolean(hi?.serverInfo), 'Playwright MCP negocia protocolo');
  proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  const tools = await call('tools/list');
  const names = tools?.tools?.map((x) => x.name) || [];
  pass(names.includes('browser_navigate') && names.includes('browser_snapshot'), 'MCP registra navegar y snapshot');

  const open = await call('tools/call', {
    name: 'browser_navigate',
    arguments: { url: `http://127.0.0.1:${port}/index.html` },
  });
  pass(!open?.isError && /Simulador técnico/.test(listText(open)), 'MCP navega al simulador local');
  const snap = await call('tools/call', { name: 'browser_snapshot', arguments: {} });
  pass(!snap?.isError && /Pregunta 1 de 5/.test(listText(snap)), 'MCP lee la primera pregunta en Brave');
  const dom = await call('tools/call', {
    name: 'browser_evaluate',
    arguments: { function: '() => document.body.innerText.slice(0, 400)' },
  });
  pass(!dom?.isError && /Pregunta 1 de 5/.test(listText(dom)), 'MCP puede examinar texto real del DOM');

  const vision = await call('tools/call', {
    name: 'browser_evaluate',
    arguments: { function: '() => window.__examVisionDetect()' },
  });
  const visionText = listText(vision);
  pass(
    !vision?.isError && /"recommendedModel"/.test(visionText) && /"textual"/.test(visionText),
    'el init-script de detección visual está disponible en documentos nuevos',
    visionText.slice(0, 300),
  );

  const shot = await call('tools/call', { name: 'browser_take_screenshot', arguments: {} });
  pass(
    !shot?.isError && shot?.content?.some((x) => x.type === 'image' || /screenshot|\.png/i.test(x.text || '')),
    'MCP captura imágenes para el subagente visual',
    listText(shot).slice(0, 300),
  );

  pass(alive(session.pid), 'Brave sigue vivo mientras el MCP está conectado', String(session.pid));

  if (proc.pid) {
    try { process.kill(-proc.pid, 'SIGTERM'); } catch { proc.kill('SIGTERM'); }
  }
  await new Promise((r) => setTimeout(r, 1200));
  pass(alive(session.pid), 'Brave sigue vivo después de matar el MCP', String(session.pid));
  pass(await cdpOk(session.endpoint), 'CDP sigue disponible después de matar el MCP', session.endpoint);

  const stopped = spawnSync('bash', [join(root, 'scripts', 'brave-session.sh'), 'stop'], {
    cwd: root, env, encoding: 'utf8', timeout: 30000,
  });
  pass(stopped.status === 0 && !existsSync(manifest), 'stop cierra la sesión y limpia el manifiesto');

  console.log('Regresión MCP: ' + ok + ' OK, 0 fallos');
} catch (e) {
  console.error('[FAIL] Regresión MCP:', e.message);
  process.exitCode = 1;
} finally {
  for (const x of pending.values()) { clearTimeout(x.timer); x.reject(new Error('MCP detenido')); }
  pending.clear();
  if (proc?.pid) {
    try { process.kill(-proc.pid, 'SIGTERM'); } catch { proc.kill('SIGTERM'); }
  }
  spawnSync('bash', [join(root, 'scripts', 'brave-session.sh'), 'stop'], { cwd: root, env, encoding: 'utf8' });
  await new Promise((resolveClose) => server.close(resolveClose));
  await new Promise((r) => setTimeout(r, 400));
  rmSync(tmp, { recursive: true, force: true });
}
