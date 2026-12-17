import { describe, it, expect } from 'vitest';
import { PlayerCore, SECONDS_PER_REV } from '../../../src/audio/dsp/player-core';

const SR = 44100;
const B = 128;

function sine(freq: number, sec: number, sr = SR) {
  const n = Math.round(sec * sr);
  const L = new Float32Array(n);
  for (let i = 0; i < n; i++) L[i] = 0.5 * Math.sin((2 * Math.PI * freq * i) / sr);
  return { L, R: L.slice(), n };
}

function ramp(n: number) {
  const L = new Float32Array(n);
  for (let i = 0; i < n; i++) L[i] = i / n;
  return { L, R: L.slice(), n };
}

/** Render `frames` frames, returning the left channel. */
function render(core: PlayerCore, frames: number): Float32Array {
  const out = new Float32Array(frames);
  const l = new Float32Array(B);
  const r = new Float32Array(B);
  for (let o = 0; o < frames; o += B) {
    const n = Math.min(B, frames - o);
    core.process(l, r, n);
    out.set(l.subarray(0, n), o);
  }
  return out;
}

function framesUntilStop(core: PlayerCore, max: number): number {
  const l = new Float32Array(B);
  const r = new Float32Array(B);
  let f = 0;
  while (core.playing && f < max) { core.process(l, r, B); f += B; }
  return f;
}

/** Dominant frequency via a Goertzel scan (1 Hz resolution). */
function dominantFreq(x: Float32Array, sr: number, lo: number, hi: number): number {
  let best = lo;
  let bestP = -1;
  for (let f = lo; f <= hi; f += 1) {
    const w = (2 * Math.PI * f) / sr;
    const c = 2 * Math.cos(w);
    let s1 = 0;
    let s2 = 0;
    for (let i = 0; i < x.length; i++) {
      const s0 = x[i] + c * s1 - s2;
      s2 = s1;
      s1 = s0;
    }
    const p = s1 * s1 + s2 * s2 - c * s1 * s2;
    if (p > bestP) { bestP = p; best = f; }
  }
  return best;
}

describe('PlayerCore', () => {
  it('rate 2.0 halves the playing duration (resampling path)', () => {
    const c = new PlayerCore(SR);
    const s = sine(440, 1);
    c.load(s.L, s.R, s.n, SR);
    c.setTempo(2);
    c.setPlaying(true);
    const f = framesUntilStop(c, SR * 2);
    expect(Math.abs(f - SR / 2)).toBeLessThanOrEqual(B);
    expect(c.endedCount).toBe(1);
  });

  it('rate 2.0 halves the duration with key lock too', () => {
    const c = new PlayerCore(SR);
    const s = sine(440, 1);
    c.load(s.L, s.R, s.n, SR);
    c.setKeyLock(true);
    c.setTempo(2);
    c.setPlaying(true);
    const f = framesUntilStop(c, SR * 2);
    expect(Math.abs(f - SR / 2)).toBeLessThanOrEqual(B);
  });

  it('handles source/output sample-rate mismatch (48k source on 44.1k output)', () => {
    const c = new PlayerCore(SR);
    const s = sine(440, 1, 48000);
    c.load(s.L, s.R, s.n, 48000);
    c.setPlaying(true);
    const f = framesUntilStop(c, SR * 2);
    expect(Math.abs(f - SR)).toBeLessThanOrEqual(B);
  });

  it('reverse plays the source backwards sample-exactly at rate 1', () => {
    const c = new PlayerCore(SR);
    const s = ramp(4096);
    c.load(s.L, s.R, s.n, SR, (s.n - 1) / SR);
    c.setReverse(true);
    c.setPlaying(true);
    const out = render(c, 1024);
    for (let i = 0; i < 1024; i++) expect(out[i]).toBeCloseTo(s.L[s.n - 1 - i], 6);
  });

  it('loop wrap is sample-accurate (bit-exact with hard wrap)', () => {
    const c = new PlayerCore(SR);
    c.loopXfade = 0;
    const s = ramp(20000);
    c.load(s.L, s.R, s.n, SR, 1000 / SR);
    c.setLoop(1000 / SR, 2000 / SR, true);
    c.setPlaying(true);
    const out = render(c, 5000);
    for (let k = 0; k < 5000; k++) expect(out[k]).toBe(s.L[1000 + (k % 1000)]);
  });

  it('loop wrap keeps exact position modulo with non-integer rate', () => {
    const c = new PlayerCore(SR);
    const s = ramp(40000);
    c.load(s.L, s.R, s.n, SR, 0);
    c.setLoop(1000 / SR, 1777 / SR, true);
    c.setTempo(1.37);
    c.setPlaying(true);
    render(c, 128 * 100);
    const travelled = 12800 * 1.37;
    const expected = 1000 + ((travelled - 1000) % 777);
    expect(c.pos).toBeCloseTo(expected, 6);
  });

  it('key lock keeps the pitch of a 440 Hz sine at rate 1.25', () => {
    const c = new PlayerCore(SR);
    const s = sine(440, 4);
    c.load(s.L, s.R, s.n, SR);
    c.setKeyLock(true);
    c.setTempo(1.25);
    c.setPlaying(true);
    render(c, SR / 2);
    const out = render(c, 16384);
    expect(c.stretchAudible).toBe(true);
    expect(Math.abs(dominantFreq(out, SR, 300, 700) - 440)).toBeLessThanOrEqual(2);
  });

  it('without key lock the pitch follows the rate (440 → 550 Hz)', () => {
    const c = new PlayerCore(SR);
    const s = sine(440, 4);
    c.load(s.L, s.R, s.n, SR);
    c.setTempo(1.25);
    c.setPlaying(true);
    render(c, SR / 4);
    const out = render(c, 16384);
    expect(Math.abs(dominantFreq(out, SR, 300, 700) - 550)).toBeLessThanOrEqual(2);
  });

  it('key shift +7 semitones at rate 1 raises 440 → ~659 Hz without changing duration', () => {
    const c = new PlayerCore(SR);
    const s = sine(440, 2);
    c.load(s.L, s.R, s.n, SR);
    c.setKeyShift(7);
    c.setPlaying(true);
    render(c, SR / 2);
    const out = render(c, 16384);
    expect(Math.abs(dominantFreq(out, SR, 300, 900) - 659.26)).toBeLessThanOrEqual(3);
    const f = framesUntilStop(c, SR * 4) + SR / 2 + 16384;
    expect(Math.abs(f - 2 * SR)).toBeLessThanOrEqual(2 * B);
  });

  it('key-locked output stays at a sane level (no OLA gain error)', () => {
    const c = new PlayerCore(SR);
    const s = sine(440, 3);
    c.load(s.L, s.R, s.n, SR);
    c.setKeyLock(true);
    c.setTempo(0.8);
    c.setPlaying(true);
    render(c, SR / 2);
    const out = render(c, SR / 2);
    let peak = 0;
    for (const v of out) peak = Math.max(peak, Math.abs(v));
    expect(peak).toBeGreaterThan(0.4);
    expect(peak).toBeLessThan(0.6);
  });

  it('key-locked / key-shifted output is click-free on a sine (WSOLA alignment)', () => {
    for (const [rate, ks] of [[0.8, 0], [1.25, 0], [1, 3], [1.1, -2]]) {
      const c = new PlayerCore(SR);
      const s = sine(440, 4);
      c.load(s.L, s.R, s.n, SR);
      c.setKeyLock(true);
      c.setKeyShift(ks);
      c.setTempo(rate);
      c.setPlaying(true);
      render(c, 5000);
      const out = render(c, SR / 2);
      let maxD2 = 0;
      let minEnv = 1;
      for (let i = 1; i < out.length - 1; i++) maxD2 = Math.max(maxD2, Math.abs(out[i + 1] - 2 * out[i] + out[i - 1]));
      for (let i = 0; i + 512 <= out.length; i += 512) {
        let p = 0;
        for (let k = 0; k < 512; k++) p = Math.max(p, Math.abs(out[i + k]));
        minEnv = Math.min(minEnv, p);
      }
      const theory = 0.5 * ((2 * Math.PI * 440 * Math.pow(2, ks / 12)) / SR) ** 2;
      expect(maxD2).toBeLessThan(theory * 1.1); // a discontinuity would be orders of magnitude larger
      expect(minEnv).toBeGreaterThan(0.49); // no OLA amplitude modulation
    }
  });

  it('brake decelerates linearly and stops (distance ≈ ½·v·t)', () => {
    const c = new PlayerCore(SR);
    const s = sine(100, 5);
    c.load(s.L, s.R, s.n, SR);
    c.setPlaying(true);
    render(c, 1280);
    const p0 = c.pos;
    c.brake(1);
    render(c, SR * 1.5);
    expect(c.playing).toBe(false);
    expect(c.motor).toBe(0);
    expect(Math.abs(c.pos - p0 - SR / 2)).toBeLessThan(SR * 0.01);
  });

  it('vinyl start ramps the speed up', () => {
    const c = new PlayerCore(SR);
    const s = sine(100, 5);
    c.load(s.L, s.R, s.n, SR);
    c.setStartTime(0.5);
    c.setPlaying(true);
    render(c, SR / 4);
    expect(c.motor).toBeGreaterThan(0.45);
    expect(c.motor).toBeLessThan(0.55);
  });

  it('spin-back moves backwards then stops', () => {
    const c = new PlayerCore(SR);
    const s = sine(100, 5);
    c.load(s.L, s.R, s.n, SR, 3);
    c.setPlaying(true);
    c.spinback(0.5);
    render(c, SR);
    expect(c.pos).toBeLessThan(3 * SR);
    expect(c.spinning).toBe(false);
    expect(c.playing).toBe(false);
  });

  it('slip mode returns to the shadow playhead after a loop', () => {
    const c = new PlayerCore(SR);
    const s = sine(100, 10);
    c.load(s.L, s.R, s.n, SR, 1);
    c.setSlip(true);
    c.setPlaying(true);
    c.setLoop(1, 1.1, true);
    render(c, SR);
    expect(c.pos).toBeLessThan(1.1 * SR);
    c.exitLoop();
    expect(c.pos).toBeCloseTo(2 * SR, -1);
  });

  it('censor plays backwards and returns to where playback would be', () => {
    const c = new PlayerCore(SR);
    const s = sine(100, 10);
    c.load(s.L, s.R, s.n, SR, 2);
    c.setPlaying(true);
    c.setCensor(true);
    render(c, SR / 2);
    expect(c.pos).toBeCloseTo(1.5 * SR, -1);
    c.setCensor(false);
    expect(c.pos).toBeCloseTo(2.5 * SR, -1);
  });

  it('vinyl scratch: touch holds the platter, turning moves by revolutions', () => {
    const c = new PlayerCore(SR);
    const s = sine(100, 10);
    c.load(s.L, s.R, s.n, SR, 2);
    c.setPlaying(true);
    render(c, 1280);
    c.jogTouch(true);
    render(c, SR / 4);
    const held = c.pos;
    render(c, SR / 4);
    expect(Math.abs(c.pos - held)).toBeLessThan(5);
    c.jogTurn(0.5);
    render(c, SR / 2);
    expect(c.pos - held).toBeCloseTo(0.5 * SECONDS_PER_REV * SR, -1);
    c.jogTouch(false);
    const p = c.pos;
    render(c, SR / 10);
    expect(c.pos - p).toBeCloseTo(SR / 10, -1);
  });

  it('CDJ jog while playing bends the pitch temporarily', () => {
    const c = new PlayerCore(SR);
    const s = sine(100, 10);
    c.load(s.L, s.R, s.n, SR, 1);
    c.setJogMode('cdj');
    c.setPlaying(true);
    c.jogTurn(0.1);
    const p = c.pos;
    render(c, 1280);
    expect(c.pos - p).toBeGreaterThan(1280 * 1.05);
    render(c, SR);
    const p2 = c.pos;
    render(c, 1280);
    expect(c.pos - p2).toBeCloseTo(1280, 0);
  });

  it('jog search jumps by seconds per revolution', () => {
    const c = new PlayerCore(SR);
    const s = sine(100, 60);
    c.load(s.L, s.R, s.n, SR, 5);
    c.jogSearch(1);
    expect(c.pos).toBe(15 * SR);
  });
});

describe('output gate and seam sharpness (integration fix round)', () => {
  const quad = (sec: number) => {
    const n = Math.round(sec * SR); const L = new Float32Array(n); const R = new Float32Array(n);
    for (let i = 0; i < n; i++) { L[i] = 0.5 * Math.sin((2 * Math.PI * 20.5 * i) / SR); R[i] = 0.5 * Math.cos((2 * Math.PI * 20.5 * i) / SR); }
    return { L, R, n };
  };
  const block = (c: PlayerCore, frames: number) => {
    const L = new Float32Array(frames); const R = new Float32Array(frames); const bL = new Float32Array(B); const bR = new Float32Array(B);
    for (let o = 0; o < frames; o += B) { c.process(bL, bR, B); L.set(bL.subarray(0, Math.min(B, frames - o)), o); R.set(bR.subarray(0, Math.min(B, frames - o)), o); }
    return { L, R };
  };

  it('a paused deck outputs silence (no DC from the sample under the playhead)', () => {
    const q = quad(30); const c = new PlayerCore(SR); c.load(q.L, q.R, q.n, SR, 10.003);
    const out = block(c, 1024);
    expect(Math.max(...out.L.map(Math.abs), ...out.R.map(Math.abs))).toBe(0);
  });

  it('pause fades to silence within ~3 ms, play starts at full level on the exact frame', () => {
    const q = quad(30); const c = new PlayerCore(SR); c.load(q.L, q.R, q.n, SR, 10);
    c.setPlaying(true); block(c, 512); c.setPlaying(false);
    const tail = block(c, 512);
    expect(Math.abs(tail.L[Math.round(0.0035 * SR)])).toBe(0);
    c.seek(13.2104); c.setPlaying(true);
    const on = block(c, 128);
    const f0 = 13.2104 * SR; const i0 = Math.floor(f0);
    expect(Math.hypot(on.L[0], on.R[0])).toBeCloseTo(0.5, 2);
    const ph = Math.atan2(on.L[0], on.R[0]); const exp = (2 * Math.PI * 20.5 * f0) / SR;
    let d = ph - exp; d -= 2 * Math.PI * Math.round(d / (2 * Math.PI));
    expect(Math.abs((d / (2 * Math.PI * 20.5)) * SR)).toBeLessThan(0.05 + (f0 - i0));
  });

  it('loop wrap seam: the full phase jump happens within the short de-click fade, new audio starts at the wrap', () => {
    const q = quad(30); const c = new PlayerCore(SR); c.load(q.L, q.R, q.n, SR, 20);
    const X = c.loopXfade;
    expect(X, 'de-click fade at most 1.5 ms').toBeLessThanOrEqual(Math.round(0.0015 * SR));
    c.setLoop(20, 20.5, true); c.setPlaying(true);
    const out = block(c, Math.round(0.6 * SR));
    const w = (2 * Math.PI * 20.5) / SR; const wrap = Math.round(0.5 * SR);
    const phase = (i: number) => Math.atan2(out.L[i], out.R[i]);
    let d = phase(wrap + X + 8) - phase(wrap - 8) - (X + 16) * w; d -= 2 * Math.PI * Math.round(d / (2 * Math.PI));
    let exp = -2 * Math.PI * 20.5 * 0.5; exp -= 2 * Math.PI * Math.round(exp / (2 * Math.PI));
    expect(d).toBeCloseTo(exp, 3);
    // after the fade the output is exactly the loop-in audio, wrap-aligned (sample-accurate)
    const k = wrap + X + 4; const src = Math.round(20 * SR) + (k - wrap);
    expect(out.L[k]).toBeCloseTo(q.L[src], 5);
  });
});
