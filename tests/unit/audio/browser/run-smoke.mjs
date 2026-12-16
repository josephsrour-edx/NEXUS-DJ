#!/usr/bin/env node
// Manual browser smoke test for src/audio: node tests/unit/audio/browser/run-smoke.mjs [--no-isolation]
import { createServer } from 'vite';
import { chromium } from 'playwright-core';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const noIso = process.argv.includes('--no-isolation');
const server = await createServer({ root, configFile: `${root}vite.config.ts`, logLevel: 'error', server: { port: 0, headers: noIso ? {} : undefined } });
if (noIso) server.config.server.headers = {};
await server.listen();
const url = server.resolvedUrls.local[0] + 'tests/unit/audio/browser/smoke.html';
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
const page = await browser.newPage();
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') console.log('[page]', m.type(), m.text()); });
page.context().on('response', (r) => { if (r.status() >= 400) console.log('[http]', r.status(), r.url()); });
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
await page.goto(url);
const res = await page.waitForFunction(() => window.__results, null, { timeout: 60000 }).then((h) => h.jsonValue());
console.log(JSON.stringify(res, null, 1));
await browser.close();
await server.close();
