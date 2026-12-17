#!/usr/bin/env node
// 30-minute soak test (opt-in): NEXUS_SOAK=1 node tests/e2e/soak.mjs
//   NEXUS_SOAK_MINUTES=30 (default)   NEXUS_SOAK_URL=http://… (use a running server)
// Four decks loop continuously while the script exercises controls (pitch, EQ, FX, crossfader, hot cues,
// sync, loops, loads). Every minute it logs dropouts, DSP load, JS heap, DOM nodes and Chrome CPU time.
// Output: tests/e2e/results/soak-<timestamp>.json (+ console). Exit 1 if dropouts > 0, uncaught errors,
// or heap grows by more than 50 MB between minute 2 and the end.
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, startServer, launchChrome, loadTruth, createSession } from './lib/harness.mjs';
import { spawnSync } from 'node:child_process';

if (process.env.NEXUS_SOAK !== '1') { console.log('soak test is opt-in: NEXUS_SOAK=1 node tests/e2e/soak.mjs  (NEXUS_SOAK_MINUTES, default 30)'); process.exit(0); }
const MINUTES = Number(process.env.NEXUS_SOAK_MINUTES ?? 30);
const QUIET = process.env.NEXUS_SOAK_QUIET === '1'; // decks play, no control actions (calibration)
const STEMS = process.env.NEXUS_SOAK_STEMS === '1'; // separate stems on all 4 decks while they play, then toggle stems
if (!loadTruth()) spawnSync(process.execPath, [join(ROOT, 'tests/fixtures/generate.mjs')], { stdio: 'inherit' });

const server = process.env.NEXUS_SOAK_URL ? { url: process.env.NEXUS_SOAK_URL, stop() {} } : await startServer({ preview: process.env.NEXUS_SOAK_DEV !== '1' }); // production build, like a real set
const browser = await launchChrome({ extraArgs: ['--js-flags=--expose-gc'] });
const s = createSession({ browser, baseUrl: server.url, truth: loadTruth(), options: {} });
const log = []; let exitCode = 0;
const out = join(ROOT, 'tests/e2e/results'); mkdirSync(out, { recursive: true });
const file = join(out, `soak-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
try {
  await s.newContext({ midi: { devices: [{ name: 'QA Soak Sim' }] } });
  await s.boot();
  const cdp = await s.context.newCDPSession(s.page);
  await cdp.send('Performance.enable');
  await s.eval(async () => {
    const q = window.__qa; const names = ['drums_120.wav', 'drums_124.wav', 'drums_128.wav', 'drums_140.wav'];
    const ids = []; for (const n of names) ids.push(await q.trackId(n));
    await q.waitAnalysis(ids, 300000);
    for (let i = 0; i < 4; i++) { await q.load(i, names[i]); const d = window.__nexus.engine.decks[i]; d.seek(2); d.autoLoop(32); d.play(); }
    window.__nexus.engine.effects.setUnit(0, { targets: [{ kind: 'channel', ch: 0 }] });
  });
  if (STEMS) console.log('stems model:', await s.eval(() => window.__qa.ctx().stems?.modelAvailable() ?? false));
  // background activity in the page: a control action every 250 ms
  await s.eval(([st, qu]) => { window.__qaSoakStems = st; window.__qaSoakQuiet = qu; }, [STEMS, QUIET]);
  await s.eval(() => {
    const q = window.__qa; const acts = [
      () => q.dispatch(`deck.${1 + Math.floor(Math.random() * 4)}.pitch`, 0.4 + Math.random() * 0.2),
      () => q.dispatch(`mixer.${1 + Math.floor(Math.random() * 4)}.eq.${['low', 'mid', 'high'][Math.floor(Math.random() * 3)]}`, Math.random()),
      () => q.dispatch('mixer.xfader', Math.random()),
      () => q.dispatch('fx.1.on', 1),
      () => q.dispatch(`mixer.${1 + Math.floor(Math.random() * 4)}.filter`, 0.3 + Math.random() * 0.4),
      () => q.dispatch('deck.2.sync', 1),
      () => { const n = 1 + Math.floor(Math.random() * 4); q.dispatch(`deck.${n}.hotcue.1`, 1); q.dispatch(`deck.${n}.hotcue.1`, 0); },
      () => { const n = 1 + Math.floor(Math.random() * 4); q.dispatch(`deck.${n}.loop_halve`, 1); q.dispatch(`deck.${n}.loop_double`, 1); },
      () => window.__fakeMidi.send('QA Soak Sim', [0xb0, 0x07, Math.floor(Math.random() * 128)]),
    ];
    if (window.__qaSoakStems) {
      const stem = () => ['vocals', 'drums', 'bass', 'melody'][Math.floor(Math.random() * 4)];
      acts.push(
        () => q.dispatch(`deck.${1 + Math.floor(Math.random() * 4)}.stem.${stem()}`, 1),
        () => q.dispatch(`deck.${1 + Math.floor(Math.random() * 4)}.stem.${stem()}.vol`, Math.random()),
        () => q.dispatch(`deck.${1 + Math.floor(Math.random() * 4)}.stem.${Math.random() < 0.5 ? 'acapella' : 'instrumental'}`, 1),
        () => q.dispatch(`deck.${1 + Math.floor(Math.random() * 4)}.stem.reset`, 1),
      );
    }
    window.__qaSoak = setInterval(() => { try { if (!window.__qaSoakQuiet) acts[Math.floor(Math.random() * acts.length)](); for (let i = 0; i < 4; i++) { const st = q.deck(i); if (st.playState !== 'playing') window.__nexus.engine.decks[i].play(); } } catch (e) { console.error('[soak] action failed', e); } }, 250);
  });
  const t0 = Date.now(); let lastCpu = null;
  for (let m = 1; m <= MINUTES; m++) {
    await new Promise((r) => setTimeout(r, Math.max(0, t0 + m * 60000 - Date.now())));
    const page = await s.eval(() => { const st = window.__qa.stats(); return { dropouts: st.dropouts, dspLoad: st.dspLoad, state: st.state, heap: performance.memory?.usedJSHeapSize ?? null, dom: document.getElementsByTagName('*').length, playing: window.__qa.decks().filter((d) => d.playState === 'playing').length, stems: window.__qa.ctx().stems ? [0, 1, 2, 3].map((d) => { const x = window.__qa.ctx().stems.getDeckState(d); return x.status === 'separating' ? `sep${Math.round((x.progress ?? 0) * 100)}` : x.status; }).join(',') : null }; });
    const metrics = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((x) => [x.name, x.value]));
    const cpu = metrics.TaskDuration; const cpuPct = lastCpu == null ? null : ((cpu - lastCpu) / 60) * 100; lastCpu = cpu;
    const row = { minute: m, ...page, jsHeapMB: +(metrics.JSHeapUsedSize / 1e6).toFixed(1), mainThreadCpuPct: cpuPct == null ? null : +cpuPct.toFixed(1), errors: s.errors.length };
    log.push(row); console.log(JSON.stringify(row));
    writeFileSync(file, JSON.stringify({ minutes: MINUTES, server: server.url, rows: log, errors: s.errors }, null, 1));
  }
  const first = log.find((r) => r.minute === 2) ?? log[0]; const last = log.at(-1);
  const growth = last.jsHeapMB - first.jsHeapMB;
  const verdict = { dropouts: last.dropouts, stems: STEMS ? last.stems : undefined, heapGrowthMB: +growth.toFixed(1), errors: s.errors.length, allPlaying: log.every((r) => r.playing === 4) };
  console.log('verdict', verdict);
  if (verdict.dropouts > 0 || (STEMS && !/^(ready,){3}ready$/.test(last.stems ?? '')) || growth > 50 || verdict.errors > 0 || !verdict.allPlaying) exitCode = 1;
  writeFileSync(file, JSON.stringify({ minutes: MINUTES, server: server.url, rows: log, errors: s.errors, verdict }, null, 1));
} catch (e) { console.error('soak aborted:', e.message); exitCode = 1; }
finally { await browser.close(); server.stop(); console.log('log:', file); }
process.exit(exitCode);
