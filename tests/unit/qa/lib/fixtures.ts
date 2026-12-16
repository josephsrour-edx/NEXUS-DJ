// Fixture access for QA unit tests: ensures fixtures exist (quick-generates into a temp dir if not),
// loads truth.json and decodes WAV/AIFF fixtures into PcmData without any browser APIs.
import { existsSync, readFileSync, mkdtempSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseWav, parseAiff } from '../../../fixtures/lib/audio-io.mjs';
import type { PcmData } from '../../../../src/core/types';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const DEFAULT_DIR = join(ROOT, 'tests/fixtures/audio');

export interface TruthFile {
  bytes: number; format?: string; kind?: string; sampleRate?: number; channels?: number; bitDepth?: number; duration: number; frames?: number;
  bpm?: number | null; bpmAfter?: number; tempoChangeSec?: number;
  grid?: { beatsPerBar: number; firstBeatSec: number; downbeatSec: number; anchors: { sec: number; bpm: number; beatIndex: number }[] };
  key?: { tonic: number; mode: 'major' | 'minor'; name: string; camelot: string; openKey: string } | null; relativeKey?: string;
  lufs?: number; peakDb?: number; audioStartSec?: number | null; audioEndSec?: number | null;
  tags?: Record<string, unknown> | null; tagSource?: string; hasArtwork?: boolean; lossy?: boolean; durationTolerance?: number; [k: string]: unknown;
}
export interface Truth { version: number; quick: boolean; sampleRate: number; ffmpeg: string | null; notes: string[]; files: Record<string, TruthFile> }

let cached: { dir: string; truth: Truth } | null = null;
/** Use tests/fixtures/audio if generated; otherwise generate a quick set (no ffmpeg) into a temp dir. */
export function ensureFixtures(): { dir: string; truth: Truth } {
  if (cached) return cached;
  let dir = process.env.NEXUS_FIXTURES ?? DEFAULT_DIR;
  if (!existsSync(join(dir, 'truth.json'))) {
    dir = mkdtempSync(join(tmpdir(), 'nexus-fixtures-'));
    const r = spawnSync(process.execPath, [join(ROOT, 'tests/fixtures/generate.mjs'), '--quick', '--no-ffmpeg', '--out', dir], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error('fixture generation failed: ' + r.stderr);
  }
  cached = { dir, truth: JSON.parse(readFileSync(join(dir, 'truth.json'), 'utf8')) as Truth };
  return cached;
}
export const fixtureBytes = (name: string) => new Uint8Array(readFileSync(join(ensureFixtures().dir, name)));
export const fixtureUrl = (name: string) => pathToFileURL(join(ensureFixtures().dir, name)).href;

/** Decode a WAV/AIFF fixture into PcmData (native rate, de-interleaved). */
export function readPcm(name: string): PcmData {
  const b = fixtureBytes(name);
  const info = name.endsWith('.aiff') ? parseAiff(b, { decode: true }) : parseWav(b, { decode: true });
  const channels = info.channels!;
  const sampleRate = 'fmt' in info ? info.fmt.sampleRate : info.comm.sampleRate;
  return { sampleRate, channels, length: channels[0].length, duration: channels[0].length / sampleRate };
}

/**
 * Import a module's public entry if it exists. Missing file → null (suite skips: module not landed yet).
 * Present but failing to load → { error } (a test reports it — that is a real defect).
 */
export async function tryImport<T = Record<string, any>>(rel: string): Promise<T | { __loadError: string } | null> {
  const abs = join(ROOT, rel);
  if (!existsSync(abs)) return null;
  try { return (await import(/* @vite-ignore */ abs)) as T; } catch (e) { return { __loadError: (e as Error).stack ?? String(e) }; }
}
export const isLoadError = (m: unknown): m is { __loadError: string } => !!m && typeof m === 'object' && '__loadError' in (m as object);
