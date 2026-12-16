/**
 * Content fingerprint: file size + SHA-256 over sampled byte ranges. Reads at
 * most SAMPLE_COUNT * SAMPLE_BYTES bytes regardless of file size.
 */
const SAMPLE_BYTES = 16 * 1024;
const SAMPLE_COUNT = 6;

function hex(buf: ArrayBuffer, n = 40): string {
  const b = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < b.length && s.length < n; i++) s += b[i].toString(16).padStart(2, '0');
  return s.slice(0, n);
}

export async function sha256Hex(data: Uint8Array, n = 64): Promise<string> {
  return hex(await crypto.subtle.digest('SHA-256', data as BufferSource), n);
}

/** Offsets of the sampled ranges for a file of `size` bytes. */
export function sampleRanges(size: number): [number, number][] {
  if (size <= SAMPLE_BYTES * SAMPLE_COUNT) return [[0, size]];
  const ranges: [number, number][] = [];
  const last = size - SAMPLE_BYTES;
  for (let i = 0; i < SAMPLE_COUNT; i++) {
    const start = Math.floor((last * i) / (SAMPLE_COUNT - 1));
    ranges.push([start, start + SAMPLE_BYTES]);
  }
  return ranges;
}

export async function fingerprintBlob(blob: Blob): Promise<string> {
  const ranges = sampleRanges(blob.size);
  const parts = await Promise.all(ranges.map(([a, b]) => blob.slice(a, b).arrayBuffer()));
  let total = 8;
  for (const p of parts) total += p.byteLength;
  const buf = new Uint8Array(total);
  new DataView(buf.buffer).setFloat64(0, blob.size);
  let o = 8;
  for (const p of parts) { buf.set(new Uint8Array(p), o); o += p.byteLength; }
  return `${blob.size.toString(36)}-${await sha256Hex(buf, 40)}`;
}
