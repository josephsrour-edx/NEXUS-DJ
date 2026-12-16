import { describe, expect, it } from 'vitest';
import {
  DECK, DECK_FLAG, DECKS_OFFSET, ENGINE_STATE, HEADER, METER, METER_SLOT, METERS_OFFSET, RECORDER, RECORDER_OFFSET,
  SAMPLER, SAMPLER_OFFSET, TELEMETRY_SIZE, TelemetryLayoutError, TelemetryWriter, applyDeckTelemetry, createTelemetry,
  masterClockFromTelemetry, readTelemetry, toMixerMeters, validateTelemetry,
} from '../../../native/bridge/protocol';
import type { DeckState } from '../../../src/core/types';

const fieldSizes = (block: Record<string, number>, sizes: Record<string, number>) =>
  Object.entries(block).filter(([k]) => k !== 'SIZE').map(([k, off]) => ({ k, off, size: sizes[k] ?? 4 }));

function checkBlock(block: Record<string, number>, sizes: Record<string, number>) {
  const fields = fieldSizes(block, sizes).sort((a, b) => a.off - b.off);
  let end = 0;
  for (const f of fields) {
    expect(f.off % Math.min(f.size, 8), `${f.k} aligned`).toBe(0);
    expect(f.off, `${f.k} does not overlap`).toBeGreaterThanOrEqual(end);
    end = f.off + f.size;
  }
  expect(end).toBeLessThanOrEqual(block.SIZE!);
}

describe('telemetry layout', () => {
  it('has the documented fixed offsets and size', () => {
    expect(HEADER.SIZE).toBe(64);
    expect(DECKS_OFFSET).toBe(64);
    expect(METERS_OFFSET).toBe(320);
    expect(RECORDER_OFFSET).toBe(536);
    expect(SAMPLER_OFFSET).toBe(568);
    expect(TELEMETRY_SIZE).toBe(640);
    expect(TELEMETRY_SIZE % 8).toBe(0);
  });

  it('fields are aligned and non-overlapping', () => {
    checkBlock(HEADER, { layoutVersion: 2, headerSize: 2, engineTimeSec: 8, framesRendered: 8 });
    checkBlock(DECK, { position: 8, slipPosition: 8, loopIn: 8, loopOut: 8, playState: 1, beatInBar: 1, flags: 2 });
    checkBlock(METER, {});
    checkBlock(RECORDER, { elapsedSec: 8, bytesWritten: 8 });
    expect(SAMPLER.progress + 16 * 4).toBeLessThanOrEqual(SAMPLER.SIZE);
    expect(DECKS_OFFSET % 8).toBe(0);
    expect(RECORDER_OFFSET % 8).toBe(0);
  });
});

describe('writer / reader round trip', () => {
  const make = (shared: boolean) => (shared ? new SharedArrayBuffer(TELEMETRY_SIZE) : new ArrayBuffer(TELEMETRY_SIZE));

  for (const shared of [true, false]) {
    it(`round-trips all blocks (${shared ? 'SharedArrayBuffer' : 'ArrayBuffer copy'})`, () => {
      const buf = make(shared);
      const w = new TelemetryWriter(buf);
      w.begin();
      w.header({ engineTimeSec: 12.5, framesRendered: 551250, sampleRate: 44100, dspLoad: 0.25, dropouts: 3, bufferFrames: 128,
        outputLatencySec: 0.0058, inputLatencySec: 0.004, engineState: ENGINE_STATE.running, flags: 1 });
      w.deck({ deck: 2, position: 61.25, slipPosition: null, loopIn: 60, loopOut: 62, loopBeats: 4, rate: 1.02, bpm: 124.44,
        beatPhase: 0.5, beatInBar: 3, keyShift: -1, pitchFader: 0.25, loadSerial: 7, playState: 'playing',
        flags: DECK_FLAG.keyLock | DECK_FLAG.isMaster | DECK_FLAG.loopActive });
      w.meter(METER_SLOT.master, { peakL: 0.9, peakR: 1.1, rmsL: 0.3, rmsR: 0.35, clip: true });
      w.recorder({ elapsedSec: 3600.5, bytesWritten: 5_000_000_000, diskQueueFill: 0.1, droppedFrames: 0, remainingSec: null });
      w.sampler(0b101, [0.5, 0, 0.25]);
      w.end();

      validateTelemetry(buf);
      const t = createTelemetry();
      expect(readTelemetry(buf, t)).toBe(true);
      expect(t.seq).toBe(2);
      expect(t.engineTimeSec).toBe(12.5);
      expect(t.framesRendered).toBe(551250);
      expect(t.sampleRate).toBe(44100);
      expect(t.dspLoad).toBeCloseTo(0.25);
      expect(t.dropouts).toBe(3);
      expect(t.bufferFrames).toBe(128);
      expect(t.engineState).toBe(ENGINE_STATE.running);
      const d = t.decks[2]!;
      expect(d.position).toBe(61.25);
      expect(d.slipPosition).toBeNull();
      expect(d.loopIn).toBe(60);
      expect(d.loopOut).toBe(62);
      expect(d.loopBeats).toBe(4);
      expect(d.rate).toBeCloseTo(1.02, 5);
      expect(d.bpm).toBeCloseTo(124.44, 3);
      expect(d.beatInBar).toBe(3);
      expect(d.playState).toBe('playing');
      expect(d.loadSerial).toBe(7);
      expect(t.decks[0]!.playState).toBe('empty');
      const m = toMixerMeters(t).master;
      expect(m.peakR).toBeCloseTo(1.1, 5);
      expect(m.clip).toBe(true);
      expect(t.recorder.bytesWritten).toBe(5_000_000_000);
      expect(t.recorder.remainingSec).toBeNull();
      expect(t.sampler.playingMask).toBe(5);
      expect(t.sampler.progress[2]).toBeCloseTo(0.25);
    });
  }

  it('rejects a torn read while the writer is mid-update', () => {
    const buf = new SharedArrayBuffer(TELEMETRY_SIZE);
    const w = new TelemetryWriter(buf);
    w.begin(); // seq odd, never ended
    expect(readTelemetry(buf, createTelemetry(), 3)).toBe(false);
    w.end();
    expect(readTelemetry(buf, createTelemetry())).toBe(true);
  });

  it('validates magic, version and size', () => {
    expect(() => validateTelemetry(new ArrayBuffer(16))).toThrow(TelemetryLayoutError);
    expect(() => validateTelemetry(new ArrayBuffer(TELEMETRY_SIZE))).toThrow(/magic/);
    const buf = new ArrayBuffer(TELEMETRY_SIZE);
    new TelemetryWriter(buf);
    new DataView(buf).setUint16(HEADER.layoutVersion, 99, true);
    expect(() => validateTelemetry(buf)).toThrow(/layout 99/);
  });
});

describe('deck state overlay', () => {
  const base = (): DeckState => ({
    deck: 1, trackId: 't', playState: 'stopped', position: 0, duration: 300, rate: 1, pitchFader: 0, tempoRange: 10,
    keyLock: false, keyShift: 0, originalBpm: 120, bpm: 120, sync: false, isMaster: false, quantize: false, slip: false,
    slipPosition: null, reverse: false, jogMode: 'vinyl', jogTouched: false, cuePoint: 0,
    loop: { active: false, inSec: null, outSec: null, beats: null, roll: false }, beatPhase: 0, beatInBar: 0,
    endWarning: false, censor: false,
  });

  it('applies continuous fields and flags, ignores stale load serial', () => {
    const buf = new ArrayBuffer(TELEMETRY_SIZE);
    const w = new TelemetryWriter(buf);
    w.begin();
    w.deck({ deck: 1, position: 10, slipPosition: 12, loopIn: 8, loopOut: 9, loopBeats: 1, rate: 1.06, bpm: 127.2, beatPhase: 0.1,
      beatInBar: 2, keyShift: 0, pitchFader: 0.6, loadSerial: 4, playState: 'playing',
      flags: DECK_FLAG.slip | DECK_FLAG.loopActive | DECK_FLAG.loopRoll | DECK_FLAG.isMaster });
    w.end();
    const t = createTelemetry();
    readTelemetry(buf, t);
    const s = base();
    applyDeckTelemetry(s, t.decks[1]!, 3);
    expect(s.position).toBe(0); // stale serial: untouched
    applyDeckTelemetry(s, t.decks[1]!, 4);
    expect(s.position).toBe(10);
    expect(s.slip).toBe(true);
    expect(s.slipPosition).toBe(12);
    expect(s.loop).toEqual({ active: true, inSec: 8, outSec: 9, beats: 1, roll: true });
    expect(s.duration).toBe(300); // discrete field kept
    const mc = masterClockFromTelemetry(t);
    expect(mc?.deck).toBe(1);
    expect(mc?.bpm).toBeCloseTo(127.2, 3);
  });
});
