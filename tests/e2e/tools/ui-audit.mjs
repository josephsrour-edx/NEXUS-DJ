#!/usr/bin/env node
// UI audit (exploratory QA tool): in Simple and Pro mode, with tracks loaded, clicks every visible
// button / toggle in the main window and reports controls that have no observable effect
// (no control dispatch, no DOM change, no engine/settings change) or that throw.
//   CHROME_PATH=… node tests/e2e/tools/ui-audit.mjs [--mode simple|pro|both]
import { startServer, launchChrome, loadTruth, createSession } from '../lib/harness.mjs';
const mode = process.argv.includes('--mode') ? process.argv[process.argv.indexOf('--mode') + 1] : 'both';
const server = await startServer({ preview: true });
const browser = await launchChrome({});
const s = createSession({ browser, baseUrl: server.url, truth: loadTruth(), options: {} });
const report = {};
try {
  await s.newContext({});
  await s.boot();
  await s.eval(async () => {
    const q = window.__qa; const ids = [];
    for (const n of ['drums_120.wav', 'drums_124.wav', 'drums_128.wav', 'drums_140.wav']) ids.push(await q.trackId(n));
    await q.waitAnalysis(ids, 300000);
    window.__audit = { dispatches: [] };
    const reg = window.__nexus.controls; const orig = reg.dispatch.bind(reg);
    reg.dispatch = (id, ev) => { window.__audit.dispatches.push(id); return orig(id, ev); };
  });
  for (const m of mode === 'both' ? ['simple', 'pro'] : [mode]) {
    await s.eval(async (m) => {
      const q = window.__qa; window.__nexus.setUiSettings({ uiMode: m, layout: 'four-deck' }); await q.sleep(800);
      const names = ['drums_120.wav', 'drums_124.wav', 'drums_128.wav', 'drums_140.wav'];
      for (let i = 0; i < (m === 'pro' ? 4 : 2); i++) await q.load(i, names[i]);
      for (let i = 0; i < 4; i++) window.__nexus.engine.decks[i].pause();
      if (document.querySelector('.nx-app.lib-max')) [...document.querySelectorAll('.nx-app button')].find((b) => /LIBRARY/.test(b.textContent))?.click();
      await q.sleep(800);
    }, m);
    // collect clickable things inside the app (not dialogs), tagged with a stable index
    const items = await s.eval(() => {
      const root = document.querySelector('.nx-app');
      const els = [...root.querySelectorAll('button, [role=button], .nx-cbtn, input[type=checkbox], select')]
        .filter((e) => { const r = e.getBoundingClientRect(); const cs = getComputedStyle(e); return r.width > 2 && r.height > 2 && cs.visibility !== 'hidden' && cs.display !== 'none' && !e.closest('.ws-browser input[type=file]'); });
      const uniq = [...new Set(els)];
      uniq.forEach((e, i) => e.setAttribute('data-audit', String(i)));
      return uniq.map((e, i) => ({ i, tag: e.tagName, text: (e.textContent || '').trim().slice(0, 24), title: (e.getAttribute('title') || e.getAttribute('aria-label') || '').split('\n')[0].slice(0, 60), unbound: e.classList.contains('unbound'), area: e.closest('section.deck') ? `deck${+e.closest('section.deck').dataset.deck + 1}` : (e.closest('[class*=mixer]') ? 'mixer' : e.closest('.ws-browser') ? 'browser' : e.closest('[class*=fx]') ? 'fx' : 'top') }));
    });
    await s.page.screenshot({ path: `/tmp/audit-${m}.png` });
    if (process.argv.includes('--list')) for (const x of items) console.log('   ', x.i, x.area, JSON.stringify(x.text), x.title);
    const dead = [], errs = [], unbound = items.filter((x) => x.unbound);
    for (const it of items) {
      if (/eject|⏏|clear|delete|remove|reset library|quit|record|REC/i.test(it.text + ' ' + it.title)) continue; // destructive / long-running: checked by hand
      const before = await s.eval((i) => {
        window.__audit.dispatches = []; window.__audit.mut = 0;
        window.__audit.mo?.disconnect(); window.__audit.mo = new MutationObserver((l) => { window.__audit.mut += l.length; });
        window.__audit.snap = JSON.stringify([window.__qa.decks(), window.__nexus.getUiSettings()]);
        const el = document.querySelector(`[data-audit="${i}"]`); if (!el) return null;
        window.__audit.mo.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true, attributeFilter: undefined });
        const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, gone: !el.isConnected };
      }, it.i);
      if (!before) continue;
      const nErr = s.errors.length;
      try {
        if (it.tag === 'SELECT') { await s.page.locator(`[data-audit="${it.i}"]`).selectOption({ index: 1 }).catch(() => {}); }
        else { await s.page.mouse.click(before.x, before.y); }
      } catch (e) { errs.push({ ...it, err: e.message }); continue; }
      await new Promise((r) => setTimeout(r, 300));
      const after = await s.eval(() => {
        const a = window.__audit; a.mo.disconnect();
        const overlay = !!document.querySelector('.nx-overlay:not(.hidden), dialog[open], .nx-modal');
        return { d: [...new Set(a.dispatches)], mut: a.mut, changed: JSON.stringify([window.__qa.decks(), window.__nexus.getUiSettings()]) !== a.snap, overlay };
      });
      if (s.errors.length > nErr) errs.push({ ...it, err: s.errors.slice(nErr).map(String).join(' | ').slice(0, 200) });
      if (!after.d.length && !after.changed && !after.overlay && after.mut === 0) dead.push(it);
      // close anything that opened, undo toggles that change mode
      await s.page.keyboard.press('Escape');
      await s.eval(async (m) => { for (let i = 0; i < 4; i++) window.__nexus.engine.decks[i].pause(); if (window.__nexus.getUiSettings().uiMode !== m) window.__nexus.setUiSettings({ uiMode: m }); await window.__qa.sleep(50); }, m);
    }
    report[m] = { total: items.length, unbound, dead, errors: errs };
    console.log(`\n== ${m}: ${items.length} controls, ${unbound.length} unbound, ${dead.length} with no visible effect, ${errs.length} errors`);
    for (const x of unbound) console.log('  UNBOUND', x.area, JSON.stringify(x.text), x.title);
    for (const x of dead) console.log('  NO-EFFECT', x.area, JSON.stringify(x.text), x.title);
    for (const x of errs) console.log('  ERROR', x.area, JSON.stringify(x.text), x.err);
  }
} finally { await browser.close(); server.stop(); }
