import { kWeighting, tiny } from './filters';

export const DEFAULT_REFERENCE_LUFS = -14;
export const LUFS_FLOOR = -70;
export const PEAK_FLOOR_DB = -120;

export interface LoudnessResult {
  /** Integrated loudness (LUFS), BS.1770-4 gated; LUFS_FLOOR when nothing passes the gate. */
  integrated: number;
  /** Sample peak in dBFS (PEAK_FLOOR_DB for digital silence). */
  peakDb: number;
  /** K-weighted mean-square power per 100 ms sub-block (sum over channels). */
  power100ms: Float32Array;
}

/**
 * Integrated loudness per ITU-R BS.1770-4:
 *  K-weighting (2 biquads) → mean square per channel over 400 ms blocks
 *  with 75 % overlap (built from 100 ms sub-blocks) → absolute gate −70 LUFS
 *  → relative gate (−10 LU below the mean of blocks above the absolute gate)
 *  → L = −0.691 + 10·log10(mean of gated block powers).
 * Channel weights are 1 for L/R. A mono source is counted as dual-mono
 * (it is played on both speakers by the deck), i.e. weight 2.
 */
export function measureLoudness(channels: Float32Array[], length: number, sr: number, onProgress?: (p: number) => void): LoudnessResult {
  const sub = Math.max(1, Math.round(sr * 0.1));
  const nSub = Math.floor(length / sub);
  const power = new Float32Array(nSub);
  const [shelf, hp] = kWeighting(sr);
  const chWeight = channels.length === 1 ? 2 : 1;
  let peak = 0;
  for (let c = 0; c < channels.length; c++) {
    const x = channels[c];
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0, z1 = 0, z2 = 0;
    for (let b = 0; b < nSub; b++) {
      let acc = 0;
      const s0 = b * sub;
      for (let i = s0; i < s0 + sub; i++) {
        const v = x[i];
        const av = v < 0 ? -v : v;
        if (av > peak) peak = av;
        const y = shelf.b0 * v + shelf.b1 * x1 + shelf.b2 * x2 - shelf.a1 * y1 - shelf.a2 * y2;
        x2 = x1; x1 = v;
        const z = hp.b0 * y + hp.b1 * y1 + hp.b2 * y2 - hp.a1 * z1 - hp.a2 * z2;
        y2 = y1; y1 = y; z2 = z1; z1 = z;
        acc += z * z;
        // flush subnormal filter states per stage (digital silence)
        if ((i & 63) === 0) {
          if (tiny(y1) && tiny(y2)) y1 = y2 = 0;
          if (tiny(z1) && tiny(z2)) z1 = z2 = 0;
        }
      }
      power[b] += (chWeight * acc) / sub;
    }
    // tail samples still count toward peak
    for (let i = nSub * sub; i < length; i++) { const av = Math.abs(x[i]); if (av > peak) peak = av; }
    onProgress?.((c + 1) / channels.length);
  }
  return { integrated: gatedLoudness(power), peakDb: peak > 0 ? Math.max(PEAK_FLOOR_DB, 20 * Math.log10(peak)) : PEAK_FLOOR_DB, power100ms: power };
}

const toLufs = (p: number) => -0.691 + 10 * Math.log10(p);

/** BS.1770-4 gating on 400 ms blocks (4 consecutive 100 ms sub-blocks, hop 100 ms). */
export function gatedLoudness(power100ms: Float32Array): number {
  const nBlocks = power100ms.length - 3;
  if (nBlocks <= 0) return LUFS_FLOOR;
  const blocks = new Float64Array(nBlocks);
  for (let j = 0; j < nBlocks; j++) blocks[j] = 0.25 * (power100ms[j] + power100ms[j + 1] + power100ms[j + 2] + power100ms[j + 3]);
  const absThr = Math.pow(10, (LUFS_FLOOR + 0.691) / 10);
  let sum = 0, cnt = 0;
  for (let j = 0; j < nBlocks; j++) if (blocks[j] > absThr) { sum += blocks[j]; cnt++; }
  if (cnt === 0) return LUFS_FLOOR;
  const relThr = (sum / cnt) * Math.pow(10, -10 / 10);
  sum = 0; cnt = 0;
  for (let j = 0; j < nBlocks; j++) if (blocks[j] > absThr && blocks[j] > relThr) { sum += blocks[j]; cnt++; }
  if (cnt === 0) return LUFS_FLOOR;
  return Math.max(LUFS_FLOOR, toLufs(sum / cnt));
}

/** Gain (dB) to bring `lufs` to `reference`, clamped to ±18 dB; 0 for silence. */
export function autoGain(lufs: number, reference = DEFAULT_REFERENCE_LUFS): number {
  if (!(lufs > LUFS_FLOOR)) return 0;
  return Math.round(Math.max(-18, Math.min(18, reference - lufs)) * 100) / 100;
}

/**
 * Leading / trailing silence. Returns the time the audio first exceeds the
 * threshold (startSec) and the time it last does (endSec), from the sample
 * peak over all channels, rounded outward to 10 ms. For a fully silent signal
 * startSec = 0, endSec = 0.
 */
export function detectSilence(channels: Float32Array[], length: number, sr: number, thresholdDb = -60): { startSec: number; endSec: number } {
  const thr = Math.pow(10, thresholdDb / 20);
  const above = (i: number) => {
    for (const ch of channels) { const v = ch[i]; if (v > thr || v < -thr) return true; }
    return false;
  };
  let first = -1;
  for (let i = 0; i < length; i++) if (above(i)) { first = i; break; }
  if (first < 0) return { startSec: 0, endSec: 0 };
  let last = first;
  for (let i = length - 1; i > first; i--) if (above(i)) { last = i; break; }
  // round outward to 10 ms resolution
  const q = 0.01;
  return { startSec: Math.max(0, Math.floor(first / sr / q) * q), endSec: Math.min(length / sr, Math.ceil((last + 1) / sr / q) * q) };
}
