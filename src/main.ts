import { createApp } from './app/app';
import { mountApp } from './ui';

declare global { interface Window { __nexus?: unknown; __nexusReady?: Promise<unknown> } }

const app = createApp();
// Exposed for diagnostics and the automated e2e suite (local app; no secrets).
window.__nexus = app;
window.__nexusReady = (async () => {
  try {
    await app.start();
  } catch (e) {
    console.error('[nexus] startup failed', e);
    throw e;
  }
  mountApp(document.getElementById('app')!, app);
  return app;
})();
