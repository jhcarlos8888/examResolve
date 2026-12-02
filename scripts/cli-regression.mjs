// Regresión de la interfaz de línea de comandos: argumentos de resolve.sh,
// instrucciones adicionales, estado de sesión y validador de procesos.
// No lanza Brave ni OpenCode: son comprobaciones baratas y deterministas.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const tmp = mkdtempSync(join(tmpdir(), 'examresolve-cli-'));
const env = { ...process.env, PW_SESSION_DIR: join(tmp, 'sessions'), BRAVE_AGENT_PROFILE: join(tmp, 'profile') };
let passed = 0;
const check = (cond, msg, detail = '') => {
  assert.ok(cond, `${msg}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
  console.log('[OK]', msg);
};
const run = (script, args = []) =>
  spawnSync('bash', [join(root, 'scripts', script), ...args], { cwd: root, env, encoding: 'utf8', timeout: 30000 });
const runNode = (script, args = []) =>
  spawnSync(process.execPath, [join(root, 'scripts', script), ...args], { cwd: root, env, encoding: 'utf8', timeout: 30000 });

try {
  const help = run('resolve.sh', ['--help']);
  check(help.status === 0 && /--notes/.test(help.stdout), 'resolve.sh documenta --notes');

  const noTarget = run('resolve.sh', []);
  check(noTarget.status === 2 && /Indica una URL o --current/.test(noTarget.stderr), 'sin URL ni --current falla con código 2');

  const unknown = run('resolve.sh', ['--desconocido']);
  check(unknown.status === 2 && /Argumento desconocido/.test(unknown.stderr), 'un argumento desconocido falla con código 2');

  const missingNotes = run('resolve.sh', ['--current', '--notes']);
  check(missingNotes.status === 2 && /--notes requiere/.test(missingNotes.stderr), '--notes sin texto falla con código 2');

  const withNotes = run('resolve.sh', ['--current', '--notes', 'pausa de 2 minutos', '--print-prompt']);
  check(withNotes.status === 0, '--current --print-prompt termina con 0', withNotes.stderr?.slice(-300));
  check(withNotes.stdout.includes('pausa de 2 minutos'), 'el prompt conserva las instrucciones adicionales');
  for (const sample of [withNotes, run('resolve.sh', ['--current', '--auto', '--print-prompt'])]) {
    check(sample.status === 0 && sample.stdout.includes('vision-detect.sh --root'), 'el prompt exige detector acotado e inyección');
    check(
      sample.stdout.includes('(root) => window.__examVisionDetect(root)'),
      'el prompt prescribe el fallback con contenedor explícito',
    );
    check(
      !/__examVisionDetect\s*\(\s*\)/.test(sample.stdout),
      'el prompt rechaza cualquier llamada visual sin contenedor',
    );
    check(
      sample.stdout.includes('recommendedModel unknown') && sample.stdout.includes('status ambiguous'),
      'el prompt detiene la inferencia ante unknown o ambigüedad',
    );
    check(
      sample.stdout.includes('frames inaccesibles'),
      'el prompt ordena detenerse ante frames inaccesibles',
    );
    check(
      sample.stdout.includes('--root "<selector del contenedor de la pregunta>"'),
      'el prompt exige un selector explícito entre comillas tras --root',
    );
    check(sample.stdout.includes('detente sin adivinar'), 'el prompt prohíbe adivinar sin evidencia');
  }
  const withoutNotes = run('resolve.sh', ['--current', '--print-prompt']);
  check(withoutNotes.stdout.includes('pregúntalas al usuario'), 'sin notas el prompt pide preguntarlas');

  const auto = run('resolve.sh', ['--current', '--auto', '--print-prompt']);
  check(auto.status === 0 && /auto \(sin confirmación/.test(auto.stdout), '--auto se refleja en el prompt');
  const semiDefault = run('resolve.sh', ['--current', '--print-prompt']);
  check(/semi \(confirmar/.test(semiDefault.stdout), 'sin flag el modo por defecto es semi');

  const detectorHelp = run('vision-detect.sh', ['--help']);
  check(detectorHelp.status === 0 && /vision-detect\.mjs/.test(detectorHelp.stdout), 'vision-detect.sh expone ayuda');

  const detectorNoEndpoint = runNode('vision-detect.mjs', []);
  check(detectorNoEndpoint.status === 2 && /--endpoint/.test(detectorNoEndpoint.stderr), 'el detector exige endpoint');

  const status = run('brave-session.sh', ['status']);
  let statusJson = {};
  try { statusJson = JSON.parse(status.stdout); } catch { statusJson = {}; }
  check(status.status === 1 && statusJson.running === false, 'status sin sesión devuelve running:false');

  const badCommand = run('brave-session.sh', ['reiniciar']);
  check(badCommand.status === 2 && /Comando desconocido/.test(badCommand.stderr), 'un comando de sesión desconocido falla con código 2');

  const pauseOk = run('pause.sh', ['0']);
  check(pauseOk.status === 0, 'pause.sh acepta una pausa de 0 s sin bloquear');
  const pauseBad = run('pause.sh', ['abc']);
  check(pauseBad.status === 2 && /segundos 0-600/.test(pauseBad.stderr), 'pause.sh rechaza un argumento inválido');
  const pauseTooLong = run('pause.sh', ['601']);
  check(pauseTooLong.status === 2, 'pause.sh acota la pausa a 600 s');

  const logFile = join(tmp, 'runtime', 'vision-log.jsonl');
  const visionLog = run('vision-log.sh', [
    JSON.stringify({ model: 'm', result: 'ok', sessionID: 'ses_abc123456789' }),
    '--root', tmp,
  ]);
  let visionEntry = {};
  try { visionEntry = JSON.parse(readFileSync(logFile, 'utf8').trim().split('\n').pop() || '{}'); } catch { visionEntry = {}; }
  check(visionLog.status === 0 && !('sessionID' in visionEntry) && visionEntry.result === 'ok', 'vision-log.sh registra con lista blanca');

  const verify = runNode('brave-proc.mjs', ['verify', '--pid', String(process.pid)]);
  check(verify.status === 0, 'brave-proc valida un proceso propio', verify.stdout?.slice(-200));
  const foreignProfile = runNode('brave-proc.mjs', ['verify', '--pid', String(process.pid), '--profile', join(tmp, 'otro')]);
  check(foreignProfile.status === 4, 'brave-proc rechaza un perfil que no coincide');
  const missing = runNode('brave-proc.mjs', ['verify', '--pid', '99999999']);
  check(missing.status === 3, 'brave-proc informa de un PID inexistente');

  console.log(`Regresión de CLI: ${passed} OK, 0 fallos`);
} catch (err) {
  console.error('[FAIL] Regresión de CLI:', err?.message || err);
  process.exitCode = 1;
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
