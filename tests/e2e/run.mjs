#!/usr/bin/env node
// NEXUS DJ e2e runner: starts the app server, launches system Chrome via playwright-core and runs
// tests/e2e/specs/*.spec.mjs sequentially with the built-in runner (no extra deps).
//
//   node tests/e2e/run.mjs                 # all specs against `vite` dev server on a free port
//   node tests/e2e/run.mjs --spec 03       # only spec files whose name contains "03"
//   node tests/e2e/run.mjs --grep "sync"   # only tests whose full name matches /sync/i
//   node tests/e2e/run.mjs --preview       # vite build + vite preview instead of dev server
//   node tests/e2e/run.mjs --url http://127.0.0.1:5173   # use an already-running server
//   node tests/e2e/run.mjs --headed --no-fake-devices --real-midi --list
// Exit code: 0 all passed (skips/todos allowed) · 1 any failure · 2 no failures but some BLOCKED.
import { readdirSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { takeSuites, runSuites } from './lib/runner.mjs';
import { ROOT, startServer, launchChrome, loadTruth, createSession } from './lib/harness.mjs';

const argv = process.argv.slice(2);
const flag = (f) => argv.includes(f);
const opt = (f) => (argv.includes(f) ? argv[argv.indexOf(f) + 1] : undefined);
const options = {
  spec: opt('--spec'), grep: opt('--grep') ? new RegExp(opt('--grep'), 'i') : null, preview: flag('--preview'), url: opt('--url'),
  headed: flag('--headed'), fakeDevices: !flag('--no-fake-devices'), realMidi: flag('--real-midi'), list: flag('--list'),
};
const log = (...a) => console.log(...a);

const SPEC_DIR = join(ROOT, 'tests/e2e/specs');
const specFiles = readdirSync(SPEC_DIR).filter((f) => f.endsWith('.spec.mjs') && (!options.spec || f.includes(options.spec))).sort();

if (options.list) {
  for (const f of specFiles) { await import(pathToFileURL(join(SPEC_DIR, f)).href); const ss = takeSuites(); log(f); for (const s of ss) for (const t of s.tests) log(`  ${s.name} › ${t.name}${t.opts.simulation ? ' [SIM]' : ''}${t.mode !== 'run' ? ` (${t.mode})` : ''}`); }
  process.exit(0);
}

// Fixtures (generated on demand; gitignored)
if (!loadTruth()) {
  log('fixtures missing → generating (node tests/fixtures/generate.mjs)…');
  const g = spawnSync(process.execPath, [join(ROOT, 'tests/fixtures/generate.mjs')], { stdio: 'inherit' });
  if (g.status !== 0) { log('fixture generation failed'); process.exit(1); }
}
const truth = loadTruth();

let server = null, browser = null;
const all = [];
const started = Date.now();
const cleanup = async () => { try { await browser?.close(); } catch {} server?.stop(); };
process.on('SIGINT', async () => { await cleanup(); process.exit(130); });

try {
  server = options.url ? { url: options.url, mode: 'external', log: () => [], stop() {} } : await startServer({ preview: options.preview, log });
  log(`server: ${server.url} (${server.mode})`);
  browser = await launchChrome({ headed: options.headed, fakeDevices: options.fakeDevices });
  log(`chrome: ${browser.version()}  fake media devices: ${options.fakeDevices}  MIDI: ${options.realMidi ? 'REAL (no shim)' : 'fake shim (simulation)'}`);

  for (const f of specFiles) {
    log(`\n▶ ${f}`);
    await import(pathToFileURL(join(SPEC_DIR, f)).href);
    const suites = takeSuites();
    const session = createSession({ browser, baseUrl: server.url, truth, options });
    await session.newContext();
    let errMark = 0;
    const results = await runSuites(suites, {
      session, filter: options.grep,
      hooks: {
        log,
        beforeTest: () => { errMark = session.errors.length; session.allowed = []; },
        afterTest: (_t, r) => {
          const fresh = session.errors.slice(errMark).filter((e) => !session.allowed.some((re) => re.test(e.text)));
          if (fresh.length && r.status === 'pass') { r.status = 'fail'; r.error = 'console errors / uncaught exceptions during test:\n' + fresh.map((e) => `[${e.kind}] ${e.text}${e.where ? ` (${e.where})` : ""}`).join('\n'); }
          else if (fresh.length) r.notes.push(`also ${fresh.length} console error(s): ${fresh.map((e) => e.text).join(' | ').slice(0, 300)}`);
        },
      },
    });
    for (const r of results) all.push({ spec: f, ...r });
    await session.context?.close().catch(() => {});
  }
} catch (e) {
  log('\nHARNESS ERROR:', e.stack ?? e);
  all.push({ spec: '(harness)', name: 'harness', status: 'fail', error: String(e.message ?? e) });
} finally {
  await cleanup();
}

const count = (st) => all.filter((r) => r.status === st).length;
const summary = { pass: count('pass'), fail: count('fail'), blocked: count('blocked'), skip: count('skip'), todo: count('todo'), simulated: all.filter((r) => r.simulation && r.status === 'pass').length };
log(`\n${'─'.repeat(60)}\n${summary.pass} passed · ${summary.fail} failed · ${summary.blocked} blocked · ${summary.skip} skipped · ${summary.todo} todo   (${((Date.now() - started) / 1000).toFixed(1)} s)`);
if (summary.simulated) log(`${summary.simulated} passing test(s) were TESTED IN SIMULATION (fake Web MIDI) — not evidence of hardware support.`);
if (summary.blocked) log('BLOCKED = precondition missing (app not integrated / API absent). Not a pass.');
const dir = join(ROOT, 'tests/e2e/results');
if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
const report = { when: new Date().toISOString(), server: server?.mode, chrome: null, options: { ...options, grep: options.grep?.source }, summary, results: all };
writeFileSync(join(dir, 'last-run.json'), JSON.stringify(report, null, 1));
process.exit(summary.fail ? 1 : summary.blocked ? 2 : 0);
