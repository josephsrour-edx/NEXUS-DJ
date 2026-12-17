// E2E harness plumbing: dev/preview server, Chrome (playwright-core), per-spec browser contexts,
// fixture serving, console-error collection, and the `session` object handed to every test.
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { blocked } from './runner.mjs';
import { fakeMidiInit } from './inpage/fake-midi.mjs';
import { audioTapInit } from './inpage/audio-tap.mjs';
import { qaHelpersInit } from './inpage/qa-helpers.mjs';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
export const FIXTURES = join(ROOT, 'tests/fixtures/audio');
/** Committed real-music fixtures (CC licensed, see tests/fixtures/real/README.md). */
export const REAL_FIXTURES = join(ROOT, 'tests/fixtures/real');
export const CHROME = process.env.CHROME_PATH ?? '/usr/bin/google-chrome';
const MIME = { '.wav': 'audio/wav', '.aiff': 'audio/aiff', '.mp3': 'audio/mpeg', '.flac': 'audio/flac', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.png': 'image/png', '.json': 'application/json' };

export function freePort() {
  return new Promise((res, rej) => { const s = createServer(); s.unref(); s.on('error', rej); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); });
}

async function waitHttp(url, ms, proc) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (proc && proc.exitCode !== null) throw new Error(`server exited with code ${proc.exitCode}`);
    try { const r = await fetch(url); await r.arrayBuffer(); return r.status; } catch { await new Promise((r) => setTimeout(r, 200)); }
  }
  throw new Error(`server did not answer at ${url} within ${ms} ms`);
}

/** Start vite (dev) or build + `vite preview`. Returns { url, stop(), log() }. */
export async function startServer({ preview = false, log = console.log } = {}) {
  const vite = join(ROOT, 'node_modules/vite/bin/vite.js');
  if (preview) {
    log('building (vite build) for preview…');
    const b = spawnSync(process.execPath, [vite, 'build'], { cwd: ROOT, encoding: 'utf8' });
    if (b.status !== 0) throw new Error(`vite build failed:\n${(b.stdout + b.stderr).slice(-3000)}`);
  }
  const port = await freePort();
  const args = preview ? [vite, 'preview', '--port', String(port), '--strictPort', '--host', '127.0.0.1', '--bypass-lock'] : [vite, '--port', String(port), '--strictPort', '--host', '127.0.0.1', '--bypass-lock'];
  const proc = spawn(process.execPath, args, { cwd: ROOT, env: { ...process.env, NEXUS_TEST: '1', BROWSER: 'none' }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  const lines = [];
  proc.stdout.on('data', (d) => lines.push(...String(d).split('\n').filter(Boolean)));
  proc.stderr.on('data', (d) => lines.push(...String(d).split('\n').filter(Boolean).map((l) => '[stderr] ' + l)));
  const url = `http://127.0.0.1:${port}`;
  try { await waitHttp(url + '/', 30000, proc); } catch (e) { try { process.kill(-proc.pid); } catch {} throw new Error(`${e.message}\n${lines.join('\n')}`); }
  return {
    url, mode: preview ? 'preview' : 'dev',
    log: () => lines.slice(),
    stop: () => { try { process.kill(-proc.pid, 'SIGTERM'); } catch {} },
  };
}

export async function launchChrome({ headed = false, fakeDevices = true, extraArgs = [] } = {}) {
  if (!existsSync(CHROME)) throw new Error(`Chrome not found at ${CHROME} (set CHROME_PATH)`);
  const args = ['--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream', '--enable-precise-memory-info', ...extraArgs];
  if (fakeDevices) args.push('--use-fake-device-for-media-stream');
  return chromium.launch({ executablePath: CHROME, headless: !headed, args });
}

export function loadTruth() {
  const p = join(FIXTURES, 'truth.json');
  if (!existsSync(p)) return null;
  return JSON.parse(readFileSync(p, 'utf8'));
}

/**
 * Session = everything a test needs. One browser context per spec file (fresh IndexedDB),
 * recreated by `session.newContext()` when a spec wants a clean profile.
 */
export function createSession({ browser, baseUrl, truth, options }) {
  const s = {
    browser, baseUrl, truth, options, context: null, page: null,
    errors: [], allowed: [], currentNotes: [], midiConfig: null,
    fixtures: FIXTURES,
    note(msg) { s.currentNotes.push(msg); },
    allowConsoleErrors(re) { s.allowed.push(re); },
    async newContext({ midi = options.realMidi ? null : { devices: [] }, url } = {}) {
      if (s.context) await s.context.close().catch(() => {});
      s.midiConfig = midi;
      s.context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, acceptDownloads: true });
      if (options.realMidi) await s.context.grantPermissions(['midi', 'midi-sysex'], { origin: baseUrl }).catch(() => {});
      if (midi) await s.context.addInitScript(fakeMidiInit, midi);
      await s.context.addInitScript(audioTapInit, { maxSec: 40 });
      await s.context.addInitScript(qaHelpersInit, { fixtureBase: '/__fixtures/' });
      await s.context.route('**/__fixtures/**', async (route) => {
        const name = decodeURIComponent(new URL(route.request().url()).pathname.replace(/^\/__fixtures\//, ''));
        const pick = [FIXTURES, REAL_FIXTURES].map((dir) => [dir, join(dir, name)]).find(([dir, f]) => f.startsWith(dir) && existsSync(f) && statSync(f).isFile());
        if (!pick) return route.fulfill({ status: 404, body: 'no fixture ' + name });
        const file = pick[1];
        return route.fulfill({ status: 200, path: file, headers: { 'Content-Type': MIME[extname(file)] ?? 'application/octet-stream', 'Cross-Origin-Resource-Policy': 'same-origin', 'Cache-Control': 'no-store' } });
      });
      s.page = await s.context.newPage();
      s.page.on('console', (m) => { if (m.type() === 'error') s.errors.push({ kind: 'console.error', text: m.text(), where: m.location()?.url }); });
      s.page.on('pageerror', (e) => s.errors.push({ kind: 'uncaught', text: `${e.name}: ${e.message}`, stack: e.stack }));
      s.page.on('crash', () => s.errors.push({ kind: 'crash', text: 'page crashed' }));
      if (url !== undefined) await s.page.goto(baseUrl + url);
      return s.page;
    },
    /** Navigate to the app and wait for window.__nexus; BLOCKED (not failed) when the app is not integrated yet. */
    async boot({ path = '/', timeoutMs = 20000 } = {}) {
      if (!s.page) await s.newContext();
      let resp;
      try { resp = await s.page.goto(baseUrl + path, { waitUntil: 'load' }); }
      catch (e) { blocked(`app page ${path} not served (${e.message.split('\n')[0]}) — no index.html yet?`); }
      if (!resp || resp.status() >= 400) blocked(`app page ${path} answered HTTP ${resp?.status()} (no index.html yet?)`);
      await s.clickStartOverlay();
      const r = await s.page.evaluate((ms) => window.__qa.ready(ms), timeoutMs);
      if (!r.ok) blocked(`app booted but ${r.reason}`);
      return r;
    },
    /** The app shows a "click to start audio" overlay (browser autoplay rules); click it like a user would. */
    async clickStartOverlay(selector = options.startSelector ?? '#nx-start:not(.hidden) button') {
      try { const b = s.page.locator(selector).first(); await b.waitFor({ state: 'visible', timeout: 3000 }); await b.click(); return true; } catch { return false; }
    },
    async reload({ timeoutMs = 20000 } = {}) {
      await s.page.reload({ waitUntil: 'load' });
      await s.clickStartOverlay();
      const r = await s.page.evaluate((ms) => window.__qa.ready(ms), timeoutMs);
      if (!r.ok) blocked(`after reload: ${r.reason}`);
    },
    /** page.evaluate with a readable error when the app context is missing. */
    async eval(fn, arg) {
      if (/__nexus|__qa\./.test(fn.toString()) && !(await s.page.evaluate(() => !!window.__nexus).catch(() => false))) blocked('window.__nexus not exposed');
      try { return await s.page.evaluate(fn, arg); }
      catch (e) { if (/NEXUS_NOT_EXPOSED/.test(e.message)) blocked('window.__nexus not exposed'); throw e; }
    },
    /** Require a module capability; BLOCKED when the integrated app does not provide it. */
    async requireApi(path) {
      const ok = await s.page.evaluate((p) => { let o = window.__nexus; for (const k of p.split('.')) { if (o == null) return false; o = o[k]; } return o !== undefined && o !== null; }, path);
      if (!ok) blocked(`AppContext.${path} not available`);
    },
    fixture(name) { const t = truth?.files?.[name]; if (!t) blocked(`fixture ${name} missing — run node tests/fixtures/generate.mjs`); return t; },
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  };
  return s;
}
