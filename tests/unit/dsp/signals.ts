/** Synthetic test signals (deterministic). */

export function rng(seed = 1): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function addKick(out: Float32Array, sr: number, at: number, amp: number) {
  const n = Math.floor(0.25 * sr);
  const s0 = Math.round(at * sr);
  let ph = 0;
  for (let i = 0; i < n && s0 + i < out.length; i++) {
    if (s0 + i < 0) continue;
    const t = i / sr;
    const f = 50 + 100 * Math.exp(-t / 0.03);
    ph += (2 * Math.PI * f) / sr;
    const env = Math.min(1, t / 0.001) * Math.exp(-t / 0.12);
    out[s0 + i] += amp * env * Math.sin(ph);
  }
}

function addClick(out: Float32Array, sr: number, at: number, amp: number) {
  const n = Math.floor(0.01 * sr);
  const s0 = Math.round(at * sr);
  for (let i = 0; i < n && s0 + i < out.length; i++) {
    if (s0 + i < 0) continue;
    const t = i / sr;
    out[s0 + i] += amp * Math.exp(-t / 0.002) * Math.sin(2 * Math.PI * 1500 * t);
  }
}

function addHat(out: Float32Array, sr: number, at: number, amp: number, r: () => number) {
  const n = Math.floor(0.05 * sr);
  const s0 = Math.round(at * sr);
  let prev = 0;
  for (let i = 0; i < n && s0 + i < out.length; i++) {
    if (s0 + i < 0) continue;
    const w = r() * 2 - 1;
    const hp = w - prev; // crude high-pass
    prev = w;
    out[s0 + i] += amp * 0.5 * hp * Math.exp(-i / sr / 0.012);
  }
}

export interface DrumOpts {
  bpm: number;
  seconds?: number;
  sr?: number;
  /** time of first beat (s) */
  offset?: number;
  sound?: 'kick' | 'click';
  hats?: 'none' | '8th' | '16th';
  /** 0 = straight; 0.33 = triplet swing on off-beat 8ths/16ths */
  swing?: number;
  /** louder kick on beat 1 of each bar; bar starts at beat `downbeatAt` */
  accent?: boolean;
  downbeatAt?: number;
  /** add snare-like noise burst on beats 2 and 4 */
  snare?: boolean;
  seed?: number;
}

export function drumTrack(o: DrumOpts): { x: Float32Array; sr: number; beats: number[] } {
  const sr = o.sr ?? 44100;
  const seconds = o.seconds ?? 30;
  const x = new Float32Array(Math.floor(seconds * sr));
  const T = 60 / o.bpm;
  const off = o.offset ?? 0.1;
  const r = rng(o.seed ?? 7);
  const beats: number[] = [];
  const db = o.downbeatAt ?? 0;
  for (let k = 0; ; k++) {
    const t = off + k * T;
    if (t >= seconds - 0.05) break;
    beats.push(t);
    const isOne = ((k - db) % 4 + 4) % 4 === 0;
    const amp = o.accent ? (isOne ? 0.9 : 0.35) : 0.7;
    if ((o.sound ?? 'kick') === 'kick') addKick(x, sr, t, amp); else addClick(x, sr, t, amp);
    if (o.snare && ((k - db) % 2 + 2) % 2 === 1) addHat(x, sr, t, 0.5, r);
    const sw = o.swing ?? 0;
    if (o.hats === '8th') {
      addHat(x, sr, t, 0.15, r);
      addHat(x, sr, t + T * (0.5 + sw / 2), 0.2, r);
    } else if (o.hats === '16th') {
      for (let q = 0; q < 4; q++) addHat(x, sr, t + T * (q / 4 + (q % 2 === 1 ? sw / 4 : 0)), q === 0 ? 0.15 : 0.1, r);
    }
  }
  return { x, sr, beats };
}

export const NOTE_FREQ = (midi: number, tuningCents = 0) => 440 * Math.pow(2, (midi - 69 + tuningCents / 100) / 12);

/** Additive tone with harmonics (amp 1/h) and a soft envelope, added to out. */
export function addTone(out: Float32Array, sr: number, start: number, dur: number, freq: number, amp: number, harmonics = 6) {
  const s0 = Math.round(start * sr);
  const n = Math.round(dur * sr);
  for (let h = 1; h <= harmonics; h++) {
    const f = freq * h;
    if (f > sr / 2.2) break;
    const a = amp / h;
    const w = (2 * Math.PI * f) / sr;
    for (let i = 0; i < n && s0 + i < out.length; i++) {
      const env = Math.min(1, i / (0.01 * sr)) * Math.min(1, (n - i) / (0.05 * sr));
      out[s0 + i] += a * env * Math.sin(w * i);
    }
  }
}

/** Chord progression: chords = arrays of MIDI notes; each chord lasts `chordSec`. */
export function chordTrack(chords: number[][], opts: { sr?: number; chordSec?: number; repeats?: number; tuningCents?: number } = {}) {
  const sr = opts.sr ?? 22050;
  const cs = opts.chordSec ?? 1.5;
  const reps = opts.repeats ?? 3;
  const x = new Float32Array(Math.ceil(chords.length * cs * reps * sr) + sr);
  let t = 0;
  for (let r = 0; r < reps; r++) for (const ch of chords) {
    for (const m of ch) addTone(x, sr, t, cs, NOTE_FREQ(m, opts.tuningCents ?? 0), 0.15);
    // bass note an octave below the root
    addTone(x, sr, t, cs, NOTE_FREQ(ch[0] - 12, opts.tuningCents ?? 0), 0.12);
    t += cs;
  }
  return { x, sr };
}

export function sine(freq: number, seconds: number, sr: number, amp: number): Float32Array {
  const x = new Float32Array(Math.round(seconds * sr));
  for (let i = 0; i < x.length; i++) x[i] = amp * Math.sin((2 * Math.PI * freq * i) / sr);
  return x;
}

/** Kick track with beat times given explicitly (for tempo-drift tests). */
export function kicksAt(beats: number[], seconds: number, sr = 44100): Float32Array {
  const x = new Float32Array(Math.floor(seconds * sr));
  for (const t of beats) addKick(x, sr, t, 0.7);
  return x;
}
