/**
 * NEXUS DJ — Stage B telemetry block: EXACT binary layout of the shared
 * memory region the native real-time audio thread writes and the renderer
 * reads (meters, deck positions, engine load).
 *
 * The same layout is mirrored in C++ (see native/engine/ARCHITECTURE.md §6,
 * `struct NxTelemetry`, with static_asserts on every offset). Any change here
 * MUST bump TELEMETRY_LAYOUT_VERSION and the C++ mirror together.
 *
 * Rules
 *  - Little-endian (all Stage B targets: x86-64, arm64 are LE).
 *  - Every field is naturally aligned; f64 at 8-byte offsets.
 *  - "null" numeric values are encoded as NaN (f32/f64).
 *  - Single writer (RT audio thread), any number of readers.
 *  - Consistency via a seqlock: writer makes `seq` odd, writes the payload,
 *    then makes it even again (release ordering). Readers copy and retry if
 *    `seq` was odd or changed. Readers never block the writer.
 *  - Published at most once per audio callback and rate-limited by the engine
 *    to >= 1 ms between publications (so readers at 60–240 Hz rarely retry).
 *
 * Transport: either (a) a SharedArrayBuffer view of the OS shared-memory
 * segment (not possible in Electron renderers because of the V8 memory cage —
 * see docs/native/STAGE_B_PLAN.md §4.3), or (b) a seqlock-consistent COPY of
 * the segment delivered into a renderer-owned ArrayBuffer at frame rate.
 * `readTelemetry` works on both.
 */
import type { DeckId, DeckState, MeterReading, MixerMeters, PlayState } from '../../src/core/types';

export const TELEMETRY_MAGIC = 0x4a44584e; // 'NXDJ' read as LE u32
export const TELEMETRY_LAYOUT_VERSION = 1;
export const TELEMETRY_DECKS = 4;
export const TELEMETRY_SAMPLER_SLOTS = 16;

/** Meter slot order inside the meter array. */
export const METER_SLOT = {
  ch1: 0, ch2: 1, ch3: 2, ch4: 3, master: 4, booth: 5, phones: 6, sampler: 7, recorder: 8,
} as const;
export const TELEMETRY_METERS = 9;

/** Engine state enum (u32 at HEADER.engineState). */
export const ENGINE_STATE = { stopped: 0, running: 1, deviceLost: 2, recovering: 3, error: 4 } as const;
export type EngineStateCode = (typeof ENGINE_STATE)[keyof typeof ENGINE_STATE];

/** PlayState enum (u8 at DECK.playState). Order is part of the ABI. */
export const PLAY_STATES: readonly PlayState[] = ['empty', 'loading', 'stopped', 'playing', 'cueing'];

/** Deck flag bits (u16 at DECK.flags). */
export const DECK_FLAG = {
  keyLock: 1 << 0,
  sync: 1 << 1,
  isMaster: 1 << 2,
  quantize: 1 << 3,
  slip: 1 << 4,
  reverse: 1 << 5,
  jogTouched: 1 << 6,
  endWarning: 1 << 7,
  censor: 1 << 8,
  loopActive: 1 << 9,
  loopRoll: 1 << 10,
} as const;

/** Header flag bits (u32 at HEADER.flags). */
export const HEADER_FLAG = { recording: 1 << 0, recorderPaused: 1 << 1, exclusiveMode: 1 << 2, clipAny: 1 << 3 } as const;

// ───────────── Offsets (bytes) ─────────────
/** Header: 64 bytes at offset 0. */
export const HEADER = {
  magic: 0, // u32
  layoutVersion: 4, // u16
  headerSize: 6, // u16 (= 64)
  totalSize: 8, // u32
  seq: 12, // i32 seqlock counter (Atomics)
  engineTimeSec: 16, // f64 engine monotonic clock at publication
  framesRendered: 24, // f64 total frames rendered since stream start
  sampleRate: 32, // f32
  dspLoad: 36, // f32 0..1 (callback time / buffer period, smoothed)
  dropouts: 40, // u32 cumulative xruns/overloads
  bufferFrames: 44, // u32 current device buffer size
  outputLatencySec: 48, // f32 device + buffer + safety offset
  inputLatencySec: 52, // f32
  engineState: 56, // u32 ENGINE_STATE
  flags: 60, // u32 HEADER_FLAG
  SIZE: 64,
} as const;

/** Per-deck block: 64 bytes, 4 decks starting at DECKS_OFFSET. */
export const DECK = {
  position: 0, // f64 audible position (s), latency-compensated
  slipPosition: 8, // f64 or NaN
  loopIn: 16, // f64 or NaN
  loopOut: 24, // f64 or NaN
  rate: 32, // f32 tempo multiplier incl. bend+sync
  bpm: 36, // f32 effective bpm or NaN
  beatPhase: 40, // f32 0..1
  keyShift: 44, // f32 semitones
  pitchFader: 48, // f32 -1..1
  loadSerial: 52, // u32 increments on every load/unload (stale-data guard)
  playState: 56, // u8 index into PLAY_STATES
  beatInBar: 57, // u8
  flags: 58, // u16 DECK_FLAG
  loopBeats: 60, // f32 or NaN
  SIZE: 64,
} as const;
export const DECKS_OFFSET = HEADER.SIZE; // 64

/** Meter block: 24 bytes each. Linear amplitude, peak = max|x| in the last 1/60 s window with engine-side ballistics. */
export const METER = { peakL: 0, peakR: 4, rmsL: 8, rmsR: 12, clip: 16 /* u32: bit0 L, bit1 R (latched 1 s) */, reserved: 20, SIZE: 24 } as const;
export const METERS_OFFSET = DECKS_OFFSET + TELEMETRY_DECKS * DECK.SIZE; // 320

/** Recorder block: 32 bytes. */
export const RECORDER = {
  elapsedSec: 0, // f64
  bytesWritten: 8, // f64 (exceeds 2^32 on long sets)
  diskQueueFill: 16, // f32 0..1 fill of the RT→writer ring (overflow risk indicator)
  droppedFrames: 20, // u32 frames lost because the writer fell behind
  remainingSec: 24, // f32 or NaN (free disk space / byte rate)
  reserved: 28,
  SIZE: 32,
} as const;
export const RECORDER_OFFSET = METERS_OFFSET + TELEMETRY_METERS * METER.SIZE; // 536

/** Sampler block: u32 playing mask + 16 × f32 progress (0..1) + pad = 72 bytes. */
export const SAMPLER = { playingMask: 0, progress: 4, SIZE: 72 } as const;
export const SAMPLER_OFFSET = RECORDER_OFFSET + RECORDER.SIZE; // 568

export const TELEMETRY_SIZE = SAMPLER_OFFSET + SAMPLER.SIZE; // 640

// ───────────── Decoded (reader-side) shape ─────────────
export interface DeckTelemetry {
  deck: DeckId;
  position: number;
  slipPosition: number | null;
  loopIn: number | null;
  loopOut: number | null;
  loopBeats: number | null;
  rate: number;
  bpm: number | null;
  beatPhase: number;
  beatInBar: number;
  keyShift: number;
  pitchFader: number;
  loadSerial: number;
  playState: PlayState;
  flags: number;
}

export interface Telemetry {
  seq: number;
  engineTimeSec: number;
  framesRendered: number;
  sampleRate: number;
  dspLoad: number;
  dropouts: number;
  bufferFrames: number;
  outputLatencySec: number;
  inputLatencySec: number;
  engineState: EngineStateCode;
  flags: number;
  decks: DeckTelemetry[];
  /** Indexed by METER_SLOT. */
  meters: MeterReading[];
  recorder: { elapsedSec: number; bytesWritten: number; diskQueueFill: number; droppedFrames: number; remainingSec: number | null };
  sampler: { playingMask: number; progress: number[] };
}

/** Pre-allocate a Telemetry object so per-frame reads allocate nothing. */
export function createTelemetry(): Telemetry {
  const meter = (): MeterReading => ({ peakL: 0, peakR: 0, rmsL: 0, rmsR: 0, clip: false });
  return {
    seq: 0, engineTimeSec: 0, framesRendered: 0, sampleRate: 0, dspLoad: 0, dropouts: 0, bufferFrames: 0,
    outputLatencySec: 0, inputLatencySec: 0, engineState: ENGINE_STATE.stopped, flags: 0,
    decks: [0, 1, 2, 3].map((d) => ({
      deck: d as DeckId, position: 0, slipPosition: null, loopIn: null, loopOut: null, loopBeats: null, rate: 1, bpm: null,
      beatPhase: 0, beatInBar: 0, keyShift: 0, pitchFader: 0, loadSerial: 0, playState: 'empty' as PlayState, flags: 0,
    })),
    meters: Array.from({ length: TELEMETRY_METERS }, meter),
    recorder: { elapsedSec: 0, bytesWritten: 0, diskQueueFill: 0, droppedFrames: 0, remainingSec: null },
    sampler: { playingMask: 0, progress: new Array<number>(TELEMETRY_SAMPLER_SLOTS).fill(0) },
  };
}

const nn = (v: number): number | null => (Number.isNaN(v) ? null : v);

export class TelemetryLayoutError extends Error {
  constructor(msg: string) { super(msg); this.name = 'TelemetryLayoutError'; }
}

/** Validate magic / version / size. Call once when a buffer is (re)attached. */
export function validateTelemetry(buf: ArrayBufferLike): void {
  if (buf.byteLength < TELEMETRY_SIZE) throw new TelemetryLayoutError(`telemetry buffer too small: ${buf.byteLength} < ${TELEMETRY_SIZE}`);
  const dv = new DataView(buf);
  if (dv.getUint32(HEADER.magic, true) !== TELEMETRY_MAGIC) throw new TelemetryLayoutError('bad telemetry magic');
  const ver = dv.getUint16(HEADER.layoutVersion, true);
  if (ver !== TELEMETRY_LAYOUT_VERSION) throw new TelemetryLayoutError(`telemetry layout ${ver} != ${TELEMETRY_LAYOUT_VERSION}`);
  if (dv.getUint32(HEADER.totalSize, true) !== TELEMETRY_SIZE) throw new TelemetryLayoutError('telemetry size mismatch');
}

function decode(dv: DataView, out: Telemetry): void {
  out.engineTimeSec = dv.getFloat64(HEADER.engineTimeSec, true);
  out.framesRendered = dv.getFloat64(HEADER.framesRendered, true);
  out.sampleRate = dv.getFloat32(HEADER.sampleRate, true);
  out.dspLoad = dv.getFloat32(HEADER.dspLoad, true);
  out.dropouts = dv.getUint32(HEADER.dropouts, true);
  out.bufferFrames = dv.getUint32(HEADER.bufferFrames, true);
  out.outputLatencySec = dv.getFloat32(HEADER.outputLatencySec, true);
  out.inputLatencySec = dv.getFloat32(HEADER.inputLatencySec, true);
  out.engineState = dv.getUint32(HEADER.engineState, true) as EngineStateCode;
  out.flags = dv.getUint32(HEADER.flags, true);
  for (let d = 0; d < TELEMETRY_DECKS; d++) {
    const b = DECKS_OFFSET + d * DECK.SIZE;
    const t = out.decks[d]!;
    t.position = dv.getFloat64(b + DECK.position, true);
    t.slipPosition = nn(dv.getFloat64(b + DECK.slipPosition, true));
    t.loopIn = nn(dv.getFloat64(b + DECK.loopIn, true));
    t.loopOut = nn(dv.getFloat64(b + DECK.loopOut, true));
    t.rate = dv.getFloat32(b + DECK.rate, true);
    t.bpm = nn(dv.getFloat32(b + DECK.bpm, true));
    t.beatPhase = dv.getFloat32(b + DECK.beatPhase, true);
    t.keyShift = dv.getFloat32(b + DECK.keyShift, true);
    t.pitchFader = dv.getFloat32(b + DECK.pitchFader, true);
    t.loadSerial = dv.getUint32(b + DECK.loadSerial, true);
    t.playState = PLAY_STATES[dv.getUint8(b + DECK.playState)] ?? 'empty';
    t.beatInBar = dv.getUint8(b + DECK.beatInBar);
    t.flags = dv.getUint16(b + DECK.flags, true);
    t.loopBeats = nn(dv.getFloat32(b + DECK.loopBeats, true));
  }
  for (let m = 0; m < TELEMETRY_METERS; m++) {
    const b = METERS_OFFSET + m * METER.SIZE;
    const r = out.meters[m]!;
    r.peakL = dv.getFloat32(b + METER.peakL, true);
    r.peakR = dv.getFloat32(b + METER.peakR, true);
    r.rmsL = dv.getFloat32(b + METER.rmsL, true);
    r.rmsR = dv.getFloat32(b + METER.rmsR, true);
    r.clip = dv.getUint32(b + METER.clip, true) !== 0;
  }
  const rb = RECORDER_OFFSET;
  out.recorder.elapsedSec = dv.getFloat64(rb + RECORDER.elapsedSec, true);
  out.recorder.bytesWritten = dv.getFloat64(rb + RECORDER.bytesWritten, true);
  out.recorder.diskQueueFill = dv.getFloat32(rb + RECORDER.diskQueueFill, true);
  out.recorder.droppedFrames = dv.getUint32(rb + RECORDER.droppedFrames, true);
  out.recorder.remainingSec = nn(dv.getFloat32(rb + RECORDER.remainingSec, true));
  out.sampler.playingMask = dv.getUint32(SAMPLER_OFFSET + SAMPLER.playingMask, true);
  for (let s = 0; s < TELEMETRY_SAMPLER_SLOTS; s++) out.sampler.progress[s] = dv.getFloat32(SAMPLER_OFFSET + SAMPLER.progress + s * 4, true);
}

/**
 * Seqlock read into a pre-allocated `out`. Returns false if a consistent
 * snapshot could not be obtained within `maxRetries` (writer mid-update each
 * time); `out` then holds the last torn attempt and should be ignored.
 */
export function readTelemetry(buf: ArrayBufferLike, out: Telemetry, maxRetries = 4): boolean {
  const dv = new DataView(buf);
  const seqView = new Int32Array(buf, HEADER.seq, 1);
  for (let i = 0; i <= maxRetries; i++) {
    const s1 = Atomics.load(seqView, 0);
    if (s1 & 1) continue;
    decode(dv, out);
    const s2 = Atomics.load(seqView, 0);
    if (s1 === s2) { out.seq = s1; return true; }
  }
  return false;
}

/**
 * Reference writer. The production writer is C++ (RT thread). This TS writer
 * exists so the layout is executable and testable, and so a mock native
 * engine (tests / Stage A dev harness) can produce real frames.
 */
export class TelemetryWriter {
  readonly dv: DataView;
  private readonly seq: Int32Array;
  constructor(readonly buffer: ArrayBufferLike) {
    if (buffer.byteLength < TELEMETRY_SIZE) throw new TelemetryLayoutError('buffer too small');
    this.dv = new DataView(buffer);
    this.seq = new Int32Array(buffer, HEADER.seq, 1);
    this.dv.setUint32(HEADER.magic, TELEMETRY_MAGIC, true);
    this.dv.setUint16(HEADER.layoutVersion, TELEMETRY_LAYOUT_VERSION, true);
    this.dv.setUint16(HEADER.headerSize, HEADER.SIZE, true);
    this.dv.setUint32(HEADER.totalSize, TELEMETRY_SIZE, true);
  }
  /** Begin a write (seq becomes odd). */
  begin(): void { Atomics.add(this.seq, 0, 1); }
  /** End a write (seq becomes even). */
  end(): void { Atomics.add(this.seq, 0, 1); }

  header(h: Partial<Omit<Telemetry, 'decks' | 'meters' | 'recorder' | 'sampler' | 'seq'>>): void {
    const dv = this.dv;
    if (h.engineTimeSec !== undefined) dv.setFloat64(HEADER.engineTimeSec, h.engineTimeSec, true);
    if (h.framesRendered !== undefined) dv.setFloat64(HEADER.framesRendered, h.framesRendered, true);
    if (h.sampleRate !== undefined) dv.setFloat32(HEADER.sampleRate, h.sampleRate, true);
    if (h.dspLoad !== undefined) dv.setFloat32(HEADER.dspLoad, h.dspLoad, true);
    if (h.dropouts !== undefined) dv.setUint32(HEADER.dropouts, h.dropouts, true);
    if (h.bufferFrames !== undefined) dv.setUint32(HEADER.bufferFrames, h.bufferFrames, true);
    if (h.outputLatencySec !== undefined) dv.setFloat32(HEADER.outputLatencySec, h.outputLatencySec, true);
    if (h.inputLatencySec !== undefined) dv.setFloat32(HEADER.inputLatencySec, h.inputLatencySec, true);
    if (h.engineState !== undefined) dv.setUint32(HEADER.engineState, h.engineState, true);
    if (h.flags !== undefined) dv.setUint32(HEADER.flags, h.flags, true);
  }

  deck(t: Omit<DeckTelemetry, 'deck'> & { deck: DeckId }): void {
    const dv = this.dv; const b = DECKS_OFFSET + t.deck * DECK.SIZE;
    dv.setFloat64(b + DECK.position, t.position, true);
    dv.setFloat64(b + DECK.slipPosition, t.slipPosition ?? NaN, true);
    dv.setFloat64(b + DECK.loopIn, t.loopIn ?? NaN, true);
    dv.setFloat64(b + DECK.loopOut, t.loopOut ?? NaN, true);
    dv.setFloat32(b + DECK.rate, t.rate, true);
    dv.setFloat32(b + DECK.bpm, t.bpm ?? NaN, true);
    dv.setFloat32(b + DECK.beatPhase, t.beatPhase, true);
    dv.setFloat32(b + DECK.keyShift, t.keyShift, true);
    dv.setFloat32(b + DECK.pitchFader, t.pitchFader, true);
    dv.setUint32(b + DECK.loadSerial, t.loadSerial >>> 0, true);
    const ps = PLAY_STATES.indexOf(t.playState);
    dv.setUint8(b + DECK.playState, ps < 0 ? 0 : ps);
    dv.setUint8(b + DECK.beatInBar, t.beatInBar);
    dv.setUint16(b + DECK.flags, t.flags, true);
    dv.setFloat32(b + DECK.loopBeats, t.loopBeats ?? NaN, true);
  }

  meter(slot: number, m: MeterReading, clipBits = m.clip ? 3 : 0): void {
    const dv = this.dv; const b = METERS_OFFSET + slot * METER.SIZE;
    dv.setFloat32(b + METER.peakL, m.peakL, true);
    dv.setFloat32(b + METER.peakR, m.peakR, true);
    dv.setFloat32(b + METER.rmsL, m.rmsL, true);
    dv.setFloat32(b + METER.rmsR, m.rmsR, true);
    dv.setUint32(b + METER.clip, clipBits, true);
  }

  recorder(r: Telemetry['recorder']): void {
    const dv = this.dv; const b = RECORDER_OFFSET;
    dv.setFloat64(b + RECORDER.elapsedSec, r.elapsedSec, true);
    dv.setFloat64(b + RECORDER.bytesWritten, r.bytesWritten, true);
    dv.setFloat32(b + RECORDER.diskQueueFill, r.diskQueueFill, true);
    dv.setUint32(b + RECORDER.droppedFrames, r.droppedFrames >>> 0, true);
    dv.setFloat32(b + RECORDER.remainingSec, r.remainingSec ?? NaN, true);
  }

  sampler(playingMask: number, progress: ArrayLike<number>): void {
    this.dv.setUint32(SAMPLER_OFFSET + SAMPLER.playingMask, playingMask >>> 0, true);
    for (let s = 0; s < TELEMETRY_SAMPLER_SLOTS; s++) this.dv.setFloat32(SAMPLER_OFFSET + SAMPLER.progress + s * 4, progress[s] ?? 0, true);
  }
}

/** View a Telemetry meter array in the IMixer.getMeters() shape (shares the MeterReading objects; allocates only the wrapper). */
export function toMixerMeters(t: Telemetry): MixerMeters {
  const m = t.meters;
  return {
    channels: [m[METER_SLOT.ch1]!, m[METER_SLOT.ch2]!, m[METER_SLOT.ch3]!, m[METER_SLOT.ch4]!],
    master: m[METER_SLOT.master]!,
    booth: m[METER_SLOT.booth]!,
    phones: m[METER_SLOT.phones]!,
    sampler: m[METER_SLOT.sampler]!,
  };
}

/**
 * Overlay continuous telemetry onto the event-driven DeckState mirror
 * (mutates and returns `target`; no allocation). Discrete fields
 * (trackId, cuePoint, tempoRange, jogMode, duration…) come from
 * `state.deck` events; continuous ones from telemetry. Telemetry from a
 * previous load (loadSerial mismatch) is ignored.
 */
export function applyDeckTelemetry(target: DeckState, t: DeckTelemetry, expectedLoadSerial: number): DeckState {
  if (t.loadSerial !== expectedLoadSerial) return target;
  target.position = t.position;
  target.rate = t.rate;
  target.bpm = t.bpm;
  target.beatPhase = t.beatPhase;
  target.beatInBar = t.beatInBar;
  target.keyShift = t.keyShift;
  target.pitchFader = t.pitchFader;
  target.slipPosition = t.slipPosition;
  target.playState = t.playState;
  const f = t.flags;
  target.keyLock = (f & DECK_FLAG.keyLock) !== 0;
  target.sync = (f & DECK_FLAG.sync) !== 0;
  target.isMaster = (f & DECK_FLAG.isMaster) !== 0;
  target.quantize = (f & DECK_FLAG.quantize) !== 0;
  target.slip = (f & DECK_FLAG.slip) !== 0;
  target.reverse = (f & DECK_FLAG.reverse) !== 0;
  target.jogTouched = (f & DECK_FLAG.jogTouched) !== 0;
  target.endWarning = (f & DECK_FLAG.endWarning) !== 0;
  target.censor = (f & DECK_FLAG.censor) !== 0;
  const loop = target.loop;
  loop.active = (f & DECK_FLAG.loopActive) !== 0;
  loop.roll = (f & DECK_FLAG.loopRoll) !== 0;
  loop.inSec = t.loopIn;
  loop.outSec = t.loopOut;
  loop.beats = t.loopBeats;
  return target;
}

/** Master clock as IAudioEngine.getMasterClock() reports it, derived from telemetry. */
export function masterClockFromTelemetry(t: Telemetry): { bpm: number; deck: DeckId | null; beatPhase: number } | null {
  for (const d of t.decks) {
    if ((d.flags & DECK_FLAG.isMaster) !== 0 && d.bpm !== null) return { bpm: d.bpm, deck: d.deck, beatPhase: d.beatPhase };
  }
  return null;
}
