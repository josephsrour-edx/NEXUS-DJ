/** JSON (de)serialisation with typed-array support and optional gzip via CompressionStream. */
import { fromBase64, toBase64 } from './meta/bytes';

const CTORS: Record<string, new (b: ArrayBuffer) => ArrayBufferView> = {
  u8: Uint8Array, i8: Int8Array, u16: Uint16Array, i16: Int16Array,
  u32: Uint32Array, i32: Int32Array, f32: Float32Array, f64: Float64Array,
};
function tag(v: ArrayBufferView): string | null {
  if (v instanceof Uint8Array) return 'u8';
  if (v instanceof Int8Array) return 'i8';
  if (v instanceof Uint16Array) return 'u16';
  if (v instanceof Int16Array) return 'i16';
  if (v instanceof Uint32Array) return 'u32';
  if (v instanceof Int32Array) return 'i32';
  if (v instanceof Float32Array) return 'f32';
  if (v instanceof Float64Array) return 'f64';
  return null;
}

export function toJson(value: unknown): string {
  return JSON.stringify(value, (_k, v) => {
    if (v instanceof ArrayBuffer) return { $ta: 'ab', b64: toBase64(new Uint8Array(v)) };
    if (ArrayBuffer.isView(v)) {
      const t = tag(v);
      if (t) return { $ta: t, b64: toBase64(new Uint8Array(v.buffer, v.byteOffset, v.byteLength)) };
    }
    return v;
  });
}

export function fromJson<T = unknown>(s: string): T {
  return JSON.parse(s, (_k, v) => {
    if (v && typeof v === 'object' && typeof v.$ta === 'string' && typeof v.b64 === 'string') {
      const bytes = fromBase64(v.b64);
      const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
      if (v.$ta === 'ab') return buf;
      const C = CTORS[v.$ta];
      if (C) return new C(buf);
    }
    return v;
  }) as T;
}

async function pipe(data: Uint8Array, ts: { readable: ReadableStream; writable: WritableStream }): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(ts as unknown as TransformStream<Uint8Array, Uint8Array>);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export const canCompress = () => typeof CompressionStream !== 'undefined' && typeof DecompressionStream !== 'undefined';

/** Encode to bytes; gzip when CompressionStream exists. */
export async function encodeCompressed(value: unknown): Promise<{ data: Uint8Array; compression: 'gzip' | 'none' }> {
  const raw = new TextEncoder().encode(toJson(value));
  if (!canCompress()) return { data: raw, compression: 'none' };
  return { data: await pipe(raw, new CompressionStream('gzip')), compression: 'gzip' };
}

/** Decode bytes (gzip auto-detected by magic number). */
export async function decodeMaybeCompressed<T = unknown>(data: Uint8Array): Promise<T> {
  let bytes = data;
  if (data.length > 2 && data[0] === 0x1f && data[1] === 0x8b) {
    if (typeof DecompressionStream === 'undefined') throw new Error('gzip data but DecompressionStream is unavailable');
    bytes = await pipe(data, new DecompressionStream('gzip'));
  }
  return fromJson<T>(new TextDecoder().decode(bytes));
}
