// DEV-ONLY: screenshots of the UI harness with headless system Chrome.
// Usage: node tests/ui-harness/shoot.mjs [outDir] [only-name-substring]
// Expects `npx vite --port 5180` running in the project root.
import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';

const out = process.argv[2] ?? 'docs/ui/screenshots';
const only = process.argv[3] ?? '';
const base = process.env.HARNESS_URL ?? 'http://localhost:5180/tests/ui-harness/index.html';
mkdirSync(out, { recursive: true });

const shots = [];
for (const [w, h] of [[1920, 1080], [1366, 768]]) {
  for (const layout of ['four-deck', 'two-deck', 'waveform', 'compact-mixer', 'performance']) {
    shots.push({ name: `${layout}-${w}x${h}`, w, h, q: `layout=${layout}${layout === 'performance' ? '&fx=0&sampler=1' : ''}` });
  }
}
shots.push({ name: 'start-overlay-1366x768', w: 1366, h: 768, q: 'start=1' });
shots.push({ name: 'sampler-3band-1920x1080', w: 1920, h: 1080, q: 'layout=four-deck&sampler=1&style=3band' });
shots.push({ name: 'settings-controllers-1920x1080', w: 1920, h: 1080, q: 'layout=four-deck', action: 'settings-controllers' });
shots.push({ name: 'settings-midi-learn-1920x1080', w: 1920, h: 1080, q: 'layout=four-deck', action: 'learn' });
shots.push({ name: 'settings-audio-1366x768', w: 1366, h: 768, q: 'layout=two-deck', action: 'settings-audio' });
shots.push({ name: 'grid-editor-1920x1080', w: 1920, h: 1080, q: 'layout=four-deck', action: 'grid' });
shots.push({ name: 'context-menu-1366x768', w: 1366, h: 768, q: 'layout=four-deck', action: 'menu' });
shots.push({ name: 'library-max-1920x1080', w: 1920, h: 1080, q: 'layout=four-deck', action: 'library' });

const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--autoplay-policy=no-user-gesture-required'] });
const errors = [];
for (const s of shots) {
  if (only && !s.name.includes(only)) continue;
  const page = await browser.newPage({ viewport: { width: s.w, height: s.h }, deviceScaleFactor: 1 });
  page.on('pageerror', (e) => errors.push(`${s.name}: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`${s.name}: console: ${m.text()}`); });
  await page.goto(`${base}?${s.q}`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(1500);
  if (s.action === 'learn') {
    await page.click('button[title="Settings & hardware"]');
    await page.click('.st-tab:has-text("Controllers")');
    await page.waitForTimeout(300);
    await page.click('button:has-text("MIDI Learn")');
    await page.waitForTimeout(1800);
    await page.fill('.picker input[type=search]', 'deck 2 sync');
    await page.waitForTimeout(200);
    await page.selectOption('.picker-list', 'deck.2.sync');
    await page.evaluate(() => document.querySelector('.learn')?.scrollIntoView({ block: 'start' }));
    await page.waitForTimeout(300);
  } else if (s.action === 'settings-controllers' || s.action === 'settings-audio') {
    await page.click('button[title="Settings & hardware"]');
    await page.waitForTimeout(300);
    if (s.action === 'settings-controllers') {
      await page.click('.st-tab:has-text("Controllers")');
      await page.waitForTimeout(1600);
    } else await page.waitForTimeout(500);
  } else if (s.action === 'grid') {
    await page.click('.deck[data-deck="0"] button:has-text("GRID")');
    await page.waitForTimeout(800);
  } else if (s.action === 'menu') {
    const row = page.locator('.tt-row').nth(3);
    await row.click();
    const box = await row.boundingBox();
    await page.mouse.click(box.x + 300, box.y + 10, { button: 'right' });
    await page.waitForTimeout(400);
    await page.hover('.nx-menu-item:has-text("Load to sampler")');
    await page.waitForTimeout(300);
  } else if (s.action === 'library') {
    await page.click('button[title="Maximise the library browser"]');
    await page.waitForTimeout(800);
  }
  await page.screenshot({ path: `${out}/${s.name}.png` });
  await page.close();
  console.log('shot', s.name);
}
await browser.close();
if (errors.length) { console.log('ERRORS:\n' + errors.join('\n')); process.exitCode = 1; }
