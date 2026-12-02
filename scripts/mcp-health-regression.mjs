import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const tmp = mkdtempSync(join(tmpdir(), 'mcp-health-test-'));
const fake = join(tmp, 'opencode');
const trace = join(tmp, 'calls.json');
writeFileSync(fake, '#!' + process.execPath + '\n' + `
const fs = require('node:fs');
const [api, method, path] = process.argv.slice(2);
const url = new URL(path, 'http://localhost');
const calls = JSON.parse(fs.readFileSync(process.env.TRACE, 'utf8'));
calls.push([method, url.pathname, url.searchParams.get('location[directory]')]);
fs.writeFileSync(process.env.TRACE, JSON.stringify(calls));
if (api !== 'api' || url.searchParams.get('location[directory]') !== process.cwd()) process.exit(5);
if (method === 'POST') {
  if (url.pathname !== '/api/experimental/mcp/playwright/connect') process.exit(6);
  process.exit(0);
}
if (url.pathname !== '/api/mcp') process.exit(7);
const count = calls.filter(x => x[0] === 'POST').length;
let status = process.env.INITIAL;
if (count && process.env.RECOVER === 'yes') status = 'connected';
console.log(JSON.stringify({
  location: { directory: process.env.WRONG === 'yes' ? '/other' : process.cwd() },
  data: [{name:'playwright', status:{status, error: status === 'failed' ? 'test disconnect' : undefined}}]
}));
`, { mode: 0o700 });
let passed = 0;
function check(label, initial, mode, expectedExit, expectedPosts, recover = 'no', wrong = 'no') {
  writeFileSync(trace, '[]');
  const result = spawnSync(process.execPath, [join(root, 'scripts/mcp-health.mjs'), mode], {
    cwd: tmp, encoding: 'utf8', timeout: 15000,
    env: { ...process.env, OPENCODE_BIN: fake, TRACE: trace, INITIAL: initial, RECOVER: recover, WRONG: wrong },
  });
  assert.equal(result.status, expectedExit, label + ': ' + result.stderr);
  const calls = JSON.parse(readFileSync(trace, 'utf8'));
  assert.equal(calls.filter(x => x[0] === 'POST').length, expectedPosts, label);
  assert.ok(calls.every(x => x[2] === root), 'cada consulta pertenece al proyecto');
  assert.ok(calls.every(x => ['/api/mcp','/api/experimental/mcp/playwright/connect'].includes(x[1])), 'sin reinicios ni otros MCP');
  console.log('[OK]', label);
  passed++;
}
try {
  check('conectado: no reinicia', 'connected', 'recover', 0, 0);
  check('fallido: reconecta y verifica', 'failed', 'recover', 0, 1, 'yes');
  check('fallo persistente: máximo dos intentos', 'failed', 'recover', 1, 2);
  check('status: solo lectura', 'failed', 'status', 1, 0);
  check('deshabilitado: respeta decisión', 'disabled', 'recover', 1, 0);
  check('ubicación incorrecta: no modifica', 'failed', 'recover', 1, 0, 'yes', 'yes');
  console.log('Regresión recuperación MCP: ' + passed + ' OK, 0 fallos');
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
