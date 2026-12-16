#!/usr/bin/env node
// NEXUS DJ QA — deterministic test-audio generator (plain Node, no dependencies).
// Writes tests/fixtures/audio/*.{wav,aiff,flac[,mp3,m4a,ogg]} + truth.json (ground truth).
// Usage: node tests/fixtures/generate.mjs [--quick] [--no-ffmpeg] [--out DIR]
//   --quick      shorter files (CI smoke; truth.json still exact for what was written)
//   --no-ffmpeg  skip lossy/codec variants even if ffmpeg is installed
import { mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { deflateSync } from 'node:zlib';
import { writeWav, writeAiff, writeFlac, buildId3v23, writePng, parseWav, parseAiff, parseFlac, parseId3v2 } from './lib/audio-io.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const QUICK = args.includes('--quick');
const NO_FFMPEG = args.includes('--no-ffmpeg');
const OUT = resolve(args.includes('--out') ? args[args.indexOf('--out') + 1] : join(HERE, 'audio'));
const SR = 44100;
const LEN = QUICK ? 20 : 60; // seconds for loops
const TRUTH_VERSION = 3;

mkdirSync(OUT, { recursive: true });
const truth = { version: TRUTH_VERSION, generatedAt: new Date().toISOString(), quick: QUICK, sampleRate: SR, notes: [], files: {} };

// ───────────── helpers ─────────────
function mulberry32(seed) { return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const stereo = (sec, sr = SR) => [new Float32Array(Math.round(sec * sr)), new Float32Array(Math.round(sec * sr))];
const dbToLin = (db) => 10 ** (db / 20);
const NOTE = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const NOTE_FLAT = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
function camelot(tonic, mode) { const rel = mode === 'major' ? tonic : (tonic + 3) % 12; return `${((rel * 7) % 12 + 7) % 12 + 1}${mode === 'major' ? 'B' : 'A'}`; }
function openKey(tonic, mode) { const rel = mode === 'major' ? tonic : (tonic + 3) % 12; return `${((rel * 7) % 12) + 1}${mode === 'major' ? 'd' : 'm'}`; }
function keyName(tonic, mode) { return (mode === 'major' ? NOTE_FLAT[tonic] : NOTE[tonic] === 'A#' ? 'Bb' : NOTE[tonic]) + (mode === 'minor' ? 'm' : ''); }
function stats(ch) {
  let peak = 0, first = -1, last = -1; const thr = 1e-4;
  for (const c of ch) for (let i = 0; i < c.length; i++) { const a = Math.abs(c[i]); if (a > peak) peak = a; if (a > thr) { if (first < 0 || i < first) first = i; if (i > last) last = i; } }
  return { peakDb: peak > 0 ? +(20 * Math.log10(peak)).toFixed(2) : -Infinity, audioStartSec: first < 0 ? null : +(first / SR).toFixed(4), audioEndSec: last < 0 ? null : +((last + 1) / SR).toFixed(4) };
}
function normalize(ch, targetPeakDb) {
  let peak = 0; for (const c of ch) for (let i = 0; i < c.length; i++) peak = Math.max(peak, Math.abs(c[i]));
  const g = dbToLin(targetPeakDb) / peak; for (const c of ch) for (let i = 0; i < c.length; i++) c[i] *= g;
}

// ───────────── drum synthesis ─────────────
function addKick(ch, t0, gain) {
  const n = Math.round(0.35 * SR), s0 = Math.round(t0 * SR); let ph = 0;
  for (let i = 0; i < n && s0 + i < ch[0].length; i++) {
    const t = i / SR; const f = 48 + 110 * Math.exp(-t / 0.035); ph += (2 * Math.PI * f) / SR;
    const click = i < 0.002 * SR ? 0.35 * (1 - i / (0.002 * SR)) : 0;
    const v = gain * (Math.sin(ph) * Math.exp(-t / 0.22) + click);
    ch[0][s0 + i] += v; ch[1][s0 + i] += v;
  }
}
function addNoiseHit(ch, t0, gain, decay, hp, rnd, pan = 0, tone = 0) {
  const n = Math.round(decay * 6 * SR), s0 = Math.round(t0 * SR); let prev = 0, lp = 0;
  for (let i = 0; i < n && s0 + i < ch[0].length; i++) {
    const t = i / SR; const w = rnd() * 2 - 1;
    let x; if (hp) { x = w - prev; prev = w; } else { lp += 0.25 * (w - lp); x = lp * 2; }
    if (tone) x += 0.6 * Math.sin(2 * Math.PI * tone * t);
    const v = gain * x * Math.exp(-t / decay);
    ch[0][s0 + i] += v * (1 - Math.max(0, pan)); ch[1][s0 + i] += v * (1 + Math.min(0, pan));
  }
}
/** Pattern: kick every beat (downbeat accented), clap on 2 & 4, closed hats on 8ths, open hat on off-beats. */
function drumPattern(ch, beats /* [{sec, beatIndex}] */, seed, level = 1) {
  const rnd = mulberry32(seed);
  for (const { sec, beatIndex, spb } of beats) {
    const inBar = ((beatIndex % 4) + 4) % 4;
    addKick(ch, sec, level * (inBar === 0 ? 1.0 : 0.7));
    if (inBar === 1 || inBar === 3) addNoiseHit(ch, sec, level * 0.35, 0.05, false, rnd, 0, 190);
    addNoiseHit(ch, sec, level * 0.10, 0.012, true, rnd, -0.3);
    addNoiseHit(ch, sec + spb / 2, level * 0.16, 0.04, true, rnd, 0.3);
  }
}
function beatsFor(anchors, endSec) {
  const out = [];
  for (let a = 0; a < anchors.length; a++) {
    const { sec, bpm, beatIndex } = anchors[a]; const spb = 60 / bpm;
    const until = a + 1 < anchors.length ? anchors[a + 1].sec - 1e-9 : endSec;
    for (let k = 0; sec + k * spb < until; k++) out.push({ sec: sec + k * spb, beatIndex: beatIndex + k, spb });
  }
  return out;
}

// ───────────── tonal synthesis ─────────────
const midiHz = (m) => 440 * 2 ** ((m - 69) / 12);
function addTone(ch, t0, dur, hz, gain, harmonics = 6) {
  const n = Math.round(dur * SR), s0 = Math.round(t0 * SR), atk = 0.01 * SR, rel = 0.12 * SR;
  for (let i = 0; i < n && s0 + i < ch[0].length; i++) {
    const env = Math.min(1, i / atk, (n - i) / rel);
    let v = 0; for (let h = 1; h <= harmonics; h++) { if (hz * h > SR / 2.2) break; v += Math.sin((2 * Math.PI * hz * h * i) / SR) / h; }
    v *= gain * env; ch[0][s0 + i] += v; ch[1][s0 + i] += v;
  }
}
const PROG = {
  major: [[0, 4, 7], [5, 9, 12], [7, 11, 14], [0, 4, 7], [9, 12, 16], [5, 9, 12], [7, 11, 14], [0, 4, 7]], // I IV V I vi IV V I
  minor: [[0, 3, 7], [5, 8, 12], [7, 11, 14], [0, 3, 7], [8, 12, 15], [5, 8, 12], [7, 11, 14], [0, 3, 7]], // i iv V i VI iv V i
};

// ───────────── file writing + truth ─────────────
const written = [];
function emit(name, bytes, meta) {
  writeFileSync(join(OUT, name), bytes);
  truth.files[name] = { bytes: bytes.length, ...meta };
  written.push(name);
}
function wavEntry(name, ch, meta, wavOpts = {}) {
  const bytes = writeWav(ch, { sampleRate: wavOpts.sampleRate ?? SR, bits: wavOpts.bits, float: wavOpts.float, info: wavOpts.info, id3: wavOpts.id3 });
  const sr = wavOpts.sampleRate ?? SR;
  emit(name, bytes, { format: 'wav', sampleRate: sr, channels: ch.length, bitDepth: wavOpts.float ? 32 : (wavOpts.bits ?? 16), sampleFormat: wavOpts.float ? 'float' : 'int', duration: +(ch[0].length / sr).toFixed(6), frames: ch[0].length, ...stats(ch), ...meta });
}
const grid = (firstBeatSec, bpm, anchors) => ({ beatsPerBar: 4, firstBeatSec, downbeatSec: firstBeatSec, anchors: anchors ?? [{ sec: firstBeatSec, bpm, beatIndex: 0 }] });

// 1) Drum loops
const LOOP_BPMS = [90, 120, 124, 128, 140, 174];
const FIRST_BEAT = 0.1;
for (const bpm of LOOP_BPMS) {
  const ch = stereo(LEN);
  drumPattern(ch, beatsFor([{ sec: FIRST_BEAT, bpm, beatIndex: 0 }], LEN), bpm);
  normalize(ch, -1);
  wavEntry(`drums_${bpm}.wav`, ch, { kind: 'drums', bpm, key: null, grid: grid(FIRST_BEAT, bpm), tags: null, purpose: 'BPM/grid/downbeat detection, multi-deck playback, sync' });
}

// 2) Tempo change 120 -> 126 after 16 bars
{
  const changeSec = FIRST_BEAT + 64 * (60 / 120);
  const anchors = [{ sec: FIRST_BEAT, bpm: 120, beatIndex: 0 }, { sec: changeSec, bpm: 126, beatIndex: 64 }];
  const len = Math.max(LEN, changeSec + 20);
  const ch = stereo(len);
  drumPattern(ch, beatsFor(anchors, len), 777);
  normalize(ch, -1);
  wavEntry('tempo_change_120_126.wav', ch, { kind: 'tempo-change', bpm: 120, bpmAfter: 126, tempoChangeSec: changeSec, key: null, grid: grid(FIRST_BEAT, 120, anchors), purpose: 'variable-tempo beat grid (multiple anchors)' });
}

// 3) Key tracks (chord progressions + bass + quiet 120 BPM drums)
const KEYS = [[0, 'major'], [9, 'minor'], [7, 'major'], [4, 'minor'], [5, 'major'], [2, 'minor'], [10, 'major'], [6, 'minor']];
const KEY_LEN = QUICK ? 16 : 32;
for (const [tonic, mode] of KEYS) {
  const ch = stereo(KEY_LEN);
  const barSec = 2; // 120 BPM, 4/4
  for (let bar = 0; bar * barSec < KEY_LEN; bar++) {
    const chord = PROG[mode][bar % 8];
    for (const iv of chord) addTone(ch, bar * barSec, barSec, midiHz(60 + ((tonic + iv) % 12)), 0.10, 7); // triad voiced in C4..B4
    addTone(ch, bar * barSec, barSec, midiHz(36 + ((tonic + chord[0]) % 12)), 0.18, 4); // bass root in C2..B2
  }
  const drums = stereo(KEY_LEN);
  drumPattern(drums, beatsFor([{ sec: 0, bpm: 120, beatIndex: 0 }], KEY_LEN), 99 + tonic, 0.25);
  for (let c = 0; c < 2; c++) for (let i = 0; i < ch[c].length; i++) ch[c][i] += drums[c][i];
  normalize(ch, -1);
  const kn = keyName(tonic, mode);
  wavEntry(`key_${kn.replace('#', 's')}.wav`, ch, {
    kind: 'key', bpm: 120, grid: grid(0, 120), key: { tonic, mode, name: kn, camelot: camelot(tonic, mode), openKey: openKey(tonic, mode) },
    relativeKey: mode === 'major' ? keyName((tonic + 9) % 12, 'minor') : keyName((tonic + 3) % 12, 'major'),
    purpose: 'key detection (relative major/minor pairs included on purpose)',
  });
}

// 4) 1 kHz sine at -20 dBFS (both channels, in phase) → -20.0 LUFS per BS.1770 / EBU Tech 3341
{
  const len = QUICK ? 10 : 20; const ch = stereo(len); const a = dbToLin(-20);
  for (let i = 0; i < ch[0].length; i++) ch[0][i] = ch[1][i] = a * Math.sin((2 * Math.PI * 1000 * i) / SR);
  wavEntry('sine_1k_-20dBFS.wav', ch, { kind: 'loudness', lufs: -20.0, lufsTolerance: 0.5, expectedAutoGainDbAtMinus14: 6.0, toneHz: 1000, purpose: 'loudness / auto-gain / meter calibration' });
}

// 5) Silence padded: 3 s lead, 30 s music, 5 s tail
{
  const music = QUICK ? 10 : 30; const len = 3 + music + 5; const ch = stereo(len);
  const beats = beatsFor([{ sec: 3, bpm: 128, beatIndex: 0 }], 3 + music - 0.6); // stop hits 0.6 s before tail so decay ends inside the music section
  drumPattern(ch, beats, 128128); normalize(ch, -1);
  for (const c of ch) { c.fill(0, 0, 3 * SR); c.fill(0, Math.round((3 + music) * SR)); }
  wavEntry('silence_padded.wav', ch, { kind: 'silence', bpm: 128, grid: grid(3, 128), leadSilenceSec: 3, tailSilenceSec: 5, silenceToleranceSec: 0.25, purpose: 'silence detection, auto-cue to first audible sample' });
}

// 6) Stereo channel identification
{
  const len = 10; const ch = stereo(len); const a = dbToLin(-12);
  const beep = (c, t0, hz) => { for (let i = Math.round(t0 * SR); i < Math.round((t0 + 0.5) * SR); i++) ch[c][i] = a * Math.sin((2 * Math.PI * hz * i) / SR); };
  for (let t = 0; t < 3; t += 1) beep(0, t, 500);
  for (let t = 3; t < 6; t += 1) beep(1, t, 1000);
  for (let t = 6; t < 9; t += 1) { beep(0, t, 500); beep(1, t, 1000); }
  wavEntry('stereo_channel_id.wav', ch, { kind: 'stereo-id', segments: [{ fromSec: 0, toSec: 3, left: 500, right: null }, { fromSec: 3, toSec: 6, left: null, right: 1000 }, { fromSec: 6, toSec: 9, left: 500, right: 1000 }], beepSec: 0.5, levelDb: -12, purpose: 'channel order / swap / mono-sum checks' });
}

// 7) 440 Hz sine for pitch / key lock
{
  const len = QUICK ? 15 : 30; const ch = stereo(len); const a = dbToLin(-6);
  for (let i = 0; i < ch[0].length; i++) ch[0][i] = ch[1][i] = a * Math.sin((2 * Math.PI * 440 * i) / SR);
  wavEntry('sine_440.wav', ch, { kind: 'pitch', toneHz: 440, levelDb: -6, purpose: 'pitch fader / key lock / key shift (measure output frequency)' });
}

// 8) Click track (sample-exact), 120 BPM, first click at 1.000 s, downbeat clicks louder
{
  const len = QUICK ? 20 : 60; const ch = stereo(len); const clicks = [];
  for (let k = 0; 1 + k * 0.5 < len - 0.1; k++) {
    const s = Math.round((1 + k * 0.5) * SR); const g = k % 4 === 0 ? 0.9 : 0.5; clicks.push(s);
    for (let i = 0; i < 0.003 * SR; i++) { const v = g * Math.exp(-i / (0.0006 * SR)) * (i === 0 ? 1 : Math.cos((2 * Math.PI * 3000 * i) / SR)); ch[0][s + i] = v; ch[1][s + i] = v; }
  }
  wavEntry('click_120.wav', ch, { kind: 'click', bpm: 120, grid: grid(1, 120), clickSamples: clicks, clickTimesSec: clicks.map((s) => s / SR), firstClickSample: clicks[0], intervalSamples: 22050, purpose: 'cue / hot cue / quantize / latency accuracy (onsets are sample-exact)' });
}

// 9) Quadrature timecode: L = 0.5 sin(2πft), R = 0.5 cos(2πft), f = 20.5 Hz → atan2(L,R) recovers playback position
//    (mod 1/f ≈ 48.8 ms) with sub-sample precision, robust to resampling. Used for loop-seam and cue-jump accuracy.
{
  const len = QUICK ? 20 : 60; const f = 20.5; const ch = stereo(len);
  for (let i = 0; i < ch[0].length; i++) { const ph = (2 * Math.PI * f * i) / SR; ch[0][i] = 0.5 * Math.sin(ph); ch[1][i] = 0.5 * Math.cos(ph); }
  wavEntry('timecode_quadrature.wav', ch, { kind: 'timecode', toneHz: f, amplitude: 0.5, bpm: 120, grid: grid(0, 120), decode: 'pos = atan2(L, R) / (2π f) (mod 1/f)', purpose: 'sample-accurate loop seam / cue jump / rate measurement from captured output' });
}

// 10) Format / tag variants
const png = writePng(16, 16, (x, y) => [x * 16, y * 16, 128], (d) => new Uint8Array(deflateSync(d)));
writeFileSync(join(OUT, 'cover.png'), png);
const variantSrc = (() => { const ch = stereo(10); drumPattern(ch, beatsFor([{ sec: FIRST_BEAT, bpm: 124, beatIndex: 0 }], 10), 124); normalize(ch, -1); return ch; })();
const TAGS = { title: 'QA Tagged Track', artist: 'NEXUS QA', album: 'Fixture Album', genre: 'Techno', year: '2026', bpm: '124', key: 'Am', comment: 'generated by tests/fixtures/generate.mjs', track: '7' };
const UNI = { ...TAGS, title: 'Ünïcødé Tëst — 日本語', artist: 'Ärtist Ωmega' };
const idv = { kind: 'tagged', bpm: 124, grid: grid(FIRST_BEAT, 124), key: null };
wavEntry('tagged_info.wav', variantSrc, { ...idv, tags: { title: TAGS.title, artist: TAGS.artist, album: TAGS.album, genre: TAGS.genre, year: 2026, comment: TAGS.comment }, tagSource: 'RIFF LIST/INFO' },
  { info: { INAM: TAGS.title, IART: TAGS.artist, IPRD: TAGS.album, IGNR: TAGS.genre, ICRD: TAGS.year, ICMT: TAGS.comment, ITRK: TAGS.track } });
wavEntry('tagged_id3.wav', variantSrc, { ...idv, tags: { ...UNI, year: 2026, bpm: 124, key: { tonic: 9, mode: 'minor' } }, tagSource: 'RIFF "id3 " chunk (ID3v2.3, UTF-16) + APIC', hasArtwork: true },
  { info: { INAM: 'INFO title (ID3 should win)' }, id3: buildId3v23(UNI, { mime: 'image/png', data: png }) });
{
  const bytes = writeAiff(variantSrc, { sampleRate: SR, bits: 16, name: TAGS.title, author: TAGS.artist });
  emit('variant_16bit.aiff', bytes, { format: 'aiff', sampleRate: SR, channels: 2, bitDepth: 16, duration: 10, frames: variantSrc[0].length, ...idv, tags: { title: TAGS.title, artist: TAGS.artist }, tagSource: 'AIFF NAME/AUTH' });
  const b2 = writeAiff(variantSrc, { sampleRate: SR, bits: 24, id3: buildId3v23(TAGS, { mime: 'image/png', data: png }) });
  emit('tagged_id3_24bit.aiff', b2, { format: 'aiff', sampleRate: SR, channels: 2, bitDepth: 24, duration: 10, frames: variantSrc[0].length, ...idv, tags: { ...TAGS, year: 2026, bpm: 124, key: { tonic: 9, mode: 'minor' } }, tagSource: 'AIFF "ID3 " chunk', hasArtwork: true });
}
// sample-format variants (decode path)
wavEntry('variant_24bit.wav', variantSrc, { ...idv, tags: null }, { bits: 24 });
wavEntry('variant_32float.wav', variantSrc, { ...idv, tags: null }, { float: true });
wavEntry('variant_mono.wav', [variantSrc[0]], { ...idv, tags: null, note: 'mono → deck must duplicate to stereo' });
{ // 48 kHz: resynthesise at 48k so the content (and BPM) is identical in seconds
  const sr48 = 48000; const n = 10 * sr48; const ch = [new Float32Array(n), new Float32Array(n)];
  for (let i = 0; i < n; i++) { const x = (i * SR) / sr48; const i0 = Math.floor(x); const fr = x - i0; for (let c = 0; c < 2; c++) ch[c][i] = (variantSrc[c][i0] ?? 0) * (1 - fr) + (variantSrc[c][i0 + 1] ?? 0) * fr; }
  wavEntry('variant_48k_24bit.wav', ch, { ...idv, tags: null, note: 'linear-interp resample of the 44.1k source (fine for BPM; not for null tests)' }, { bits: 24, sampleRate: sr48 });
}
// pure-JS FLAC (verbatim) – valid without external tools
emit('tagged_native.flac', writeFlac(variantSrc, { sampleRate: SR, bits: 16, comments: { TITLE: TAGS.title, ARTIST: TAGS.artist, ALBUM: TAGS.album, GENRE: TAGS.genre, DATE: TAGS.year, BPM: TAGS.bpm, INITIALKEY: TAGS.key, COMMENT: TAGS.comment, TRACKNUMBER: TAGS.track }, picture: { mime: 'image/png', data: png, width: 16, height: 16 } }),
  { format: 'flac', sampleRate: SR, channels: 2, bitDepth: 16, duration: 10, frames: variantSrc[0].length, ...idv, tags: { ...TAGS, year: 2026, bpm: 124, key: { tonic: 9, mode: 'minor' } }, tagSource: 'Vorbis comments + PICTURE (verbatim FLAC written by audio-io.mjs)', hasArtwork: true });
// robustness: broken files
{
  const good = writeWav(variantSrc, { sampleRate: SR });
  emit('broken_truncated.wav', good.slice(0, 44 + 4410 * 4 + 3), { format: 'wav', kind: 'broken', expect: 'imports or fails gracefully; header claims 10 s but only ~0.1 s present; no uncaught errors' });
  const rnd = mulberry32(42); const junk = new Uint8Array(64 * 1024).map(() => Math.floor(rnd() * 256));
  emit('broken_random.mp3', junk, { format: 'mp3', kind: 'broken', expect: 'import rejected or marked as error; no uncaught errors; app stays responsive' });
  emit('empty.wav', new Uint8Array(0), { format: 'wav', kind: 'broken', expect: 'rejected gracefully' });
}

// 11) Real codecs via ffmpeg (optional)
const ff = NO_FFMPEG ? { status: 1 } : spawnSync('ffmpeg', ['-hide_banner', '-version'], { encoding: 'utf8' });
const hasFfmpeg = ff.status === 0;
truth.ffmpeg = hasFfmpeg ? (ff.stdout.split('\n')[0] || 'ffmpeg') : null;
if (hasFfmpeg) {
  const src = join(OUT, 'tagged_info.wav'); const cover = join(OUT, 'cover.png');
  const keySrc = join(OUT, `key_Am.wav`);
  const meta = (t) => ['-metadata', `title=${t.title}`, '-metadata', `artist=${t.artist}`, '-metadata', `album=${t.album}`, '-metadata', `genre=${t.genre}`, '-metadata', `date=${t.year}`, '-metadata', `comment=${t.comment}`, '-metadata', `track=${t.track}`];
  // Truth tags per job: ffmpeg writes 'comment' to MP3 as TXXX:comment (not COMM), and MP4 has no BPM/key atoms here.
  const tt = (t, extra = {}) => ({ title: t.title, artist: t.artist, album: t.album, genre: t.genre, year: 2026, track: 7, ...extra });
  const AM = { tonic: 9, mode: 'minor' };
  const jobs = [
    { name: 'tagged.mp3', args: ['-i', src, '-i', cover, '-map', '0:a', '-map', '1:v', '-c:a', 'libmp3lame', '-b:a', '192k', '-c:v', 'copy', '-id3v2_version', '3', '-disposition:v', 'attached_pic', ...meta(UNI), '-metadata', 'TBPM=124', '-metadata', 'TKEY=Am'], codec: 'mp3', art: true, tags: tt(UNI, { bpm: 124, key: AM }) },
    { name: 'tagged_vbr.mp3', args: ['-i', src, '-c:a', 'libmp3lame', '-q:a', '4', '-id3v2_version', '4', ...meta(TAGS), '-metadata', 'TBPM=124'], codec: 'mp3-vbr-id3v24', tags: tt(TAGS, { bpm: 124 }) },
    { name: 'tagged_ffmpeg.flac', args: ['-i', src, '-i', cover, '-map', '0:a', '-map', '1:v', '-c:a', 'flac', '-c:v', 'copy', '-disposition:v', 'attached_pic', ...meta(TAGS), '-metadata', 'BPM=124', '-metadata', 'INITIALKEY=Am'], codec: 'flac', art: true, tags: tt(TAGS, { bpm: 124, key: AM, comment: TAGS.comment }) },
    { name: 'tagged.m4a', args: ['-i', src, '-i', cover, '-map', '0:a', '-map', '1:v', '-c:a', 'aac', '-b:a', '192k', '-c:v', 'copy', '-disposition:v', 'attached_pic', ...meta(TAGS)], codec: 'aac', art: true, tags: tt(TAGS, { comment: TAGS.comment }) },
    { name: 'tagged.ogg', args: ['-i', src, '-c:a', 'libvorbis', '-q:a', '5', ...meta(TAGS), '-metadata', 'BPM=124', '-metadata', 'INITIALKEY=Am'], codec: 'vorbis', tags: tt(TAGS, { bpm: 124, key: AM, comment: TAGS.comment }) },
    { name: 'tagged.opus', args: ['-i', src, '-c:a', 'libopus', '-b:a', '128k', ...meta(TAGS)], codec: 'opus', tags: tt(TAGS, { comment: TAGS.comment }) },
    { name: 'key_Am.mp3', args: ['-i', keySrc, '-c:a', 'libmp3lame', '-b:a', '256k', '-id3v2_version', '3', '-metadata', 'title=Key A minor', '-metadata', 'TKEY=Am', '-metadata', 'TBPM=120'], codec: 'mp3', from: 'key_Am.wav', tags: { title: 'Key A minor', bpm: 120, key: AM } },
    { name: 'drums_128.mp3', args: ['-i', join(OUT, 'drums_128.wav'), '-c:a', 'libmp3lame', '-b:a', '320k', '-id3v2_version', '3', '-metadata', 'title=Drums 128', '-metadata', 'TBPM=128'], codec: 'mp3', from: 'drums_128.wav', tags: { title: 'Drums 128', bpm: 128 } },
  ];
  for (const j of jobs) {
    const out = join(OUT, j.name); if (existsSync(out)) rmSync(out);
    const r = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...j.args, out], { encoding: 'utf8' });
    if (r.status !== 0) { truth.notes.push(`ffmpeg failed for ${j.name}: ${r.stderr.trim().slice(0, 300)}`); continue; }
    const base = j.from ? truth.files[j.from] : truth.files['tagged_info.wav'];
    const bytes = readFileSync(out);
    truth.files[j.name] = {
      bytes: bytes.length, format: j.name.split('.').pop(), codec: j.codec, lossy: !/flac/.test(j.codec), transcodedFrom: j.from ?? 'tagged_info.wav',
      kind: base.kind, bpm: base.bpm, key: base.key ?? null, grid: base.grid, duration: base.duration, durationTolerance: 0.06,
      tags: j.tags,
      hasArtwork: !!j.art, note: /mp3|aac/.test(j.codec) ? 'lossy codec: encoder delay may shift grid by up to ~50 ms unless the decoder honours gapless info' : undefined,
    };
    written.push(j.name);
  }
} else {
  truth.notes.push('ffmpeg not found (or --no-ffmpeg): MP3/M4A/OGG/Opus fixtures NOT generated. Real-codec fixtures are required for full import coverage — install ffmpeg and re-run.');
}

// ───────────── verify everything we wrote ─────────────
let problems = 0;
for (const name of written) {
  const t = truth.files[name]; if (t.kind === 'broken') continue;
  const bytes = new Uint8Array(readFileSync(join(OUT, name)));
  try {
    if (t.format === 'wav') {
      const w = parseWav(bytes);
      const ok = w.fmt.sampleRate === t.sampleRate && w.fmt.channels === t.channels && w.frames === t.frames && w.fmt.bits === t.bitDepth && !w.truncated && w.riffSize === bytes.length - 8;
      if (!ok) throw new Error(`header mismatch ${JSON.stringify({ sr: w.fmt.sampleRate, ch: w.fmt.channels, frames: w.frames, bits: w.fmt.bits })}`);
      if (t.tags && t.tagSource?.startsWith('RIFF LIST') && w.info.INAM !== t.tags.title) throw new Error('INFO title mismatch');
      if (t.tagSource?.includes('id3') && w.id3?.frames.TIT2 !== t.tags.title) throw new Error(`id3 title mismatch: ${w.id3?.frames.TIT2}`);
    } else if (t.format === 'aiff') {
      const a = parseAiff(bytes);
      if (a.comm.sampleRate !== t.sampleRate || a.comm.frames !== t.frames || a.comm.bits !== t.bitDepth) throw new Error('AIFF header mismatch ' + JSON.stringify(a.comm));
      if (t.tagSource?.includes('ID3') && a.id3?.frames.TBPM !== '124') throw new Error('AIFF ID3 mismatch');
    } else if (name === 'tagged_native.flac') {
      const f = parseFlac(bytes);
      if (f.sampleRate !== SR || f.frames !== t.frames || f.comments.TITLE !== t.tags.title) throw new Error('FLAC header mismatch');
    }
    if (hasFfmpeg) { // independent decode check
      const r = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,sample_rate,channels:format=duration', '-of', 'json', join(OUT, name)], { encoding: 'utf8' });
      if (r.status !== 0) throw new Error('ffprobe failed: ' + r.stderr.trim());
      const pj = JSON.parse(r.stdout); const dur = +pj.format.duration;
      if (Math.abs(dur - t.duration) > (t.durationTolerance ?? 0.002)) throw new Error(`ffprobe duration ${dur} vs truth ${t.duration}`);
      const dec = spawnSync('ffmpeg', ['-v', 'error', '-i', join(OUT, name), '-f', 'null', '-'], { encoding: 'utf8' });
      if (dec.status !== 0 || dec.stderr.trim()) throw new Error('ffmpeg full decode reported: ' + dec.stderr.trim().slice(0, 200));
      t.ffprobe = { duration: dur, codec: pj.streams.find((s) => s.codec_name && s.codec_name !== 'png')?.codec_name };
      if (/mp3$/.test(name)) { const id3 = parseId3v2(bytes); t.ffprobe.id3 = id3 ? { version: id3.version, frames: Object.keys(id3.frames) } : null; }
    }
  } catch (e) { problems++; console.error(`✗ ${name}: ${e.message}`); t.verifyError = e.message; continue; }
  t.verified = hasFfmpeg ? 'own-parser+ffprobe+ffmpeg-decode' : 'own-parser';
}
writeFileSync(join(OUT, 'truth.json'), JSON.stringify(truth, null, 1));
const total = written.reduce((s, n) => s + truth.files[n].bytes, 0);
console.log(`fixtures: ${written.length} files, ${(total / 1e6).toFixed(1)} MB → ${OUT}`);
console.log(`ffmpeg: ${hasFfmpeg ? 'yes' : 'no'}; verification problems: ${problems}`);
for (const n of truth.notes) console.log('note:', n);
process.exit(problems ? 1 : 0);
