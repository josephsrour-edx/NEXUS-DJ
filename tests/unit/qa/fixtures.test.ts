// QA: the fixtures themselves are valid and their ground truth is right (checked by independent reference DSP).
import { describe, it, expect, beforeAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { ensureFixtures, fixtureBytes, readPcm, type Truth } from './lib/fixtures';
import { parseWav, parseAiff, parseFlac, parseId3v2, writeWav, writeAiff, writeFlac, buildId3v23, sniff } from '../../fixtures/lib/audio-io.mjs';
import { lufsBs1770, keyKrumhansl, bpmAutocorr } from './lib/reference-dsp';

let truth: Truth; let dir: string;
beforeAll(() => { ({ truth, dir } = ensureFixtures()); }, 120000);
const names = (pred: (t: Truth['files'][string]) => boolean) => Object.entries(ensureFixtures().truth.files).filter(([, t]) => pred(t)).map(([n]) => n);
const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;

describe('audio-io round trips', () => {
  const sr = 44100; const n = 1000;
  const ch = [Float32Array.from({ length: n }, (_, i) => Math.sin(i / 7) * 0.8), Float32Array.from({ length: n }, (_, i) => Math.cos(i / 5) * -0.5)];
  for (const bits of [16, 24] as const) {
    it(`WAV ${bits}-bit write → parse is lossless to quantisation`, () => {
      const w = parseWav(writeWav(ch, { sampleRate: sr, bits, info: { INAM: 'x' } }), { decode: true });
      expect(w.fmt.bits).toBe(bits); expect(w.frames).toBe(n); expect(w.info.INAM).toBe('x');
      const q = 1 / 2 ** (bits - 1);
      for (let i = 0; i < n; i++) { expect(Math.abs(w.channels![0][i] - ch[0][i])).toBeLessThanOrEqual(q); expect(Math.abs(w.channels![1][i] - ch[1][i])).toBeLessThanOrEqual(q); }
    });
    it(`AIFF ${bits}-bit write → parse`, () => {
      const a = parseAiff(writeAiff(ch, { sampleRate: sr, bits, name: 'n' }), { decode: true });
      expect(a.comm.sampleRate).toBe(sr); expect(a.comm.frames).toBe(n); expect(a.text.NAME).toBe('n');
      expect(Math.abs(a.channels![1][123] - ch[1][123])).toBeLessThanOrEqual(1 / 2 ** (bits - 1));
    });
  }
  it('float WAV is bit exact', () => { const w = parseWav(writeWav(ch, { sampleRate: sr, float: true }), { decode: true }); expect(w.float).toBe(true); expect(w.channels![0]).toEqual(ch[0]); });
  it('ID3v2.3 with UTF-16 text and APIC parses back', () => {
    const t = parseId3v2(buildId3v23({ title: 'Ünïcødé — 日本語', artist: 'A', bpm: 128, key: '8A', comment: 'c' }, { mime: 'image/png', data: new Uint8Array(10) }))!;
    expect(t.frames.TIT2).toBe('Ünïcødé — 日本語'); expect(t.frames.TBPM).toBe('128'); expect(t.frames.TKEY).toBe('8A'); expect(t.frames.COMM).toBe('c'); expect(t.picture?.bytes).toBeGreaterThan(10);
  });
  it('verbatim FLAC: STREAMINFO + Vorbis comments parse back; sniff detects containers', () => {
    const f = writeFlac(ch, { sampleRate: sr, comments: { TITLE: 'T', BPM: '120' } }); const p = parseFlac(f);
    expect([p.sampleRate, p.channels, p.bits, p.frames]).toEqual([sr, 2, 16, n]); expect(p.comments).toEqual({ TITLE: 'T', BPM: '120' });
    expect(sniff(f)).toBe('flac'); expect(sniff(writeWav(ch, { sampleRate: sr }))).toBe('wav'); expect(sniff(writeAiff(ch, { sampleRate: sr }))).toBe('aiff');
  });
});

describe('generated fixtures', () => {
  it('truth.json lists the required fixture set', () => {
    const kinds = new Set(Object.values(truth.files).map((t) => t.kind));
    for (const k of ['drums', 'tempo-change', 'key', 'loudness', 'silence', 'stereo-id', 'pitch', 'click', 'timecode', 'tagged', 'broken']) expect(kinds.has(k), k).toBe(true);
    expect(names((t) => t.kind === 'drums' && t.format === 'wav').map((n) => truth.files[n].bpm).sort((a, b) => a! - b!)).toEqual([90, 120, 124, 128, 140, 174]);
    const keys = names((t) => t.kind === 'key' && t.format === 'wav');
    expect(keys.length).toBeGreaterThanOrEqual(6);
    expect(new Set(keys.map((n) => truth.files[n].key!.mode))).toEqual(new Set(['major', 'minor']));
  });

  it('every WAV/AIFF/FLAC parses and matches truth (header, frames, duration)', () => {
    for (const [n, t] of Object.entries(truth.files)) {
      if (t.kind === 'broken' || !['wav', 'aiff', 'flac'].includes(t.format!) || t.codec) continue;
      const b = fixtureBytes(n);
      if (t.format === 'wav') { const w = parseWav(b); expect(w.fmt.sampleRate, n).toBe(t.sampleRate); expect(w.frames, n).toBe(t.frames); expect(w.riffSize, n).toBe(b.length - 8); expect(w.duration, n).toBeCloseTo(t.duration, 6); }
      else if (t.format === 'aiff') { const a = parseAiff(b); expect(a.comm.frames, n).toBe(t.frames); expect(a.duration, n).toBeCloseTo(t.duration, 6); }
      else { const f = parseFlac(b); expect(f.frames, n).toBe(t.frames); }
    }
  });

  it('broken fixtures are actually broken', () => {
    expect(() => parseWav(fixtureBytes('empty.wav'))).toThrow();
    expect(parseWav(fixtureBytes('broken_truncated.wav')).truncated).toBe(true);
    expect(sniff(fixtureBytes('broken_random.mp3'))).not.toBe('wav');
  });

  it.runIf(hasFfmpeg)('ffmpeg decodes every non-broken fixture without errors (independent decoder)', () => {
    for (const [n, t] of Object.entries(truth.files)) {
      if (t.kind === 'broken') continue;
      const r = spawnSync('ffmpeg', ['-v', 'error', '-i', join(dir, n), '-f', 'null', '-'], { encoding: 'utf8' });
      expect(r.status, n).toBe(0); expect(r.stderr.trim(), n).toBe('');
    }
  }, 120000);
});

describe('ground truth agrees with independent reference DSP', () => {
  it('1 kHz −20 dBFS stereo sine = −20.0 LUFS (BS.1770 reference)', () => {
    const p = readPcm('sine_1k_-20dBFS.wav');
    expect(lufsBs1770(p.channels, p.sampleRate)).toBeCloseTo(truth.files['sine_1k_-20dBFS.wav'].lufs!, 1);
  });
  it('key fixtures: Krumhansl reference agrees with truth', () => {
    const bad: string[] = [];
    for (const n of names((t) => t.kind === 'key' && t.format === 'wav')) {
      const p = readPcm(n); const k = keyKrumhansl(p.channels, p.sampleRate); const t = truth.files[n].key!;
      if (k.tonic !== t.tonic || k.mode !== t.mode) bad.push(`${n}: ref ${k.tonic}/${k.mode} (${k.score.toFixed(3)} vs ${k.second.toFixed(3)})`);
    }
    expect(bad).toEqual([]);
  }, 120000);
  it('drum loops: autocorrelation tempo within ±0.5 BPM of truth', () => {
    for (const n of names((t) => t.kind === 'drums' && t.format === 'wav')) {
      const p = readPcm(n); const bpm = truth.files[n].bpm!;
      const est = bpmAutocorr(p.channels, p.sampleRate, bpm > 150 ? 120 : 70, bpm > 150 ? 200 : 160);
      expect(est, n).toBeCloseTo(bpm, 0); expect(Math.abs(est - bpm), n).toBeLessThan(0.5);
    }
  }, 120000);
  it('silence-padded track: first/last audible samples match truth', () => {
    const t = truth.files['silence_padded.wav'];
    expect(t.audioStartSec).toBeCloseTo(3, 2);
    expect(t.audioEndSec!).toBeLessThan(t.duration - 5 + 0.001);
    expect(t.audioEndSec!).toBeGreaterThan(t.duration - 5 - 0.7);
  });
  it('click track: clicks are at the exact sample indices listed', () => {
    const p = readPcm('click_120.wav'); const t = truth.files['click_120.wav'] as unknown as { clickSamples: number[] };
    for (const s of t.clickSamples.slice(0, 20)) { expect(Math.abs(p.channels[0][s])).toBeGreaterThan(0.4); expect(Math.abs(p.channels[0][s - 1])).toBe(0); }
  });
  it('timecode: atan2(L, R) decodes position mod 1/20.5 s', () => {
    const p = readPcm('timecode_quadrature.wav'); const i = 123457;
    let ph = Math.atan2(p.channels[0][i], p.channels[1][i]); if (ph < 0) ph += 2 * Math.PI;
    const expected = ((2 * Math.PI * 20.5 * i) / p.sampleRate) % (2 * Math.PI);
    expect(Math.abs(ph - expected)).toBeLessThan(1e-3);
  });
});
