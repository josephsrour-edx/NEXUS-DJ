/**
 * MP3 encoder worker (lamejs). Input: float stereo blocks. Output: MP3 frames.
 * Messages in:  {t:'init', sampleRate, kbps} | {t:'pcm', L, R, frames} | {t:'flush'}
 * Messages out: {t:'data', bytes:Uint8Array} | {t:'done'} | {t:'error', message}
 */
import { Mp3Encoder } from '@breezystack/lamejs';

type In =
  | { t: 'init'; sampleRate: number; kbps: number }
  | { t: 'pcm'; L: Float32Array; R: Float32Array; frames: number }
  | { t: 'flush' };

const SUPPORTED = [8000, 11025, 12000, 16000, 22050, 24000, 32000, 44100, 48000];
let enc: Mp3Encoder | null = null;
let l16 = new Int16Array(0);
let r16 = new Int16Array(0);
const post = (m: unknown, t?: Transferable[]) => (self as unknown as Worker).postMessage(m, t ?? []);

function toInt16(src: Float32Array, dst: Int16Array, n: number) {
  for (let i = 0; i < n; i++) {
    const s = src[i] * 32767;
    dst[i] = s > 32767 ? 32767 : s < -32768 ? -32768 : s;
  }
}

self.onmessage = (e: MessageEvent<In>) => {
  const m = e.data;
  try {
    if (m.t === 'init') {
      if (!SUPPORTED.includes(m.sampleRate)) throw new Error(`MP3 does not support ${m.sampleRate} Hz (max 48 kHz); record WAV or change the sample rate`);
      enc = new Mp3Encoder(2, m.sampleRate, m.kbps);
    } else if (m.t === 'pcm') {
      if (!enc) throw new Error('encoder not initialised');
      if (l16.length < m.frames) { l16 = new Int16Array(m.frames); r16 = new Int16Array(m.frames); }
      toInt16(m.L, l16, m.frames);
      toInt16(m.R, r16, m.frames);
      const out = enc.encodeBuffer(l16.subarray(0, m.frames), r16.subarray(0, m.frames));
      if (out.length) { const b = new Uint8Array(out); post({ t: 'data', bytes: b }, [b.buffer]); }
    } else if (m.t === 'flush') {
      if (enc) {
        const out = enc.flush();
        if (out.length) { const b = new Uint8Array(out); post({ t: 'data', bytes: b }, [b.buffer]); }
      }
      enc = null;
      post({ t: 'done' });
    }
  } catch (err) {
    post({ t: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
