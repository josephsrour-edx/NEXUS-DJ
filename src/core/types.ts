/**
 * NEXUS DJ — SHARED CONTRACTS (single source of truth).
 *
 * Owned by the Principal Architect. Module owners MUST NOT change these
 * types without coordination; extend by adding optional fields or new types
 * in your own module. Every cross-module call goes through an interface here.
 *
 * Units: time in SECONDS (float) unless the name says otherwise; gains are
 * linear unless suffixed Db; normalized controls are 0..1 or -1..1 as noted.
 */

// ───────────────────────────── Identity ─────────────────────────────
export type DeckId = 0 | 1 | 2 | 3;
export const DECK_IDS: readonly DeckId[] = [0, 1, 2, 3];
export type TrackId = string; // stable UUID; survives file moves
export type ChannelId = DeckId; // mixer channel n is fed by deck n by default

// ───────────────────────────── PCM ─────────────────────────────
/** Decoded, de-interleaved audio. Transferable between threads. */
export interface PcmData {
  sampleRate: number;
  /** 1 or 2 channels; mono sources are duplicated to stereo by the deck. */
  channels: Float32Array[];
  length: number; // frames
  duration: number; // seconds
}

// ───────────────────────────── Stems ─────────────────────────────
/** User-facing stems, in UI order. `melody` = everything that is not vocals, drums or bass. */
export const STEM_NAMES = ['vocals', 'drums', 'bass', 'melody'] as const;
export type StemName = (typeof STEM_NAMES)[number];
/**
 * Separated stems of one track, sample-aligned with the deck's PCM (same rate and length).
 * Only vocals, drums and bass are stored (16-bit, `scale` = value of one LSB); `melody` is the
 * residual mix − vocals − drums − bass, so all stems at unity reproduce the original bit-exactly.
 * Index 0..2 of L/R = vocals, drums, bass.
 */
export interface StemPcm {
  sampleRate: number;
  length: number;
  scale: number;
  L: Int16Array[];
  R: Int16Array[];
}
/** Per-deck stem status, for the UI. */
export interface StemDeckState {
  status: 'none' | 'queued' | 'separating' | 'ready' | 'error' | 'unavailable';
  /** 0..1 while separating. */
  progress: number;
  /** Gain per stem (0..1, STEM_NAMES order). 0 = muted. */
  gains: number[];
  /** Mute flags (STEM_NAMES order); a muted stem keeps its gain for un-mute. */
  muted: boolean[];
  error?: string;
}

// ───────────────────────────── Analysis ─────────────────────────────
/** Beat grid. Constant tempo = one anchor. Variable tempo = several anchors. */
export interface BeatGridAnchor {
  /** Position of a beat, seconds from track start. */
  sec: number;
  /** Tempo from this anchor until the next one. */
  bpm: number;
  /** Absolute beat number at this anchor (beat 0 = first grid beat). */
  beatIndex: number;
}
export interface BeatGrid {
  anchors: BeatGridAnchor[]; // sorted by sec, length >= 1
  beatsPerBar: number; // usually 4
  /** beatIndex (mod beatsPerBar) that is a downbeat ("1"). */
  downbeatPhase: number;
  /** User edited -> analysis must not overwrite. */
  locked?: boolean;
}

export type KeyNotation = 'camelot' | 'openkey' | 'musical';
/** Key as pitch class 0..11 (C=0) + mode. */
export interface MusicalKey {
  tonic: number;
  mode: 'major' | 'minor';
}

export interface Phrase {
  startSec: number;
  endSec: number;
  bars: number;
  /** Coarse label from energy segmentation. */
  kind: 'intro' | 'verse' | 'build' | 'drop' | 'break' | 'outro' | 'unknown';
  energy: number; // 0..1
}

/**
 * Waveform summary. One "point" per (1 / pointsPerSecond) seconds.
 * All arrays are the same length; values 0..255.
 * low/mid/high are band energies used for RGB colouring
 * (low ≈ <250 Hz, mid ≈ 250–4 kHz, high ≈ >4 kHz).
 */
export interface WaveformData {
  pointsPerSecond: number; // detailed resolution, e.g. 150
  peak: Uint8Array; // max |sample|
  rms: Uint8Array;
  low: Uint8Array;
  mid: Uint8Array;
  high: Uint8Array;
}

export interface AnalysisResult {
  version: number; // bump when algorithms change -> re-analyse
  duration: number;
  bpm: number;
  bpmConfidence: number; // 0..1
  beatGrid: BeatGrid;
  key: MusicalKey | null;
  keyConfidence: number;
  /** Integrated loudness (approx. EBU R128, LUFS) */
  lufs: number;
  /** Sample peak, dBFS */
  peakDb: number;
  /** Suggested gain (dB) to reach the reference loudness (-14 LUFS default). */
  autoGainDb: number;
  /** Leading / trailing silence */
  silence: { startSec: number; endSec: number };
  phrases: Phrase[];
  /** Per-second energy 0..1 (for track-level energy rating). */
  energy: number;
  waveform: WaveformData;
}

export type AnalysisStage = 'decode' | 'waveform' | 'tempo' | 'key' | 'loudness' | 'phrase' | 'done';
export interface AnalysisProgress {
  trackId: TrackId;
  stage: AnalysisStage;
  progress: number; // 0..1
}

/**
 * Beat-grid mode. 'constant' (default): one tempo for the whole track, like
 * Rekordbox "Normal" / Traktor / Serato. 'dynamic': the grid may change tempo
 * where the music really drifts (live drummers, old records).
 */
export type GridMode = 'constant' | 'dynamic';
/** 'auto' snaps to the whole number when within 0.03 BPM, else 0.01; 'whole' always rounds; 'exact' keeps 0.01. */
export type BpmRounding = 'auto' | 'whole' | 'exact';

/** Per-analysis options (all optional; defaults = DEFAULT_ANALYSIS_SETTINGS). */
export interface AnalyzeRequestOptions {
  bpmRange?: [number, number];
  gridMode?: GridMode;
  bpmRounding?: BpmRounding;
}

/** User-facing analysis preferences (persisted as library setting 'analysis'). */
export interface AnalysisSettings {
  bpmRange: [number, number];
  gridMode: GridMode;
  bpmRounding: BpmRounding;
  /** Analyse tracks automatically when they are imported. */
  autoAnalyze: boolean;
}

export const DEFAULT_ANALYSIS_SETTINGS: AnalysisSettings = {
  bpmRange: [70, 180],
  gridMode: 'constant',
  bpmRounding: 'auto',
  autoAnalyze: true,
};

/** Implemented by dsp/ (runs in Web Workers). */
export interface IAnalyzer {
  analyze(
    trackId: TrackId,
    pcm: PcmData,
    opts?: { onProgress?: (p: AnalysisProgress) => void } & AnalyzeRequestOptions,
  ): Promise<AnalysisResult>;
  cancel(trackId: TrackId): void;
  /** Waveform only (fast path for quick display while full analysis runs). */
  waveform(pcm: PcmData, pointsPerSecond?: number): Promise<WaveformData>;
  dispose(): void;
}

// ───────────────────────────── Cues / loops ─────────────────────────────
export type CueKind = 'hot' | 'memory' | 'loop';
export interface CuePoint {
  id: string;
  kind: CueKind;
  /** hot cue slot 0..7 (kind=hot, or a saved loop assigned to a pad) */
  slot?: number;
  sec: number;
  /** loops only */
  endSec?: number;
  color: string; // #rrggbb
  label?: string;
}

// ───────────────────────────── Library ─────────────────────────────
export interface TrackRecord {
  id: TrackId;
  /** How to get the audio back. */
  source: TrackSource;
  title: string;
  artist: string;
  album: string;
  genre: string;
  year: number | null;
  comment: string;
  rating: number; // 0..5
  colorTag: string | null;
  /** Tag-provided values (used until analysis replaces / user overrides). */
  bpm: number | null;
  key: MusicalKey | null;
  duration: number | null;
  artworkId: string | null; // key into artwork store
  fileName: string;
  fileSize: number;
  fileLastModified: number;
  /** Content fingerprint (hash of size + sampled bytes) for duplicate / relink detection. */
  fingerprint: string;
  format: string; // mp3, wav, flac, ...
  addedAt: number;
  lastPlayedAt: number | null;
  playCount: number;
  analysisStatus: 'none' | 'queued' | 'running' | 'done' | 'error';
  analysisError?: string;
  missing: boolean;
  /** User overrides win over analysis. */
  userBpm?: number | null;
  userKey?: MusicalKey | null;
}

export type TrackSource =
  | { kind: 'handle'; handleId: string; path: string } // File System Access API handle stored in IDB
  | { kind: 'blob'; blobId: string } // copy stored in IDB (fallback when FS Access unavailable)
  | { kind: 'native'; path: string }; // Stage B (desktop): absolute file path

export interface PlaylistNode {
  id: string;
  parentId: string | null; // folder id
  kind: 'folder' | 'playlist' | 'smart';
  name: string;
  order: number;
  trackIds?: TrackId[]; // playlist
  rules?: SmartRules; // smart
}

export type SmartField =
  | 'title' | 'artist' | 'album' | 'genre' | 'year' | 'bpm' | 'key' | 'rating'
  | 'colorTag' | 'comment' | 'addedAt' | 'lastPlayedAt' | 'playCount' | 'duration' | 'format';
export type SmartOp =
  | 'contains' | 'notContains' | 'is' | 'isNot' | 'gt' | 'lt' | 'between'
  | 'inLastDays' | 'keyCompatible';
export interface SmartRule { field: SmartField; op: SmartOp; value: unknown; value2?: unknown }
export interface SmartRules { match: 'all' | 'any'; rules: SmartRule[]; limit?: number; sort?: { field: SmartField; dir: 'asc' | 'desc' } }

export interface HistoryEntry { id: string; trackId: TrackId; deck: DeckId; playedAt: number; sessionId: string }

export interface TrackQuery {
  text?: string;
  playlistId?: string;
  sort?: { field: SmartField; dir: 'asc' | 'desc' };
  filter?: SmartRules;
  limit?: number;
  offset?: number;
}

/** Implemented by library/. All methods are async and IndexedDB-backed. */
export interface ILibrary {
  init(): Promise<void>;
  // import
  importFiles(files: File[] | FileSystemFileHandle[], opts?: { onProgress?: (done: number, total: number) => void }): Promise<TrackRecord[]>;
  importDirectory(dir: FileSystemDirectoryHandle, opts?: { onProgress?: (done: number, total: number) => void }): Promise<TrackRecord[]>;
  // tracks
  getTrack(id: TrackId): Promise<TrackRecord | undefined>;
  queryTracks(q: TrackQuery): Promise<{ tracks: TrackRecord[]; total: number }>;
  updateTrack(id: TrackId, patch: Partial<TrackRecord>): Promise<TrackRecord>;
  /** Removes from library only; never deletes user files. */
  removeTracks(ids: TrackId[]): Promise<void>;
  /** Returns a File/Blob for decoding. Throws MissingFileError if unavailable. */
  getAudioBlob(id: TrackId): Promise<Blob>;
  getArtworkUrl(artworkId: string): Promise<string | null>;
  // analysis + cues + grids (persisted per track)
  getAnalysis(id: TrackId): Promise<AnalysisResult | undefined>;
  saveAnalysis(id: TrackId, a: AnalysisResult): Promise<void>;
  getCues(id: TrackId): Promise<CuePoint[]>;
  saveCues(id: TrackId, cues: CuePoint[]): Promise<void>;
  saveBeatGrid(id: TrackId, grid: BeatGrid): Promise<void>;
  // playlists
  listPlaylists(): Promise<PlaylistNode[]>;
  createPlaylist(node: Omit<PlaylistNode, 'id' | 'order'>): Promise<PlaylistNode>;
  updatePlaylist(id: string, patch: Partial<PlaylistNode>): Promise<PlaylistNode>;
  deletePlaylist(id: string): Promise<void>;
  addToPlaylist(id: string, trackIds: TrackId[], index?: number): Promise<void>;
  removeFromPlaylist(id: string, trackIds: TrackId[]): Promise<void>;
  // history
  recordPlay(trackId: TrackId, deck: DeckId): Promise<void>;
  getHistory(limit?: number): Promise<HistoryEntry[]>;
  // maintenance
  findDuplicates(): Promise<TrackId[][]>;
  checkMissing(): Promise<TrackId[]>;
  relink(id: TrackId, file: File | FileSystemFileHandle): Promise<TrackRecord>;
  /** Scan a folder and auto-relink missing tracks by fingerprint/name. */
  relinkFromDirectory(dir: FileSystemDirectoryHandle): Promise<number>;
  backup(reason: 'auto' | 'manual'): Promise<{ id: string; createdAt: number; bytes: number }>;
  listBackups(): Promise<{ id: string; createdAt: number; bytes: number; reason: string }[]>;
  restoreBackup(id: string): Promise<void>;
  exportLibrary(): Promise<Blob>; // JSON
  importLibrary(blob: Blob): Promise<void>;
  checkIntegrity(): Promise<{ ok: boolean; problems: string[]; repaired: number }>;
  // generic key/value settings (UI layout, audio prefs, keyboard map, fx presets...)
  getSetting<T>(key: string): Promise<T | undefined>;
  setSetting<T>(key: string, value: T): Promise<void>;
  on(ev: 'changed', cb: (e: { kind: 'tracks' | 'playlists' | 'history'; ids?: string[] }) => void): () => void;
}

export class MissingFileError extends Error {
  constructor(public trackId: TrackId) { super(`Audio file for track ${trackId} is missing`); this.name = 'MissingFileError'; }
}

// ───────────────────────────── Deck engine ─────────────────────────────
export type TempoRange = 6 | 10 | 16 | 25 | 50 | 100; // ±%
export type JogMode = 'vinyl' | 'cdj';
export type PlayState = 'empty' | 'loading' | 'stopped' | 'playing' | 'cueing';

export interface LoopState {
  active: boolean;
  inSec: number | null;
  outSec: number | null;
  /** If created as beat loop / auto loop */
  beats: number | null;
  roll: boolean; // loop roll (slip-style, released returns)
}

/** Snapshot published by the engine (~60 Hz). Immutable to consumers. */
export interface DeckState {
  deck: DeckId;
  trackId: TrackId | null;
  playState: PlayState;
  position: number; // seconds, audible position
  duration: number;
  /** Tempo multiplier currently applied (1 = original). Includes pitch bend + sync. */
  rate: number;
  /** Pitch fader value, -1..1 (scaled by tempoRange). */
  pitchFader: number;
  tempoRange: TempoRange;
  keyLock: boolean; // master tempo
  /** Key shift in semitones (key shift / key sync). */
  keyShift: number;
  originalBpm: number | null; // grid bpm at current position
  bpm: number | null; // effective bpm = originalBpm * rate
  sync: boolean;
  isMaster: boolean;
  quantize: boolean;
  slip: boolean;
  slipPosition: number | null; // where we'd be if not slipping
  reverse: boolean;
  jogMode: JogMode;
  jogTouched: boolean;
  cuePoint: number; // main (temporary) cue
  loop: LoopState;
  /** Beat phase 0..1 within current beat, and bar position (for UI phase meter). */
  beatPhase: number;
  beatInBar: number; // 0..beatsPerBar-1
  endWarning: boolean; // < 30 s remaining
  censor: boolean;
}

export interface DeckLoadInfo {
  trackId: TrackId;
  pcm: PcmData;
  analysis?: AnalysisResult; // may arrive later via setAnalysis
  cues?: CuePoint[];
}

/** Per-deck controller. Implemented by audio/. */
export interface IDeck {
  readonly id: DeckId;
  getState(): DeckState;
  load(info: DeckLoadInfo): Promise<void>;
  unload(): void;
  setAnalysis(a: AnalysisResult): void;
  setBeatGrid(g: BeatGrid): void;
  getBeatGrid(): BeatGrid | null;
  getWaveform(): WaveformData | null;
  getCues(): CuePoint[];
  // transport
  play(): void;
  pause(): void;
  togglePlay(): void;
  /** CDJ-style cue button: down/up semantics (preview while held when paused). */
  cue(down: boolean): void;
  setCuePoint(sec?: number): void; // default: current (quantized if on)
  seek(sec: number): void;
  restart(): void;
  setReverse(on: boolean): void;
  /** Brake (stopSec = time to stop) and spin-back/start (startSec = time to speed up). */
  brake(stopSec: number): void;
  setStartTime(sec: number): void; // vinyl start ramp (0 = instant)
  // tempo
  setPitchFader(v: number): void; // -1..1
  setTempoRange(r: TempoRange): void;
  pitchBend(amount: number): void; // -1..1 temporary (0 = release)
  setKeyLock(on: boolean): void;
  setKeyShift(semitones: number): void;
  setBpm(bpm: number): void; // sets fader to hit target bpm
  // sync
  setSync(on: boolean): void;
  setMaster(): void;
  setQuantize(on: boolean): void;
  beatJump(beats: number): void; // +/- beats, keeps phase
  // jog
  setJogMode(m: JogMode): void;
  jogTouch(touched: boolean): void;
  /** delta in revolutions (1 = full platter turn, 33⅓ rpm reference = 1.8 s of audio). */
  jogTurn(deltaRevolutions: number): void;
  /** Search mode (shift+jog): fast seek. */
  jogSearch(deltaRevolutions: number): void;
  // cues & loops
  hotCue(slot: number, down: boolean): void; // set if empty / jump if set (gate-play when paused)
  deleteHotCue(slot: number): void;
  addMemoryCue(): CuePoint | null;
  jumpToCue(id: string): void;
  deleteCue(id: string): void;
  loopIn(): void;
  loopOut(): void;
  reloop(): void; // toggle exit/re-enter
  exitLoop(): void;
  autoLoop(beats: number): void; // toggles if same size active
  loopHalve(): void;
  loopDouble(): void;
  loopMove(beats: number): void;
  loopRoll(beats: number, down: boolean): void;
  saveLoop(slot?: number): CuePoint | null;
  setSlip(on: boolean): void;
  setCensor(on: boolean): void;
  // stems (optional: a deck without stem support ignores them)
  /** Attach separated stems for the loaded track (must match its length/rate), or null to drop them. */
  setStems?(stems: StemPcm | null): void;
  hasStems?(): boolean;
  /** Stem gain 0..1 (de-zippered on the audio thread). */
  setStemGain?(stem: StemName, gain: number): void;
  setStemMute?(stem: StemName, muted: boolean): void;
  getStemMix?(): { gains: number[]; muted: boolean[] };
  on(ev: 'state' | 'loaded' | 'cues' | 'grid' | 'stems', cb: () => void): () => void;
}

// ───────────────────────────── Mixer ─────────────────────────────
export type XfAssign = 'A' | 'B' | 'THRU';
export interface ChannelState {
  trim: number; // dB, -inf..+12 (UI range -24..+12)
  eqHigh: number; // -1..1 (−1 = kill, 0 = flat, +1 = +6 dB)
  eqMid: number;
  eqLow: number;
  killHigh: boolean;
  killMid: boolean;
  killLow: boolean;
  /** Bipolar colour filter: -1 = full LPF, 0 = off, +1 = full HPF */
  filter: number;
  filterResonance: number; // 0..1
  fader: number; // 0..1
  cue: boolean; // headphone PFL
  xfAssign: XfAssign;
  /** Input source: the deck, the sampler, or an external input. */
  input: { kind: 'deck'; deck: DeckId } | { kind: 'sampler' } | { kind: 'external'; inputIndex: number };
}

export type XfCurve = 'smooth' | 'linear' | 'sharp' | 'cut';
export interface MasterState {
  crossfader: number; // -1 (A) .. +1 (B)
  xfCurve: XfCurve;
  /** Continuous curve control 0..1 (overrides preset when set). */
  xfCurveAmount: number;
  xfReverse: boolean;
  masterVolume: number; // 0..1 (unity at 0.8 ≈ 0 dB)
  boothVolume: number;
  phonesVolume: number;
  phonesMix: number; // 0 = cue only, 1 = master only
  phonesSplit: boolean; // cue in L, master in R
  limiter: boolean;
  monoMaster: boolean;
  micVolume: number;
  micEnabled: boolean;
}

export interface MeterReading { peakL: number; peakR: number; rmsL: number; rmsR: number; clip: boolean } // linear 0..1+

export interface MixerMeters {
  channels: MeterReading[]; // 4
  master: MeterReading;
  booth: MeterReading;
  phones: MeterReading;
  sampler: MeterReading;
}

export interface IMixer {
  getChannel(ch: ChannelId): ChannelState;
  setChannel(ch: ChannelId, patch: Partial<ChannelState>): void;
  getMaster(): MasterState;
  setMaster(patch: Partial<MasterState>): void;
  getMeters(): MixerMeters; // cheap, pull at frame rate
  on(ev: 'change', cb: () => void): () => void;
}

// ───────────────────────────── Effects ─────────────────────────────
export type FxType =
  | 'echo' | 'delay' | 'pingpong' | 'reverb' | 'flanger' | 'phaser' | 'chorus'
  | 'hpf' | 'lpf' | 'distortion' | 'bitcrush' | 'noise' | 'roll' | 'trans'
  | 'brake' | 'echoFreeze' | 'spiral' | 'none';

export interface FxParamDescriptor { id: string; label: string; min: number; max: number; default: number; unit?: string }
export interface FxDescriptor { type: FxType; label: string; beatSynced: boolean; params: FxParamDescriptor[] }

/** Destination of an FX unit. */
export type FxTarget = { kind: 'channel'; ch: ChannelId } | { kind: 'master' } | { kind: 'sampler' };

export interface FxSlotState { type: FxType; params: Record<string, number>; on: boolean }
export interface FxUnitState {
  unit: number; // 0..1 (FX1, FX2)
  slots: FxSlotState[]; // chain of up to 3
  targets: FxTarget[];
  dryWet: number; // 0..1
  beats: number; // beat-length multiplier for time-based FX (1/8 .. 32)
  /** BPM source: deck id, or 'master' */
  bpmSource: DeckId | 'master';
  enabled: boolean;
  postFader: boolean;
}

export interface FxPreset { id: string; name: string; unit: Omit<FxUnitState, 'unit' | 'targets' | 'enabled'> }

export interface IEffects {
  readonly descriptors: FxDescriptor[];
  getUnit(unit: number): FxUnitState;
  setUnit(unit: number, patch: Partial<Omit<FxUnitState, 'slots'>>): void;
  setSlot(unit: number, slot: number, patch: Partial<FxSlotState>): void;
  /** Momentary beat FX (e.g. hold-to-engage). */
  momentary(unit: number, down: boolean): void;
  on(ev: 'change', cb: () => void): () => void;
}

// ───────────────────────────── Sampler ─────────────────────────────
export interface SamplerSlotState {
  slot: number; // 0..15
  name: string | null;
  loaded: boolean;
  playing: boolean;
  mode: 'oneshot' | 'loop' | 'gate';
  volume: number; // 0..1
  pitch: number; // semitones -12..12
  sync: boolean; // stretch to master BPM
  bpm: number | null;
  color: string;
}
export interface ISampler {
  getSlots(): SamplerSlotState[];
  loadSlot(slot: number, pcm: PcmData, name: string, bpm?: number | null): void;
  clearSlot(slot: number): void;
  trigger(slot: number, down: boolean): void;
  stop(slot: number): void;
  setSlot(slot: number, patch: Partial<Pick<SamplerSlotState, 'mode' | 'volume' | 'pitch' | 'sync' | 'color'>>): void;
  /** Record master output into a slot for N beats (practical sampler recording). */
  recordToSlot(slot: number, beats: number): Promise<void>;
  setOutputChannel(ch: ChannelId | 'sampler'): void;
  setMasterVolume(v: number): void;
  on(ev: 'change', cb: () => void): () => void;
}

// ───────────────────────────── Recorder ─────────────────────────────
export type RecordFormat = 'wav16' | 'wav24' | 'wav32f' | 'mp3';
export interface RecorderState {
  recording: boolean;
  paused: boolean;
  elapsedSec: number;
  bytes: number;
  format: RecordFormat;
  mp3Bitrate: number;
  level: MeterReading;
  /** Estimated remaining storage (navigator.storage.estimate) in seconds at current format. */
  remainingSec: number | null;
  fileName: string | null;
  error: string | null;
}
export interface IRecorder {
  getState(): RecorderState;
  start(opts: { format: RecordFormat; mp3Bitrate?: number; fileName?: string; source?: 'master' | 'booth' }): Promise<void>;
  pause(): void;
  resume(): void;
  /** Finalises; returns file. Chunks are persisted while recording so a crash can be recovered. */
  stop(): Promise<{ blob: Blob; fileName: string }>;
  listRecoverable(): Promise<{ id: string; startedAt: number; bytes: number }[]>;
  recover(id: string): Promise<{ blob: Blob; fileName: string }>;
  on(ev: 'change', cb: () => void): () => void;
}

// ───────────────────────────── Audio engine ─────────────────────────────
export interface AudioOutputRouting {
  /** Device for the main context (browser: setSinkId id; '' = default). */
  deviceId: string;
  /** Output channel pairs on a multichannel device (0-based stereo pair index). */
  masterPair: number;
  boothPair: number | null;
  phonesPair: number | null;
  /** Browser fallback: send headphones to a second device via a second sink. */
  phonesDeviceId: string | null;
  /** Per-deck direct outs (external mixer mode). null = via internal mixer. */
  deckDirectPairs: (number | null)[] | null;
}

export interface AudioSettings {
  sampleRate: number | null; // null = device default
  latencyHint: 'interactive' | 'balanced' | 'playback' | number; // seconds when number
  routing: AudioOutputRouting;
  inputDeviceId: string | null; // mic / external
}

export interface AudioDeviceInfo { id: string; label: string; kind: 'output' | 'input'; maxChannels?: number }

export interface EngineStats {
  sampleRate: number;
  baseLatency: number; // s
  outputLatency: number; // s
  maxChannels: number;
  /** Render-quantum overruns / glitches detected by the watchdog. */
  dropouts: number;
  /** Audio-thread load 0..1 (estimated from worklet processing time). */
  dspLoad: number;
  state: AudioContextState | 'device-lost';
  backend: 'webaudio' | 'native';
}

/**
 * Top-level audio engine. Browser implementation = WebAudio + AudioWorklet.
 * Stage B native implementation (CoreAudio/ASIO/WASAPI) implements the same
 * interface behind an IPC bridge, so UI/controller code never changes.
 */
export interface IAudioEngine {
  init(settings?: Partial<AudioSettings>): Promise<void>;
  /** Must be called from a user gesture in browsers. */
  resume(): Promise<void>;
  readonly decks: readonly IDeck[];
  readonly mixer: IMixer;
  readonly effects: IEffects;
  readonly sampler: ISampler;
  readonly recorder: IRecorder;
  /** Decode compressed audio into PCM (off the audio thread). */
  decode(data: ArrayBuffer): Promise<PcmData>;
  getSettings(): AudioSettings;
  applySettings(s: Partial<AudioSettings>): Promise<void>;
  listDevices(): Promise<AudioDeviceInfo[]>;
  getStats(): EngineStats;
  /** Master tempo source for sync (bpm + beat phase). */
  getMasterClock(): { bpm: number; deck: DeckId | null; beatPhase: number } | null;
  /** MIDI clock out / external sync hooks. */
  on(ev: 'stats' | 'device-change' | 'error', cb: (e?: unknown) => void): () => void;
  dispose(): Promise<void>;
}

// ───────────────────────────── Control surface (mapping targets) ─────────────────────────────
/**
 * Every controllable function in the app is a Control with a string id.
 * MIDI, HID, keyboard and on-screen UI ALL drive the app through the
 * ControlRegistry, so any physical control can be mapped to any function.
 *
 * Id grammar: `<group>.<index?>.<name>` e.g.
 *   deck.1.play, deck.3.hotcue.5, deck.2.jog, mixer.4.eq.low,
 *   mixer.xfader, fx.1.slot.2.param.1, sampler.7.trigger, app.browser.scroll
 * Deck/channel/fx/sampler indices in ids are 1-BASED (user-facing).
 */
export type ControlId = string;

export type ControlKind =
  | 'trigger' // fires on press (value 1); release ignored
  | 'momentary' // press = 1, release = 0 (hold-to-engage)
  | 'toggle' // flips on press; has boolean feedback
  | 'absolute' // continuous 0..1 (faders, knobs); bipolar controls map 0.5 to centre
  | 'relative' // signed delta steps (encoders, browse knob)
  | 'jog'; // signed delta in revolutions + touch

export interface ControlDescriptor {
  id: ControlId;
  label: string;
  group: 'deck' | 'mixer' | 'fx' | 'sampler' | 'pads' | 'browser' | 'recorder' | 'app';
  kind: ControlKind;
  /** For absolute: whether the value is bipolar (centre detent at 0.5). */
  bipolar?: boolean;
  /** Feedback available (LEDs / motor faders) via getValue + subscribe */
  feedback?: boolean;
}

/** Normalised input delivered to a control. */
export interface ControlInput {
  /**
   * trigger/momentary/toggle: 1 = pressed, 0 = released.
   * absolute: 0..1. relative: signed steps. jog: signed revolutions.
   */
  value: number;
  /** jog touch state, when the source supports it */
  touch?: boolean;
  /** Fine/coarse hint (e.g. shift held) */
  fine?: boolean;
  source: 'midi' | 'hid' | 'keyboard' | 'ui' | 'osc';
  /** Device id that produced it (for soft-takeover bookkeeping) */
  deviceId?: string;
}

export interface ControlHandler {
  descriptor: ControlDescriptor;
  apply(input: ControlInput): void;
  /** Current value for feedback / soft takeover: 0..1 (or 0/1 for toggles/LEDs). */
  getValue?(): number;
}

export interface IControlRegistry {
  register(h: ControlHandler): () => void;
  get(id: ControlId): ControlHandler | undefined;
  list(): ControlDescriptor[];
  dispatch(id: ControlId, input: ControlInput): boolean;
  /** Feedback: notified when a control's value may have changed (polled + pushed). */
  watch(id: ControlId, cb: (value: number) => void): () => void;
  /** Called by owners to push a value change immediately. */
  notify(id: ControlId): void;
}

// ───────────────────────────── Controllers (MIDI / HID) ─────────────────────────────
export type MidiMessageType = 'noteon' | 'noteoff' | 'cc' | 'pitchbend' | 'program' | 'aftertouch' | 'polyaftertouch' | 'clock' | 'start' | 'stop' | 'continue' | 'sysex' | 'other';

export interface MidiMessage {
  deviceId: string;
  deviceName: string;
  time: number; // performance.now() ms
  type: MidiMessageType;
  channel: number; // 0..15 (−1 for system msgs)
  /** note / cc number / program; −1 when N/A */
  number: number;
  /** 7-bit value (or 14-bit for pitchbend / combined hi-res CC) */
  value: number;
  /** raw bytes */
  data: Uint8Array;
  /** true when value is 14-bit (pitch bend or MSB/LSB pair) */
  hiRes?: boolean;
}

export interface HidReport { deviceId: string; deviceName: string; time: number; reportId: number; data: Uint8Array }

export interface ControllerDeviceInfo {
  id: string;
  name: string;
  manufacturer: string;
  transport: 'midi' | 'hid' | 'native-midi' | 'native-hid';
  direction: 'input' | 'output' | 'both';
  connected: boolean;
  /** HID only */
  vendorId?: number;
  productId?: number;
  /** Profile currently bound to the device, if any */
  profileId?: string | null;
}

/** How a raw message becomes a ControlInput. */
export interface MidiMatch {
  type: 'note' | 'cc' | 'cc14' | 'pitchbend' | 'program';
  channel: number; // 0..15, or -1 = any
  number: number; // note/cc (MSB cc for cc14); -1 for pitchbend
  lsbNumber?: number; // cc14 only
}

export type EncoderMode = 'twos-complement' | 'sign-bit' | 'offset-64' | 'binary-offset' | 'inc-dec-notes';

export interface MappingTransform {
  /** absolute: invert range */
  invert?: boolean;
  /** relative/jog sensitivity multiplier */
  sensitivity?: number;
  /** Custom input range (raw) mapped to 0..1 */
  inMin?: number;
  inMax?: number;
  /** Output range within 0..1 */
  outMin?: number;
  outMax?: number;
  /** Raw relative encoding for encoders / jogs */
  encoder?: EncoderMode;
  /** Jog: ticks per platter revolution (calibration) */
  ticksPerRev?: number;
  /** Button behaviour override */
  buttonMode?: 'momentary' | 'toggle' | 'trigger';
  /** Soft takeover for absolute controls */
  softTakeover?: boolean;
}

export interface MappingEntry {
  id: string;
  /** Which source message */
  midi?: MidiMatch;
  hid?: { field: string }; // named field from a HID driver
  /** Only active while this modifier/layer is engaged ('' = base layer). */
  layer: string;
  /** Target */
  control: ControlId;
  transform?: MappingTransform;
  /** Optional separate jog touch source */
  touch?: MidiMatch;
  /** LED / motor feedback */
  feedback?: { midi: MidiMatch; onValue: number; offValue: number; kind: 'led' | 'value' };
  comment?: string;
}

export interface ModifierDef {
  /** Layer name e.g. 'shift', 'deck3' */
  layer: string;
  source: MidiMatch | { hidField: string };
  mode: 'momentary' | 'toggle';
  /** e.g. deck layer switching: when active, mapping targets with deck index N are remapped */
  deckRemap?: Record<number, number>;
}

export interface ControllerProfile {
  id: string;
  name: string;
  version: number;
  author?: string;
  /** Device-name regexes / VID:PID for automatic recognition */
  match: { namePatterns: string[]; vendorId?: number; productId?: number };
  transport: 'midi' | 'hid';
  hidDriver?: string; // id of a registered HID driver
  modifiers: ModifierDef[];
  mappings: MappingEntry[];
  /** Outgoing init (sysex etc.) to put device in a known state. */
  initMessages?: number[][];
  notes?: string;
  /** Verification level — never claim more than evidence supports. */
  support: 'generic' | 'community' | 'documented-protocol' | 'tested-on-hardware';
  createdAt: number;
  updatedAt: number;
}

/** HID drivers translate raw reports into named fields (and back for LEDs). */
export interface IHidDriver {
  id: string;
  name: string;
  filters: HIDDeviceFilter[];
  /** Decode report -> changed fields. Field values: buttons 0/1, knobs 0..1, jog signed ticks. */
  parse(report: HidReport, prev: Record<string, number>): Record<string, number>;
  /** Encode LED/feedback field values into output reports. */
  encodeOutput?(fields: Record<string, number>): { reportId: number; data: Uint8Array }[];
  fields(): { name: string; kind: 'button' | 'absolute' | 'relative' | 'jog' }[];
}

export interface LearnCapture { message: MidiMessage | null; hidField?: { deviceId: string; field: string; value: number }; suggestion: Partial<MappingEntry> }

/** Implemented by controllers/. */
export interface IControllerManager {
  init(): Promise<{ midi: boolean; hid: boolean; sysex: boolean }>;
  listDevices(): ControllerDeviceInfo[];
  /** HID requires a user gesture to grant a device. */
  requestHidDevice(): Promise<ControllerDeviceInfo | null>;
  // profiles
  listProfiles(): ControllerProfile[];
  getProfile(id: string): ControllerProfile | undefined;
  saveProfile(p: ControllerProfile): Promise<void>;
  deleteProfile(id: string): Promise<void>;
  duplicateProfile(id: string, name: string): Promise<ControllerProfile>;
  importProfile(json: string): Promise<ControllerProfile>;
  exportProfile(id: string): string;
  bindProfile(deviceId: string, profileId: string | null): void;
  // learn
  startLearn(cb: (cap: LearnCapture) => void): () => void;
  /** Conflicts: same source in same layer bound to several controls */
  findConflicts(profileId: string): { entryIds: string[]; reason: string }[];
  // diagnostics
  onMessage(cb: (m: MidiMessage | HidReport) => void): () => void;
  onDevicesChanged(cb: (d: ControllerDeviceInfo[]) => void): () => void;
  sendMidi(deviceId: string, bytes: number[]): void;
  /** MIDI clock out */
  setClockOut(deviceId: string | null): void;
  dispose(): void;
}

// ───────────────────────────── Keyboard ─────────────────────────────
export interface KeyBinding { id: string; key: string; mods: ('shift' | 'ctrl' | 'alt' | 'meta')[]; control: ControlId; /** value sent for relative/absolute */ value?: number }

// ───────────────────────────── App-level ─────────────────────────────
export type LayoutMode = 'four-deck' | 'two-deck' | 'waveform' | 'compact-mixer' | 'performance';

export type UiMode = 'simple' | 'pro';

export interface UiSettings {
  /** 'simple' = clean two-deck view with the essentials; 'pro' = every layout and control */
  uiMode: UiMode;
  layout: LayoutMode;
  theme: 'dark' | 'darker' | 'high-contrast';
  accent: string;
  deckColors: [string, string, string, string];
  waveformStyle: 'rgb' | '3band' | 'mono';
  waveformZoom: number; // seconds visible each side of playhead
  keyNotation: KeyNotation;
  panelSizes: Record<string, number>;
  /** Which two decks show in two-deck mode */
  twoDeckPair: [DeckId, DeckId];
  showFxPanel: boolean;
  showSampler: boolean;
  padMode: PadMode[]; // per deck
}

export type PadMode = 'hotcue' | 'savedloop' | 'roll' | 'sampler' | 'slicer' | 'beatjump' | 'keyshift' | 'custom';
