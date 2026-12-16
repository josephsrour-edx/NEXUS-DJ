import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { ControlRegistry } from '../../../src/core/controls';
import { registerAudioControls } from '../../../src/audio/controls';
import type { IAudioEngine } from '../../../src/core/types';

/** Expand the "Control id catalog" (audio-owned part) from ARCHITECTURE.md. */
function catalogIds(): Set<string> {
  const md = readFileSync(new URL('../../../docs/ARCHITECTURE.md', import.meta.url), 'utf8');
  const start = md.indexOf('Deck (N = 1..4)');
  const end = md.indexOf('App / pads / browser');
  const section = md.slice(start, end);
  const loopTok = ['1_32', '1_16', '1_8', '1_4', '1_2', '1', '2', '4', '8', '16', '32'];
  const out = new Set<string>();
  let prefix = '';
  for (const m of section.matchAll(/`([^`]+)`/g)) {
    let tok = m[1].trim();
    if (/^(deck|mixer|fx|sampler|app)\./.test(tok)) {
      const p = tok.split('.');
      prefix = /^[A-Z]$/.test(p[1]) ? `${p[0]}.${p[1]}.` : `${p[0]}.`;
    } else tok = prefix + tok;
    // alternatives a|b|c on the last segment
    const variants = tok.includes('|') ? (() => { const i = tok.lastIndexOf('.'); return tok.slice(i + 1).split('|').map((x) => tok.slice(0, i + 1) + x); })() : [tok];
    for (const v of variants) {
      const expand = (s: string): string[] => {
        const seg = s.split('.');
        const i = seg.findIndex((x) => /^[A-Z]$/.test(x));
        if (i < 0) return [s];
        const ph = seg[i];
        let vals: string[];
        if (ph === 'N' || ph === 'C') vals = ['1', '2', '3', '4'];
        else if (ph === 'U') vals = ['1', '2'];
        else if (ph === 'P') vals = ['1', '2', '3'];
        else if (ph === 'K') vals = seg[0] === 'fx' ? ['1', '2', '3'] : ['1', '2', '3', '4', '5', '6', '7', '8'];
        else if (ph === 'S') vals = seg[0] === 'sampler' ? Array.from({ length: 16 }, (_, k) => String(k + 1)) : loopTok;
        else throw new Error(`unknown placeholder ${ph} in ${s}`);
        return vals.flatMap((v) => expand([...seg.slice(0, i), v, ...seg.slice(i + 1)].join('.')));
      };
      for (const id of expand(v)) out.add(id);
    }
  }
  return out;
}

/** Engine stub: every method is a recording no-op; getters return plausible state. */
function stubEngine() {
  const calls: string[] = [];
  const any = (name: string): unknown => new Proxy(function () { /* */ }, {
    get: (_t, k) => (k === 'then' ? undefined : any(`${name}.${String(k)}`)),
    apply: () => { calls.push(name); return undefined; },
  });
  const deckState = { playState: 'stopped', position: 0, cuePoint: 0, pitchFader: 0, tempoRange: 10, keyShift: 0, loop: { active: false, inSec: null, outSec: null, beats: null, roll: false }, jogMode: 'vinyl' };
  const deck = (i: number) => new Proxy({}, {
    get: (_t, k) => k === 'getState' ? () => deckState : k === 'getCues' ? () => [] : any(`deck${i}.${String(k)}`),
  });
  const unit = { enabled: false, dryWet: 0.5, beats: 1, targets: [], slots: [{ type: 'none', params: {}, on: true }, { type: 'none', params: {}, on: true }, { type: 'none', params: {}, on: true }] };
  const engine = {
    decks: [0, 1, 2, 3].map(deck),
    mixer: new Proxy({}, { get: (_t, k) => k === 'getChannel' ? () => ({ trim: 0, eqHigh: 0, eqMid: 0, eqLow: 0, filter: 0, fader: 1, xfAssign: 'THRU' }) : k === 'getMaster' ? () => ({ crossfader: 0 }) : any(`mixer.${String(k)}`) }),
    effects: new Proxy({}, { get: (_t, k) => k === 'descriptors' ? [] : k === 'getUnit' ? () => unit : any(`fx.${String(k)}`) }),
    sampler: new Proxy({}, { get: (_t, k) => k === 'getSlots' ? () => [] : any(`sampler.${String(k)}`) }),
    recorder: new Proxy({}, { get: (_t, k) => k === 'getState' ? () => ({ recording: false, format: 'wav24', mp3Bitrate: 320 }) : any(`rec.${String(k)}`) }),
  } as unknown as IAudioEngine;
  return { engine, calls };
}

describe('registerAudioControls', () => {
  it('registers exactly the audio-owned catalog ids from ARCHITECTURE.md', () => {
    const expected = catalogIds();
    expect(expected.size).toBeGreaterThan(400);
    const reg = new ControlRegistry(0);
    const { engine } = stubEngine();
    const unregister = registerAudioControls(reg, engine);
    const got = new Set(reg.list().map((d) => d.id));
    const missing = [...expected].filter((id) => !got.has(id));
    const extra = [...got].filter((id) => !expected.has(id));
    expect(missing).toEqual([]);
    expect(extra).toEqual([]);
    unregister();
    expect(reg.list().length).toBe(0);
  });

  it('uses the right control kinds and dispatches into the engine', () => {
    const reg = new ControlRegistry(0);
    const { engine, calls } = stubEngine();
    registerAudioControls(reg, engine);
    expect(reg.get('deck.1.jog')!.descriptor.kind).toBe('jog');
    expect(reg.get('deck.1.pitch')!.descriptor).toMatchObject({ kind: 'absolute', bipolar: true });
    expect(reg.get('deck.2.hotcue.8')!.descriptor.kind).toBe('momentary');
    expect(reg.get('deck.3.play')!.descriptor.kind).toBe('toggle');
    expect(reg.get('mixer.xfader')!.descriptor.bipolar).toBe(true);
    expect(reg.get('fx.2.beats')!.descriptor.kind).toBe('relative');

    reg.dispatch('deck.1.jog', { value: 0.25, touch: true, source: 'midi' });
    expect(calls).toContain('deck0.jogTouch');
    expect(calls).toContain('deck0.jogTurn');
    reg.dispatch('deck.2.play', { value: 1, source: 'ui' });
    expect(calls).toContain('deck1.play');
    reg.dispatch('deck.4.roll.1_8', { value: 1, source: 'ui' });
    expect(calls).toContain('deck3.loopRoll');
    reg.dispatch('mixer.3.eq.low', { value: 0, source: 'midi' });
    expect(calls).toContain('mixer.setChannel');
    reg.dispatch('sampler.16.trigger', { value: 1, source: 'ui' });
    expect(calls).toContain('sampler.trigger');
    // trigger kind ignores release
    const n = calls.length;
    reg.dispatch('deck.1.loop_in', { value: 0, source: 'midi' });
    expect(calls.length).toBe(n);
    expect(reg.get('deck.1.pitch')!.getValue!()).toBeCloseTo(0.5);
  });
});
