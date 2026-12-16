import { describe, expect, it } from 'vitest';
import { ANALYSIS_VERSION, analyzePcm } from '../../../src/dsp/analyze';
import { addTone, drumTrack, NOTE_FREQ } from './signals';

/** 128 BPM, 0.5 s lead-in silence, 32-bar quiet intro (hats + pads), 32-bar "drop" (kicks), 1 s tail silence, A minor pads. */
function song() {
  const sr = 44100;
  const bpm = 128;
  const T = 60 / bpm;
  const lead = 0.5;
  const introBars = 32, dropBars = 32;
  const seconds = lead + (introBars + dropBars) * 4 * T + 1;
  const x = new Float32Array(Math.ceil(seconds * sr));
  const drop = drumTrack({ bpm, seconds: lead + (introBars + dropBars) * 4 * T, offset: lead, hats: '8th', accent: true, sr });
  const introEnd = Math.round((lead + introBars * 4 * T) * sr);
  for (let i = 0; i < drop.x.length; i++) x[i] = i < introEnd ? 0 : drop.x[i];
  // intro: quiet hats on every beat so the grid exists from the start
  const intro = drumTrack({ bpm, seconds: lead + introBars * 4 * T, offset: lead, sound: 'click', sr });
  for (let i = 0; i < intro.x.length; i++) x[i] += 0.3 * intro.x[i];
  const chords = [[57, 60, 64], [62, 65, 69], [64, 68, 71], [57, 60, 64]]; // Am Dm E Am
  for (let bar = 0; bar < introBars + dropBars; bar++) {
    for (const m of chords[bar % 4]) addTone(x, sr, lead + bar * 4 * T, 4 * T, NOTE_FREQ(m), 0.05, 5);
  }
  return { pcm: { sampleRate: sr, channels: [x, x.slice()], length: x.length, duration: x.length / sr }, bpm, lead, T };
}

describe('analyzePcm (full pipeline on a synthetic song)', () => {
  const { pcm, bpm, lead } = song();
  const r = analyzePcm(pcm);

  it('fills every AnalysisResult field consistently', () => {
    expect(r.version).toBe(ANALYSIS_VERSION);
    expect(r.duration).toBeCloseTo(pcm.duration, 6);
    expect(r.bpm).toBe(bpm);
    expect(r.bpmConfidence).toBeGreaterThan(0.7);
    expect(r.beatGrid.anchors).toHaveLength(1);
    // anchor = first grid beat at/after 0 s (here one beat before the music starts)
    const T = 60 / bpm;
    const k = Math.round((lead - r.beatGrid.anchors[0].sec) / T);
    expect(Math.abs(r.beatGrid.anchors[0].sec + k * T - lead)).toBeLessThan(0.01);
    expect(r.key).toEqual({ tonic: 9, mode: 'minor' });
    expect(r.keyConfidence).toBeGreaterThan(0.3);
    expect(r.lufs).toBeLessThan(-3);
    expect(r.lufs).toBeGreaterThan(-40);
    expect(r.peakDb).toBeLessThanOrEqual(0.5);
    expect(r.autoGainDb).toBeCloseTo(Math.max(-18, Math.min(18, -14 - r.lufs)), 1);
    expect(r.silence.startSec).toBeCloseTo(lead, 1);
    expect(pcm.duration - r.silence.endSec).toBeGreaterThan(0.5);
    expect(r.energy).toBeGreaterThan(0);
    expect(r.energy).toBeLessThanOrEqual(1);
    expect(r.waveform.peak.length).toBe(Math.ceil(pcm.duration * 150));
  });

  it('downbeat on the accented beat / chord change', () => {
    const k = Math.round((lead - r.beatGrid.anchors[0].sec) / (60 / bpm)); // grid index of the first bar
    expect(r.beatGrid.downbeatPhase).toBe(k % 4);
  });

  it('phrases: cover the track, sit on 8/16/32-bar boundaries, quiet intro then drop', () => {
    expect(r.phrases.length).toBeGreaterThanOrEqual(2);
    expect(r.phrases[0].startSec).toBe(0);
    expect(r.phrases[r.phrases.length - 1].endSec).toBeCloseTo(pcm.duration, 6);
    for (let i = 1; i < r.phrases.length; i++) expect(r.phrases[i].startSec).toBeCloseTo(r.phrases[i - 1].endSec, 6);
    for (const p of r.phrases.slice(0, -1)) expect([8, 16, 32]).toContain(p.bars);
    expect(r.phrases[0].kind).toBe('intro');
    const drop = r.phrases.find((p) => p.kind === 'drop');
    expect(drop).toBeDefined();
    // the drop starts at bar 32 (±1 beat)
    expect(Math.abs(drop!.startSec - (lead + 32 * 4 * 60 / bpm))).toBeLessThan(60 / bpm);
    expect(drop!.energy).toBeGreaterThan(r.phrases[0].energy);
  });
});

describe('performance', () => {
  it('6-minute stereo 44.1 kHz track analyses in well under 10 s', () => {
    const sr = 44100;
    const { x } = drumTrack({ bpm: 126, seconds: 360, hats: '16th', snare: true, sr });
    for (let bar = 0; bar < 360 / (4 * 60 / 126); bar++) addTone(x, sr, bar * 4 * 60 / 126, 4 * 60 / 126, NOTE_FREQ(57 + (bar % 4) * 2), 0.05, 4);
    const pcm = { sampleRate: sr, channels: [x, x.slice()], length: x.length, duration: 360 };
    const t0 = performance.now();
    const r = analyzePcm(pcm);
    const ms = performance.now() - t0;
    console.log(`[perf] 6-min stereo analysis: ${ms.toFixed(0)} ms`, r.details.timingsMs);
    expect(r.bpm).toBe(126);
    expect(ms).toBeLessThan(10000);
  }, 60000);
});
