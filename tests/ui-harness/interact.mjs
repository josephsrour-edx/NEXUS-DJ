// DEV-ONLY smoke test: drives the harness UI and checks controls reach the stub engine.
// Usage: npx vite --port 5180 (project root), then: node tests/ui-harness/interact.mjs
import { chromium } from 'playwright-core';
const b = await chromium.launch({ executablePath: '/usr/bin/google-chrome' });
const p = await b.newPage({ viewport: { width: 1920, height: 1080 } });
const errs = [];
p.on('pageerror', e => errs.push(e.message));
p.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') errs.push(m.text()); });
await p.goto('http://localhost:5180/tests/ui-harness/index.html?layout=four-deck&sampler=1', { waitUntil: 'networkidle' });
await p.waitForTimeout(1500);
const ev = (f) => p.evaluate(f);
const res = {};
// 1. play button on deck 3 (playing -> pause)
res.d3before = await ev(() => window.__nexus.engine.decks[2].getState().playState);
await p.click('.deck[data-deck="2"] .nx-cbtn.play');
await p.waitForTimeout(100);
res.d3after = await ev(() => window.__nexus.engine.decks[2].getState().playState);
// 2. knob drag: channel 1 EQ low
const k = p.locator('.ch-strip[data-ch="0"] .eq-row').nth(2).locator('.nx-knob');
const bb = await k.boundingBox();
await p.mouse.move(bb.x + bb.width / 2, bb.y + 10);
await p.mouse.down(); await p.mouse.move(bb.x + bb.width / 2, bb.y - 60, { steps: 6 }); await p.mouse.up();
res.eqLow = await ev(() => window.__nexus.engine.mixer.getChannel(0).eqLow);
await k.dblclick();
res.eqLowReset = await ev(() => window.__nexus.engine.mixer.getChannel(0).eqLow);
// 3. fader wheel
await p.locator('.ch-strip[data-ch="1"] .ch-fader').hover();
await p.mouse.wheel(0, 300);
res.fader2 = await ev(() => window.__nexus.engine.mixer.getChannel(1).fader);
// 4. crossfader click on the left end
const xf = await p.locator('.xfader .f-track').boundingBox();
await p.mouse.click(xf.x + 8, xf.y + xf.height / 2);
res.xf = await ev(() => window.__nexus.engine.mixer.getMaster().crossfader);
// 5. waveform zoom via wheel
res.zoom0 = await ev(() => window.__nexus.ctx.getUiSettings().waveformZoom);
await p.locator('.wf-lane').first().hover(); await p.mouse.wheel(0, -100);
res.zoom1 = await ev(() => window.__nexus.ctx.getUiSettings().waveformZoom);
// 6. overview click seeks deck 3 (paused)
const ov = await p.locator('.deck[data-deck="2"] .ov-canvas').boundingBox();
await p.mouse.click(ov.x + ov.width * 0.5, ov.y + ov.height / 2);
res.seek = await ev(() => { const s = window.__nexus.engine.decks[2].getState(); return +(s.position / s.duration).toFixed(2); });
// 7. pad mode + pad press (deck 1 → roll)
await p.click('.deck[data-deck="0"] .pad-mode:has-text("ROLL")').catch(() => res.padModeHidden = true);
// 8. sampler trigger
await p.click('.smp >> nth=0');
res.smpPlaying = await ev(() => window.__nexus.engine.sampler.getSlots()[0].playing);
// 9. sync button toggle deck 3
await p.click('.deck[data-deck="2"] .nx-cbtn.sync');
res.sync3 = await ev(() => window.__nexus.engine.decks[2].getState().sync);
// 10. library: scroll to bottom of 50k rows and count rendered row elements
await p.evaluate(() => { const s = document.querySelector('.tt-scroll'); s.scrollTop = s.scrollHeight; });
await p.waitForTimeout(600);
res.rowsInDom = await ev(() => document.querySelectorAll('.tt-row').length);
res.lastRowText = await ev(() => [...document.querySelectorAll('.tt-row')].filter(r => r.style.display !== 'none').map(r => r.dataset.index).slice(-1)[0]);
// 11. select row + LOAD 4 button
await p.locator('.tt-row').filter({ hasText: /./ }).nth(5).click();
const sel = await ev(() => window.__nexus.ctx.getBrowserSelection());
await p.click('.br-load .deck-load >> nth=3');
await p.waitForTimeout(300);
res.deck4 = await ev(() => window.__nexus.engine.decks[3].getState().trackId);
res.selected = sel;
// 12. search
await p.fill('.br-toolbar .search', 'Midnight Pulse');
await p.waitForTimeout(600);
res.caption = await ev(() => document.querySelector('.br-caption').textContent);
// 13. layout control via registry
await ev(() => window.__nexus.ctx.controls.dispatch('app.layout.next', { value: 1, source: 'keyboard' }));
await p.waitForTimeout(200);
res.layoutAfterNext = await ev(() => window.__nexus.ctx.getUiSettings().layout);
// 14. frame cost over 3 s with 3 decks playing
await ev(() => window.__nexus.ctx.setUiSettings({ layout: 'four-deck' }));
await ev(() => { const d = window.__nexus.engine.decks; d[2].play(); d[3].play(); });
await p.waitForTimeout(1500);
res.frame = await ev(() => new Promise(r => { const c = []; let n = 0; let last = performance.now(); const gaps = [];
  const f = () => { const now = performance.now(); gaps.push(now - last); last = now; if (++n < 180) requestAnimationFrame(f); else { gaps.sort((a,b)=>a-b); r({ medianFrameMs: gaps[90].toFixed(1), p95: gaps[171].toFixed(1) }); } };
  requestAnimationFrame(f); }));
res.uiCost = await ev(() => document.querySelector('.statusbar [title="UI frame cost"]')?.textContent);
res.errors = errs;
console.log(JSON.stringify(res, null, 1));
await b.close();
