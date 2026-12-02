// Inspección acotada de procesos propios antes de enviarles señales.
//
// Solo lee `/proc/<pid>/stat`, `/proc/<pid>/cmdline`, `/proc/<pid>/status` y
// `/proc/<pid>/exe` del PID indicado. Nunca lee `environ` ni datos de otros
// proyectos. `brave-session.sh` lo usa para comprobar que el PID del
// manifiesto sigue siendo el Brave de este perfil antes de cerrarlo.
import { readFileSync, readlinkSync, realpathSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const CLK_TCK = Number(process.env.CLK_TCK || 100) || 100;

/** @param {number} pid */
export function readProcessInfo(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return { exists: false, pid };
  let stat;
  let cmdline;
  try {
    stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    cmdline = readFileSync(`/proc/${pid}/cmdline`, 'utf8');
  } catch {
    return { exists: false, pid };
  }
  const close = stat.lastIndexOf(')');
  const fields = stat.slice(close + 2).trim().split(/\s+/);
  const startTicks = Number(fields[19] || 0);
  let bootMs = 0;
  try {
    const match = readFileSync('/proc/stat', 'utf8').match(/^btime\s+(\d+)/m);
    if (match) bootMs = Number(match[1]) * 1000;
  } catch {
    bootMs = 0;
  }
  let uid = -1;
  try {
    const match = readFileSync(`/proc/${pid}/status`, 'utf8').match(/^Uid:\s+(\d+)/m);
    if (match) uid = Number(match[1]);
  } catch {
    uid = -1;
  }
  let exe = '';
  try {
    exe = readlinkSync(`/proc/${pid}/exe`);
  } catch {
    exe = '';
  }
  return {
    exists: true,
    pid,
    uid,
    currentUid: typeof process.getuid === 'function' ? process.getuid() : -1,
    cmdline: cmdline.split('\0').filter(Boolean).join(' '),
    exe,
    startedAtMs: bootMs ? bootMs + (startTicks * 1000) / CLK_TCK : 0,
  };
}

/** @param {string} a @param {string} b */
function sameExecutable(a, b) {
  try {
    if (realpathSync(a) === realpathSync(b)) return true;
  } catch {
    // El lanzador puede ser un wrapper; se compara la familia de binarios.
  }
  const brave = /^brave(-browser(-stable)?)?$/i;
  return brave.test(basename(a)) && brave.test(basename(b));
}

/**
 * @param {{pid: number, profile?: string, startedAt?: string, executable?: string}} options
 */
export function verifyProcess(options) {
  const info = readProcessInfo(Number(options.pid));
  if (!info.exists) return { ok: false, reason: 'pid-missing', info };
  if (info.currentUid >= 0 && info.uid !== info.currentUid) {
    return { ok: false, reason: 'not-owned', info };
  }
  if (options.profile && !info.cmdline.includes('--user-data-dir=' + options.profile)) {
    return { ok: false, reason: 'profile-mismatch', info };
  }
  if (options.executable && info.exe && !sameExecutable(info.exe, options.executable)) {
    return { ok: false, reason: 'executable-mismatch', info };
  }
  if (options.startedAt) {
    const expected = Date.parse(options.startedAt);
    if (Number.isFinite(expected) && info.startedAtMs && Math.abs(info.startedAtMs - expected) > 180000) {
      return { ok: false, reason: 'start-time-mismatch', info };
    }
  }
  return { ok: true, reason: 'verified', info };
}

/** @param {string[]} argv */
function parseArgs(argv) {
  const out = { command: argv[0] || '', pid: 0, profile: '', startedAt: '', executable: '' };
  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--pid') out.pid = Number(argv[++i] || 0);
    else if (arg === '--profile') out.profile = argv[++i] || '';
    else if (arg === '--started-at') out.startedAt = argv[++i] || '';
    else if (arg === '--executable') out.executable = argv[++i] || '';
    else out.command = '';
  }
  return out;
}

const EXIT = { verified: 0, 'pid-missing': 3, 'not-owned': 4, 'profile-mismatch': 4, 'executable-mismatch': 4, 'start-time-mismatch': 5 };

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.command === 'inspect') {
    console.log(JSON.stringify(readProcessInfo(args.pid)));
    return;
  }
  if (args.command !== 'verify' || !args.pid) {
    console.error('Uso: node scripts/brave-proc.mjs inspect --pid N | verify --pid N --profile DIR [--started-at ISO] [--executable RUTA]');
    process.exitCode = 2;
    return;
  }
  const verdict = verifyProcess(args);
  console.log(JSON.stringify(verdict));
  process.exitCode = EXIT[verdict.reason] ?? 4;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
