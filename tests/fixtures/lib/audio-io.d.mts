// Type declarations for audio-io.mjs (used by TypeScript unit tests).
export interface Id3Tag { version: number; size: number; frames: Record<string, string>; picture: { bytes: number } | null }
export interface WavInfo {
  container: 'wav'; riffSize: number; chunks: string[]; info: Record<string, string>; id3: Id3Tag | null;
  fmt: { format: number; channels: number; sampleRate: number; byteRate: number; blockAlign: number; bits: number; subFormat?: number };
  dataOffset: number; dataBytes: number; truncated?: boolean; float: boolean; frames: number; duration: number; channels?: Float32Array[];
}
export interface AiffInfo { container: string; chunks: string[]; text: Record<string, string>; id3: Id3Tag | null; comm: { channels: number; frames: number; bits: number; sampleRate: number }; dataOffset: number; dataBytes: number; duration: number; channels?: Float32Array[] }
export interface FlacInfo { container: 'flac'; comments: Record<string, string>; picture: { bytes: number } | null; id3: Id3Tag | null; sampleRate: number; channels: number; bits: number; frames: number; duration: number; firstFrameOffset: number }
export function buildId3v23(tags: Record<string, string | number | null | undefined>, picture?: { mime: string; data: Uint8Array; type?: number }): Uint8Array;
export function parseId3v2(bytes: Uint8Array, offset?: number): Id3Tag | null;
export function writeWav(channels: Float32Array[], o: { sampleRate: number; bits?: 16 | 24 | 32; float?: boolean; info?: Record<string, string>; id3?: Uint8Array }): Uint8Array;
export function parseWav(bytes: Uint8Array, o?: { decode?: boolean }): WavInfo;
export function writeAiff(channels: Float32Array[], o: { sampleRate: number; bits?: 16 | 24; name?: string; author?: string; id3?: Uint8Array }): Uint8Array;
export function parseAiff(bytes: Uint8Array, o?: { decode?: boolean }): AiffInfo;
export function writeFlac(channels: Float32Array[], o: { sampleRate: number; bits?: 16 | 24; comments?: Record<string, string>; picture?: { mime: string; data: Uint8Array; width: number; height: number } }): Uint8Array;
export function parseFlac(bytes: Uint8Array): FlacInfo;
export function crc32(a: Uint8Array): number;
export function writePng(w: number, h: number, rgbAt: (x: number, y: number) => [number, number, number], deflate: (d: Uint8Array) => Uint8Array): Uint8Array;
export function sniff(bytes: Uint8Array): 'wav' | 'aiff' | 'flac' | 'ogg' | 'mp4' | 'mp3' | 'unknown';
