/**
 * Algorithmic stereo reverb impulse response (pure TS):
 * exponentially decaying decorrelated noise (RT60 = decaySec) whose
 * brightness falls over time (one-pole low-pass with a cutoff gliding from
 * `brightHz` to `darkHz`), plus a handful of early reflections, a 5 ms
 * fade-in and a 20 ms fade-out. Deterministic for a given seed.
 */
export function generateImpulse(sr: number, decaySec: number, damping: number, seed = 1): [Float32Array, Float32Array] {
  const len = Math.max(64, Math.round(sr * Math.min(12, Math.max(0.1, decaySec)) * 1.1));
  const L = new Float32Array(len);
  const R = new Float32Array(len);
  let s = seed >>> 0 || 1;
  const rnd = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296 * 2 - 1; };
  const brightHz = 12000 - 6000 * damping;
  const darkHz = 4000 - 3200 * damping;
  const fadeIn = Math.round(0.005 * sr);
  const fadeOut = Math.round(0.02 * sr);
  let yl = 0, yr = 0;
  for (let i = 0; i < len; i++) {
    const t = i / sr;
    const env = Math.pow(10, (-3 * t) / decaySec); // −60 dB at decaySec
    const fc = darkHz + (brightHz - darkHz) * Math.exp(-t / (0.3 * decaySec));
    const a = Math.exp((-2 * Math.PI * fc) / sr);
    yl = (1 - a) * rnd() + a * yl;
    yr = (1 - a) * rnd() + a * yr;
    let g = env;
    if (i < fadeIn) g *= i / fadeIn;
    if (i > len - fadeOut) g *= (len - i) / fadeOut;
    L[i] = yl * g;
    R[i] = yr * g;
  }
  // early reflections (ms, gain, side)
  const er: [number, number, number][] = [[7, 0.5, 0], [11, 0.42, 1], [17, 0.35, 0], [23, 0.3, 1], [31, 0.24, 0], [41, 0.2, 1]];
  for (const [ms, g, side] of er) {
    const i = Math.round((ms / 1000) * sr * (0.6 + 0.4 * Math.min(1, decaySec / 3)));
    if (i < len) (side ? R : L)[i] += g;
  }
  return [L, R];
}
