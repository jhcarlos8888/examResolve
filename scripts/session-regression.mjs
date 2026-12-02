// Regresión del ciclo de vida: sesión Brave independiente del MCP.
// Verifica ventana visible, persistencia tras matar el MCP, foco ajeno y cierre selectivo.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { chromium } from 'playwright-core';
import { requireBrave } from './brave-path.mjs';
import { serveDir } from './test-server.mjs';
import { VISUAL_DETECT_VERSION } from './vision-detect.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const script = join(root, 'scripts', 'brave-session.sh');
const wrapper = join(root, 'scripts', 'playwright-mcp-brave.sh');
const tmp = mkdtempSync(join(tmpdir(), 'examresolve-session-'));
const profile = join(tmp, 'profile');
const output = join(tmp, 'output');
const sessions = join(tmp, 'sessions');
const manifest = join(sessions, 'current.json');
const mode = process.env.PW_BROWSER_MODE || (process.env.DISPLAY ? 'visible' : 'background');
const env = {
  ...process.env,
  PW_BROWSER_MODE: mode,
  BRAVE_AGENT_PROFILE: profile,
  PLAYWRIGHT_OUTPUT_DIR: output,
  PW_SESSION_DIR: sessions,
};

let passed = 0;
const check = (cond, msg, detail = '') => {
  assert.ok(cond, `${msg}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
  console.log('[OK]', msg);
};
const runSession = (command) =>
  spawnSync('bash', [script, command], { cwd: root, env, encoding: 'utf8', timeout: 30000 });
const readManifest = () => JSON.parse(readFileSync(manifest, 'utf8'));
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const cdpOk = async (endpoint) => {
  try {
    const res = await fetch(endpoint + '/json/version', { signal: AbortSignal.timeout(1500) });
    return res.ok;
  } catch {
    return false;
  }
};
const xpropAvailable = spawnSync('xprop', ['-root', '_NET_ACTIVE_WINDOW'], { encoding: 'utf8' }).status === 0;
const xwininfoAvailable = spawnSync('xwininfo', ['-root'], { encoding: 'utf8' }).status === 0;
const xmessageAvailable = spawnSync('bash', ['-c', 'command -v xmessage'], { encoding: 'utf8' }).status === 0;
const activeWindow = () =>
  (spawnSync('xprop', ['-root', '_NET_ACTIVE_WINDOW'], { encoding: 'utf8' }).stdout || '').trim();
const tree = () => (spawnSync('xwininfo', ['-root', '-tree'], { encoding: 'utf8' }).stdout || '');
const windowIdOf = (content) => {
  const line = String(content).split('\n').find((row) => /Simulador visual autorizado/.test(row));
  const match = line && line.match(/(0x[0-9a-f]+)/i);
  return match ? match[1].toLowerCase() : '';
};
const activeWindowId = () => {
  const match = activeWindow().match(/(0x[0-9a-f]+)/i);
  return match ? match[1].toLowerCase() : '';
};
const isWayland = Boolean(process.env.WAYLAND_DISPLAY) || /wayland/i.test(process.env.XDG_SESSION_TYPE || '');

async function windowInfo(page) {
  const cdp = await page.context().newCDPSession(page);
  const info = await cdp.send('Browser.getWindowForTarget');
  const bounds = await cdp.send('Browser.getWindowBounds', { windowId: info.windowId });
  return { ...info, ...bounds };
}

const { server, base } = await serveDir(join(root, 'simulators'));
let xmessage;
let mcp;
let browser;
try {
  const promptWithNotes = spawnSync(
    'bash',
    [join(root, 'scripts', 'resolve.sh'), '--current', '--notes', 'pausa de 2 minutos', '--print-prompt'],
    { cwd: root, env, encoding: 'utf8', timeout: 30000 },
  );
  check(
    promptWithNotes.status === 0 && promptWithNotes.stdout.includes('pausa de 2 minutos'),
    'resolve.sh conserva --notes en el prompt',
    promptWithNotes.stderr?.slice(-300),
  );
  const promptWithoutNotes = spawnSync(
    'bash',
    [join(root, 'scripts', 'resolve.sh'), '--current', '--print-prompt'],
    { cwd: root, env, encoding: 'utf8', timeout: 30000 },
  );
  check(
    promptWithoutNotes.status === 0 && promptWithoutNotes.stdout.includes('pregúntalas al usuario'),
    'sin --notes el prompt exige preguntar instrucciones adicionales',
  );

  const started = runSession('start');
  check(started.status === 0, 'brave-session.sh start termina con 0', started.stderr?.slice(-400));
  check(existsSync(manifest), 'manifiesto runtime/sessions/current.json escrito');
  const session = readManifest();
  check(alive(session.pid), 'PID de Brave vivo', String(session.pid));
  check(await cdpOk(session.endpoint), 'CDP responde en loopback', session.endpoint);
  check(session.profile === profile, 'usa el perfil aislado de la prueba');
  check((statSync(profile).mode & 0o777) === 0o700, 'el perfil Brave restringe permisos a 700', (statSync(profile).mode & 0o777).toString(8));
  const statusOut = runSession('status');
  let statusJson = {};
  try { statusJson = JSON.parse(statusOut.stdout); } catch { statusJson = {}; }
  check(statusJson.verified === true, 'status verifica identidad, perfil y hora de inicio del proceso');
  check(mode === 'visible' ? !String(session.endpoint).includes('0.0.0.0') : true, 'CDP no se publica en todas las interfaces');

  browser = await chromium.connectOverCDP(session.endpoint, { timeout: 5000 });
  const context = browser.contexts()[0];
  const page = context.pages()[0] || (await context.newPage());
  await page.goto(`${base}/visual-examen.html`);
  check((await page.title()) === 'Simulador visual autorizado', 'la URL del simulador carga en la sesión');

  // Pestaña abierta ANTES de cualquier init-script: el detector debe
  // inyectarse al invocarlo (caso --current).
  check(
    (await page.evaluate(() => typeof (/** @type {any} */ (window).__examVisionDetect))) === 'undefined',
    'la pestaña precargada no tiene el detector todavía',
  );
  const detector = spawnSync(
    'bash',
    [join(root, 'scripts', 'vision-detect.sh'), '--url', 'visual-examen', '--root', '.question.active'],
    { cwd: root, env, encoding: 'utf8', timeout: 60000 },
  );
  let detectorJson = {};
  try { detectorJson = JSON.parse(detector.stdout); } catch { detectorJson = {}; }
  check(
    detector.status === 0 && detectorJson.version === VISUAL_DETECT_VERSION && detectorJson.recommendedModel === 'textual',
    'vision-detect.sh inyecta el detector en una pestaña ya abierta (--current)',
    (detector.stderr || detector.stdout || '').slice(-300),
  );
  check(
    (await page.evaluate(() => typeof (/** @type {any} */ (window).__examVisionDetect))) === 'function',
    'la página precargada queda con el detector disponible tras la inyección',
  );

  if (mode === 'visible') {
    const win = await windowInfo(page);
    check(
      win.bounds?.windowState === 'normal' && win.bounds?.width > 0,
      'CDP confirma una ventana visible normal',
      JSON.stringify(win.bounds),
    );
    if (isWayland) {
      console.log('[INFO] Sesión Wayland: la ventana se verifica por CDP; xwininfo solo vería XWayland.');
    } else if (xwininfoAvailable) {
      const windows = tree();
      check(
        windows.includes('Simulador visual autorizado') || windows.includes('Brave'),
        'hay una ventana Brave visible con la página',
        windows.slice(0, 300),
      );
    }

    // Otra aplicación toma el foco; la automatización CDP debe seguir funcionando.
    // Solo se afirma independencia de foco si se demuestra que OTRA ventana
    // está activa. En Wayland (o si xmessage no arranca) se declara la
    // limitación en lugar de dar un falso positivo.
    if (!isWayland && xmessageAvailable) {
      let xmessageError = '';
      xmessage = spawn('xmessage', ['-title', 'Otra aplicación', '-buttons', 'OK:0', 'Trabajando en otra ventana'], {
        stdio: 'ignore',
      });
      xmessage.on('error', (err) => { xmessageError = err.message; });
      await new Promise((r) => setTimeout(r, 700));

      const braveWindow = xwininfoAvailable ? windowIdOf(tree()) : '';
      const activeBefore = xpropAvailable ? activeWindow() : '';
      const otherHasFocus = !xmessageError && Boolean(xmessage.pid) && xmessage.exitCode === null;
      const focusWithOther = await page.evaluate(() => document.hasFocus());
      const activeIsBrave = Boolean(braveWindow) && activeWindowId() === braveWindow;

      if (!otherHasFocus || focusWithOther || activeIsBrave) {
        console.log(
          '[INFO] No se pudo demostrar que otra aplicación tenga el foco real ' +
          `(xmessage=${otherHasFocus}, braveFocus=${focusWithOther}, braveActive=${activeIsBrave}). ` +
          'Se declara la limitación y no se afirma independencia de foco.',
        );
      } else {
        check(focusWithOther === false, 'otra aplicación tiene el foco y Brave no');
        const titleBefore = await page.title();
        await page.click('#next');
        const focusAfter = await page.evaluate(() => document.hasFocus());
        const clickApplied = await page.evaluate(() => document.getElementById('result')?.textContent === 'Selecciona una respuesta.');
        const activeAfter = xpropAvailable ? activeWindow() : '';
        check(focusAfter === false, 'la automatización no devuelve el foco a Brave', `${focusWithOther} -> ${focusAfter}`);
        check((await page.title()) === titleBefore, 'la página sigue navegable sin foco');
        check(clickApplied, 'el click se aplica aunque otra aplicación tenga el foco');
        check(activeBefore === activeAfter, 'la automatización no cambia la ventana activa de X11', `${activeBefore} -> ${activeAfter}`);
      }
    } else {
      console.log(
        `[INFO] Independencia de foco no verificable en esta sesión (Wayland=${isWayland}, xmessage=${xmessageAvailable}). ` +
        'Se declara la limitación; no se emite un falso positivo.',
      );
    }
  } else {
    console.log('[INFO] PW_BROWSER_MODE=background: se omite la comprobación de ventana visible.');
  }

  // El MCP se conecta a la sesión existente y NO es dueño del navegador.
  const pidBeforeMcp = readManifest().pid;
  mcp = spawn('bash', [wrapper], { cwd: root, env, detached: true, stdio: ['ignore', 'ignore', 'pipe'] });
  let mcpErrors = '';
  mcp.stderr.on('data', (chunk) => { mcpErrors += chunk.toString(); });
  await new Promise((r) => setTimeout(r, 1800));
  const pidDuringMcp = readManifest().pid;
  check(pidDuringMcp === pidBeforeMcp, 'el MCP reutiliza la misma sesión Brave', `${pidBeforeMcp} -> ${pidDuringMcp}`);

  if (mcp.pid) {
    try {
      process.kill(-mcp.pid, 'SIGTERM');
    } catch {
      mcp.kill('SIGTERM');
    }
  }
  await new Promise((r) => setTimeout(r, 1200));

  const afterMcp = readManifest();
  check(alive(afterMcp.pid), 'Brave sigue vivo después de matar el MCP', String(afterMcp.pid));
  check(await cdpOk(afterMcp.endpoint), 'CDP sigue disponible después de matar el MCP', afterMcp.endpoint);
  if (mode === 'visible') {
    let winAfter = await windowInfo(page);
    if (winAfter.bounds?.windowState === 'minimized') {
      // El compositor puede minimizar la ventana al cambiar el foco; se
      // restaura por CDP para demostrar que sigue existiendo y es mostrable.
      try {
        const cdp = await page.context().newCDPSession(page);
        await cdp.send('Browser.setWindowBounds', {
          windowId: winAfter.windowId,
          bounds: { windowState: 'normal' },
        });
        await new Promise((r) => setTimeout(r, 300));
        winAfter = await windowInfo(page);
        console.log('[INFO] La ventana estaba minimizada tras matar el MCP; se restauró por CDP.');
      } catch (err) {
        console.log('[INFO] No se pudo restaurar la ventana minimizada:', err?.message || err);
      }
    }
    check(
      winAfter.bounds?.windowState === 'normal' && winAfter.bounds?.width > 0,
      'la ventana visible permanece abierta tras matar el MCP',
      JSON.stringify(winAfter.bounds),
    );
    if (!isWayland && xwininfoAvailable) {
      check(tree().includes('Simulador visual autorizado') || tree().includes('Brave'), 'la ventana X11 sigue en el árbol');
    }
  }

  const stopped = runSession('stop');
  check(stopped.status === 0, 'brave-session.sh stop termina con 0', stopped.stderr?.slice(-400));
  check(!alive(afterMcp.pid), 'stop cierra únicamente la sesión manifestada');
  check(!existsSync(manifest), 'el manifiesto se limpia al cerrar');

  // Un manifiesto manipulado no debe permitir cerrar un proceso ajeno.
  const foreign = spawn('sleep', ['30'], { stdio: 'ignore' });
  await new Promise((r) => setTimeout(r, 200));
  writeFileSync(
    manifest,
    JSON.stringify({
      pid: foreign.pid,
      port: 1,
      profile,
      mode,
      startedAt: new Date().toISOString(),
      executable: '',
      endpoint: 'http://127.0.0.1:1',
    }) + '\n',
    { mode: 0o600 },
  );
  const refused = runSession('stop');
  check(refused.status !== 0, 'stop rechaza un PID ajeno (perfil distinto)', String(refused.status));
  check(alive(foreign.pid), 'el proceso ajeno sigue vivo: no se envió ninguna señal');
  check(!existsSync(manifest), 'el manifiesto inválido se limpia sin tocar el proceso');
  foreign.kill('SIGTERM');

  console.log(`Regresión de sesión (${mode}): ${passed} OK, 0 fallos`);
} catch (err) {
  console.error('[FAIL] Regresión de sesión:', err?.message || err);
  process.exitCode = 1;
} finally {
  if (mcp?.pid) {
    try { process.kill(-mcp.pid, 'SIGTERM'); } catch { mcp.kill('SIGTERM'); }
  }
  if (xmessage && !xmessage.killed) xmessage.kill('SIGTERM');
  if (browser) await browser.close().catch(() => {});
  runSession('stop');
  await new Promise((resolveClose) => server.close(resolveClose));
  rmSync(tmp, { recursive: true, force: true });
}
