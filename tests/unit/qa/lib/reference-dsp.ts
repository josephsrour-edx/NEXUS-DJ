// Independent, deliberately simple reference algorithms used to (1) validate the fixtures' ground truth
// and (2) cross-check the dsp module. Not optimised; not shared with product code.

/** ITU-R BS.1770-4 integrated loudness (K-weighting, 400 ms blocks / 75 % overlap, −70 LUFS + relative −10 LU gates). */
export function lufsBs1770(channels: Float32Array[], sr: number): number {
  const biquad = (b: number[], a: number[]) => { let x1 = 0, x2 = 0, y1 = 0, y2 = 0; return (x: number) => { const y = b[0] * x + b[1] * x1 + b[2] * x2 - a[1] * y1 - a[2] * y2; x2 = x1; x1 = x; y2 = y1; y1 = y; return y; }; };
  const shelf = () => { const f0 = 1681.974450955533, G = 3.999843853973347, Q = 0.7071752369554196; const K = Math.tan((Math.PI * f0) / sr); const Vh = 10 ** (G / 20), Vb = Vh ** 0.4996667741545416; const a0 = 1 + K / Q + K * K; return biquad([(Vh + (Vb * K) / Q + K * K) / a0, (2 * (K * K - Vh)) / a0, (Vh - (Vb * K) / Q + K * K) / a0], [1, (2 * (K * K - 1)) / a0, (1 - K / Q + K * K) / a0]); };
  const hp = () => { const f0 = 38.13547087602444, Q = 0.5003270373238773; const K = Math.tan((Math.PI * f0) / sr); const d = 1 + K / Q + K * K; return biquad([1, -2, 1], [1, (2 * (K * K - 1)) / d, (1 - K / Q + K * K) / d]); };
  const n = channels[0].length; const hop = Math.round(sr * 0.1); const nHops = Math.floor(n / hop);
  const ms = channels.map((c) => { const s = shelf(), h = hp(); const out = new Float64Array(nHops); for (let i = 0; i < nHops * hop; i++) { const y = h(s(c[i])); out[Math.floor(i / hop)] += y * y; } for (let k = 0; k < nHops; k++) out[k] /= hop; return out; });
  const blocks: number[] = [];
  for (let k = 0; k + 4 <= nHops; k++) { let z = 0; for (const m of ms) z += (m[k] + m[k + 1] + m[k + 2] + m[k + 3]) / 4; blocks.push(z); }
  const L = (z: number) => -0.691 + 10 * Math.log10(z);
  const abs = blocks.filter((z) => L(z) > -70); if (!abs.length) return -Infinity;
  const rel = L(abs.reduce((a, b) => a + b, 0) / abs.length) - 10;
  const g = abs.filter((z) => L(z) > rel);
  return L(g.reduce((a, b) => a + b, 0) / g.length);
}

/** Goertzel chroma (MIDI 36–95) + Krumhansl–Kessler correlation → best key. */
export function keyKrumhansl(channels: Float32Array[], sr: number): { tonic: number; mode: 'major' | 'minor'; score: number; second: number } {
  const n = channels[0].length; const mono = new Float32Array(n); for (const c of channels) for (let i = 0; i < n; i++) mono[i] += c[i] / channels.length;
  const N = 8192; const chroma = new Float64Array(12);
  const win = new Float64Array(N); for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1));
  for (let s = 0; s + N <= n; s += N) {
    for (let m = 36; m <= 95; m++) {
      const f = 440 * 2 ** ((m - 69) / 12); const w = (2 * Math.PI * f) / sr; const c = 2 * Math.cos(w);
      let s1 = 0, s2 = 0; for (let i = 0; i < N; i++) { const s0 = mono[s + i] * win[i] + c * s1 - s2; s2 = s1; s1 = s0; }
      chroma[m % 12] += Math.sqrt(Math.max(0, s1 * s1 + s2 * s2 - c * s1 * s2));
    }
  }
  const MAJ = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
  const MIN = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
  const corr = (a: ArrayLike<number>, b: number[]) => { const ma = Array.from(a).reduce((x, y) => x + y, 0) / 12, mb = b.reduce((x, y) => x + y, 0) / 12; let num = 0, da = 0, db = 0; for (let i = 0; i < 12; i++) { num += (a[i] - ma) * (b[i] - mb); da += (a[i] - ma) ** 2; db += (b[i] - mb) ** 2; } return num / Math.sqrt(da * db); };
  const scores: { tonic: number; mode: 'major' | 'minor'; score: number }[] = [];
  for (let t = 0; t < 12; t++) for (const [mode, prof] of [['major', MAJ], ['minor', MIN]] as const) { const rot = prof.map((_, i) => prof[(i - t + 12) % 12]); scores.push({ tonic: t, mode, score: corr(chroma, rot) }); }
  scores.sort((a, b) => b.score - a.score);
  return { ...scores[0], second: scores[1].score };
}

/** Onset-envelope autocorrelation tempo estimate in [lo, hi] BPM (1 kHz envelope, parabolic interpolation). */
export function bpmAutocorr(channels: Float32Array[], sr: number, lo = 80, hi = 180): number {
  const hop = Math.round(sr / 1000); const n = Math.floor(channels[0].length / hop);
  const env = new Float64Array(n); let prev = 0;
  for (let k = 0; k < n; k++) { let e = 0; for (let i = k * hop; i < (k + 1) * hop; i++) for (const c of channels) e += c[i] * c[i]; const l = Math.log1p(1000 * e); env[k] = Math.max(0, l - prev); prev = l; }
  const lag = (bpm: number) => 60000 / bpm; let best = -Infinity, bl = 0; const ac = (L: number) => { let s = 0; for (let i = 0; i + L < n; i++) s += env[i] * env[i + L]; return s; };
  for (let L = Math.floor(lag(hi)); L <= Math.ceil(lag(lo)); L++) { const v = ac(L) + 0.5 * ac(2 * L); if (v > best) { best = v; bl = L; } }
  const a = ac(bl - 1) + 0.5 * ac(2 * bl - 2), b = ac(bl) + 0.5 * ac(2 * bl), c = ac(bl + 1) + 0.5 * ac(2 * bl + 2);
  const off = (0.5 * (a - c)) / (a - 2 * b + c || 1);
  return 60000 / (bl + off);
}
