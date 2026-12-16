/**
 * Worklet module URLs. Vite bundles each worklet (with its imports) as a
 * standalone ES module and returns its URL; we then call addModule().
 */
import deckUrl from './deck.worklet.ts?worker&url';
import meterUrl from './meter.worklet.ts?worker&url';
import captureUrl from './capture.worklet.ts?worker&url';

export const WORKLET_URLS = [deckUrl, meterUrl, captureUrl];

export async function loadWorklets(ctx: BaseAudioContext): Promise<void> {
  if (!ctx.audioWorklet) throw new Error('AudioWorklet is not supported by this browser');
  await Promise.all(WORKLET_URLS.map((u) => ctx.audioWorklet.addModule(u)));
}
