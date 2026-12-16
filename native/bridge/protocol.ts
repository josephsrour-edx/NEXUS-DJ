/**
 * NEXUS DJ — Stage B IPC protocol (typed messages).
 *
 * Processes (see docs/native/STAGE_B_PLAN.md §3):
 *   Renderer (UI + all TS app logic)          — NativeAudioEngine implements IAudioEngine,
 *                                               NativeControllerManager implements IControllerManager,
 *                                               native ILibrary file source (TrackSource 'native').
 *   Main (Electron)                           — windows, dialogs, file system, supervisor of the engine host.
 *   Engine host (Electron utilityProcess)     — loads the N-API addon: C++ audio engine (RT thread),
 *                                               decoders, recorder writer, RtMidi, hidapi.
 *
 * Channels:
 *   ENGINE channel  renderer ⇄ engine host: a MessagePort pair created by main
 *                   (MessageChannelMain) and handed to both ends. Carries
 *                   EngineRequest / EngineCommand / EngineEvent below.
 *   FS channel      renderer ⇄ main via contextBridge + ipcRenderer.invoke:
 *                   FsRequest / FsEvent below.
 *   SUPERVISOR      main → renderer lifecycle events: SupervisorEvent.
 *   TELEMETRY       engine RT thread → shared memory (layout in telemetry-layout.ts),
 *                   delivered to the renderer as seqlock-consistent copies.
 *
 * Every payload is structured-cloneable (no functions, no class instances
 * except typed arrays / ArrayBuffers). Times: seconds unless suffixed Ms.
 *
 * Compile-time guards at the bottom assert that every member of the shared
 * interfaces in src/core/types.ts is classified (remote command, remote
 * request, or renderer-local), so a contract change breaks this file's build
 * instead of silently dropping a feature in the native backend.
 */
import type {
  AnalysisResult, AudioDeviceInfo, AudioSettings, BeatGrid, ChannelId, ChannelState, ControllerDeviceInfo,
  CuePoint, DeckId, DeckState, EngineStats, FxDescriptor, FxSlotState, FxUnitState, IAudioEngine,
  IControllerManager, IDeck, IEffects, IMixer, IRecorder, ISampler, MasterState, MidiMatch, MappingTransform,
  RecordFormat, RecorderState, SamplerSlotState, TrackId, TrackSource,
} from '../../src/core/types';
import type { Telemetry } from './telemetry-layout';

export * from './telemetry-layout';

/** Bumped on any incompatible change. Engine host refuses mismatched majors in engine.hello. */
export const PROTOCOL_VERSION = { major: 1, minor: 0 } as const;

// ───────────────────────────── Shared value types ─────────────────────────────
export type NativeBackend = 'coreaudio' | 'asio' | 'wasapi';

/** Output/input device as enumerated natively. Superset of AudioDeviceInfo. */
export interface NativeAudioDevice extends AudioDeviceInfo {
  backend: NativeBackend;
  /** Stable across reboots/replug where the OS allows (CoreAudio UID, WASAPI endpoint id, ASIO driver CLSID). */
  uid: string;
  outputChannels: number;
  inputChannels: number;
  /** Driver-provided channel names (e.g. "Out 3", "Phones L"); may be generic. */
  outputChannelNames: string[];
  inputChannelNames: string[];
  sampleRates: number[];
  bufferFrames: { min: number; max: number; preferred: number; granularity: number | 'pow2' | null };
  isDefault: boolean;
  /** macOS aggregate device (user-made or created by the app). */
  isAggregate: boolean;
  /** WASAPI: supports exclusive mode at some rate/format. */
  exclusiveCapable: boolean;
  /** Clock domain id: devices with different ids drift relative to each other. */
  clockDomain: string | null;
}

/** Explicit channel map: 0-based device channel indices. null = bus not routed. */
export interface NativeOutputMap {
  master: [number, number];
  booth: [number, number] | null;
  phones: [number, number] | null;
  /** Per-deck direct outs (external mixer mode). */
  deckDirect: ([number, number] | null)[] | null;
  /** Sampler / recorder monitor bus. */
  sampler?: [number, number] | null;
}

/** Native settings: AudioSettings (shared, so the UI/settings code is reused) + native-only fields. */
export interface NativeAudioSettings extends AudioSettings {
  backend: NativeBackend;
  /** Output device uid. Mirrors routing.deviceId. */
  deviceUid: string;
  /** Second device for phones when the main device is stereo-only (macOS: via a private aggregate). */
  phonesDeviceUid: string | null;
  bufferFrames: number;
  /** WASAPI only. Ignored elsewhere. */
  exclusive: boolean;
  outputMap: NativeOutputMap;
  /** Input channel pairs for mic / external inputs (0-based). */
  inputMap: { mic: [number, number] | null; external: ([number, number] | null)[] };
  /** macOS: create a private aggregate when master/phones are on different devices; drift-correct sub-devices. */
  aggregate: { enabled: boolean; clockDeviceUid: string | null; driftCorrection: boolean } | null;
}

export interface NativeCapabilities {
  backends: NativeBackend[];
  /** True when telemetry arrives as shared memory (`shared`) vs pushed copies (`push`). */
  telemetryMode: 'shared' | 'push';
  timeStretch: { engine: 'rubberband' | 'signalsmith' | 'soundtouch'; realtimeKeylock: boolean };
  decoders: string[]; // file extensions, lowercase without dot
  recordFormats: RecordFormat[];
  midi: { api: string; virtualPorts: boolean; sysex: true };
  hid: { api: string; exclusiveOpen: boolean };
  controllerFastpath: boolean;
}

/** PCM held by the engine host. Renderer never needs the samples except for analysis. */
export type PcmHandle = number;
export interface PcmInfo { handle: PcmHandle; sampleRate: number; channels: number; length: number; duration: number; format: string }

/** The part of AnalysisResult the engine needs (waveform stays in the renderer). */
export type EngineAnalysis = Pick<AnalysisResult, 'bpm' | 'beatGrid' | 'duration' | 'autoGainDb' | 'key' | 'phrases' | 'silence'>;
export function toEngineAnalysis(a: AnalysisResult): EngineAnalysis {
  return { bpm: a.bpm, beatGrid: a.beatGrid, duration: a.duration, autoGainDb: a.autoGainDb, key: a.key, phrases: a.phrases, silence: a.silence };
}

/** Raw MIDI in, batched per engine-host wakeup. `t` = renderer performance.now() domain (host converts with clock sync). */
export interface MidiInPacket { deviceId: string; t: number; data: Uint8Array }
export interface HidInPacket { deviceId: string; t: number; reportId: number; data: Uint8Array }

/** HID enumeration filter (mirrors WebHID HIDDeviceFilter, structured-cloneable). */
export interface NativeHidFilter { vendorId?: number; productId?: number; usagePage?: number; usage?: number }

/**
 * Controller fast path (Stage B.2, optional): continuous, latency-critical
 * mappings (jog, pitch, faders) are evaluated inside the engine host instead
 * of round-tripping through the renderer. Data only — compiled by the TS
 * mapping engine from the same ControllerProfile, never hand-written.
 */
export interface FastpathRoute {
  source: { midi: MidiMatch } | { hid: { reportId: number; byteOffset: number; bitOffset: number; bits: number; signed: boolean } };
  target: { deck: DeckId; op: 'jog' | 'jogSearch' | 'jogTouch' | 'pitch' } | { channel: ChannelId; op: 'fader' | 'eqHigh' | 'eqMid' | 'eqLow' | 'filter' | 'trim' } | { op: 'crossfader' };
  transform?: MappingTransform;
  /** Layer gate: route is active only while the renderer reports this layer active. */
  layer: string;
}

// ───────────────────────────── Errors ─────────────────────────────
export type NativeErrorCode =
  | 'E_PROTOCOL' // version mismatch / malformed message
  | 'E_BAD_ARGS'
  | 'E_NOT_INITIALIZED'
  | 'E_DEVICE_NOT_FOUND'
  | 'E_DEVICE_IN_USE' // WASAPI exclusive / ASIO driver held by another app
  | 'E_FORMAT_UNSUPPORTED' // sample rate / channel count / buffer size rejected
  | 'E_DEVICE_LOST' // unplugged, driver reset, sample rate changed externally
  | 'E_ASIO_DRIVER' // driver load/init failure (ASIOInit / createBuffers)
  | 'E_DECODE'
  | 'E_FILE_NOT_FOUND'
  | 'E_PERMISSION' // macOS TCC (microphone), path outside granted roots
  | 'E_DISK_FULL'
  | 'E_DISK_SLOW' // recorder ring overflow → frames dropped
  | 'E_OUT_OF_MEMORY'
  | 'E_MIDI_OPEN'
  | 'E_HID_OPEN'
  | 'E_ENGINE_CRASHED'
  | 'E_TIMEOUT'
  | 'E_INTERNAL';

export interface NativeError { code: NativeErrorCode; message: string; recoverable: boolean; detail?: Record<string, string | number | boolean | null> }

// ───────────────────────────── Engine requests (reply expected) ─────────────────────────────
export interface EngineRequestMap {
  'engine.hello': {
    params: { protocol: typeof PROTOCOL_VERSION; client: string };
    result: { protocol: { major: number; minor: number }; engineVersion: string; capabilities: NativeCapabilities; fxDescriptors: FxDescriptor[]; telemetrySize: number; telemetryLayoutVersion: number };
  };
  /** Clock sync (NTP-style): renderer estimates offset = engineNowMs - (rendererSentMs + rtt/2). */
  'engine.clock': { params: { rendererNowMs: number }; result: { engineNowMs: number } };
  'engine.listDevices': { params: { backend?: NativeBackend }; result: NativeAudioDevice[] };
  'engine.init': { params: { settings: Partial<NativeAudioSettings> }; result: { settings: NativeAudioSettings; stats: EngineStats } };
  'engine.applySettings': { params: { settings: Partial<NativeAudioSettings> }; result: { settings: NativeAudioSettings; stats: EngineStats } };
  /** Routing check in the setup UI: pink noise / tone on explicit device channels. */
  'engine.testTone': { params: { channels: number[]; seconds: number; kind: 'tone' | 'noise' }; result: null };
  /** After an engine-host restart the renderer replays its mirror (see STAGE_B_PLAN §6.3). */
  'engine.restore': { params: { snapshot: EngineRestoreSnapshot }; result: null };
  'engine.dispose': { params: Record<string, never>; result: null };

  // PCM / decoding (all off the RT thread, in engine-host worker threads)
  'pcm.decodeFile': { params: { path: string }; result: PcmInfo };
  'pcm.decodeBytes': { params: { data: ArrayBuffer; hint?: string }; result: PcmInfo };
  /** Allocate a handle for renderer-supplied PCM (then pcm.write chunks, then pcm.commit). */
  'pcm.alloc': { params: { sampleRate: number; channels: number; length: number }; result: PcmInfo };
  'pcm.commit': { params: { handle: PcmHandle }; result: PcmInfo };
  /** Read back samples (e.g. for analysis in renderer workers). Max 2^20 frames per call. */
  'pcm.read': { params: { handle: PcmHandle; channel: number; offset: number; length: number }; result: Float32Array };

  // Deck
  'deck.load': { params: { deck: DeckId; trackId: TrackId; pcm: PcmHandle; analysis?: EngineAnalysis; cues?: CuePoint[] }; result: { duration: number; loadSerial: number } };
  'deck.call': { params: DeckRequestCall; result: CuePoint | null };

  // Sampler / recorder
  'sampler.loadSlot': { params: { slot: number; pcm: PcmHandle; name: string; bpm?: number | null }; result: null };
  'sampler.recordToSlot': { params: { slot: number; beats: number }; result: { pcm: PcmInfo } };
  'recorder.start': { params: { format: RecordFormat; mp3Bitrate?: number; fileName?: string; source?: 'master' | 'booth'; directory: string }; result: { path: string } };
  'recorder.stop': { params: Record<string, never>; result: NativeRecording };
  'recorder.listRecoverable': { params: Record<string, never>; result: { id: string; startedAt: number; bytes: number; path: string }[] };
  'recorder.recover': { params: { id: string }; result: NativeRecording };

  // Controllers (transport only — profiles, mapping, learn stay in renderer TS)
  'controller.list': { params: { hidFilters?: NativeHidFilter[] }; result: ControllerDeviceInfo[] };
  'midi.open': { params: { deviceId: string }; result: ControllerDeviceInfo };
  'midi.close': { params: { deviceId: string }; result: null };
  'hid.open': { params: { deviceId: string; exclusive?: boolean }; result: ControllerDeviceInfo };
  'hid.close': { params: { deviceId: string }; result: null };
  'hid.getFeature': { params: { deviceId: string; reportId: number; length: number }; result: Uint8Array };
  'hid.sendFeature': { params: { deviceId: string; reportId: number; data: Uint8Array }; result: null };
}

export interface NativeRecording { path: string; fileName: string; bytes: number; durationSec: number; format: RecordFormat }

/** Snapshot the renderer replays into a fresh engine host after a crash. */
export interface EngineRestoreSnapshot {
  settings: NativeAudioSettings;
  decks: { deck: DeckId; trackId: TrackId; source: TrackSource; position: number; playing: boolean; state: DeckState; analysis?: EngineAnalysis; cues: CuePoint[] }[];
  mixer: { channels: ChannelState[]; master: MasterState };
  fx: FxUnitState[];
  sampler: { slots: SamplerSlotState[]; sources: (TrackSource | null)[] };
}

// ───────────────────────────── Engine commands (fire-and-forget) ─────────────────────────────
export interface EngineCommandMap {
  'deck.call': DeckCommandCall;
  'deck.setAnalysis': { deck: DeckId; analysis: EngineAnalysis };
  'deck.setBeatGrid': { deck: DeckId; grid: BeatGrid };
  'deck.setCues': { deck: DeckId; cues: CuePoint[] };
  'mixer.setChannel': { ch: ChannelId; patch: Partial<ChannelState> };
  'mixer.setMaster': { patch: Partial<MasterState> };
  'fx.setUnit': { unit: number; patch: Partial<Omit<FxUnitState, 'slots'>> };
  'fx.setSlot': { unit: number; slot: number; patch: Partial<FxSlotState> };
  'fx.momentary': { unit: number; down: boolean };
  'sampler.clearSlot': { slot: number };
  'sampler.trigger': { slot: number; down: boolean };
  'sampler.stop': { slot: number };
  'sampler.setSlot': { slot: number; patch: Partial<Pick<SamplerSlotState, 'mode' | 'volume' | 'pitch' | 'sync' | 'color'>> };
  'sampler.setOutputChannel': { ch: ChannelId | 'sampler' };
  'sampler.setMasterVolume': { v: number };
  'recorder.pause': Record<string, never>;
  'recorder.resume': Record<string, never>;
  'pcm.write': { handle: PcmHandle; channel: number; offset: number; data: Float32Array };
  'pcm.release': { handle: PcmHandle };
  /** Telemetry push rate when telemetryMode = 'push' (Hz, 30..240; 0 = paused e.g. window hidden). */
  'telemetry.configure': { hz: number };
  'midi.send': { deviceId: string; data: Uint8Array; /** schedule at renderer-domain time (ms); omitted = now */ atMs?: number };
  /** Sample-accurate MIDI clock generated natively from the engine's master clock. */
  'midi.setClockOut': { deviceId: string | null; source: 'master' | DeckId; sendTransport: boolean };
  'hid.write': { deviceId: string; reportId: number; data: Uint8Array };
  'controller.fastpath': { deviceId: string; routes: FastpathRoute[] };
  'controller.layers': { deviceId: string; active: string[] };
}

// ───────────────────────────── Engine events (engine host → renderer) ─────────────────────────────
export interface EngineEventMap {
  'telemetry.frame': { buffer: ArrayBuffer };
  'state.deck': { deck: DeckId; loadSerial: number; state: DeckState };
  'state.mixer': { channels: ChannelState[]; master: MasterState };
  'state.fx': { units: FxUnitState[] };
  'state.sampler': { slots: SamplerSlotState[] };
  'state.recorder': { state: Omit<RecorderState, 'level' | 'elapsedSec' | 'bytes'> & { path: string | null } };
  'deck.event': { deck: DeckId; kind: 'loaded' | 'cues' | 'grid' | 'ended' | 'load-error'; cues?: CuePoint[]; error?: NativeError };
  'pcm.progress': { handle: PcmHandle; decodedFrames: number; totalFrames: number };
  'engine.stats': { stats: EngineStats & { backend: 'native'; nativeBackend: NativeBackend; bufferFrames: number; exclusive: boolean } };
  'device.changed': { devices: NativeAudioDevice[] };
  'device.lost': { deviceUid: string; backend: NativeBackend; reason: 'unplugged' | 'driver-reset' | 'format-changed' | 'taken-exclusive' | 'unknown' };
  'device.recovering': { attempt: number; nextRetryMs: number; fallbackUid: string | null };
  'device.recovered': { settings: NativeAudioSettings; usedFallback: boolean };
  'engine.error': { error: NativeError };
  'midi.in': { packets: MidiInPacket[] };
  'hid.in': { packets: HidInPacket[] };
  'controller.devices': { devices: ControllerDeviceInfo[] };
  'log': { level: 'debug' | 'info' | 'warn' | 'error'; msg: string };
}

// ───────────────────────────── Deck method classification ─────────────────────────────
/** IDeck methods forwarded as fire-and-forget commands (args sent verbatim). */
export type DeckCommandMethod =
  | 'unload' | 'play' | 'pause' | 'togglePlay' | 'cue' | 'setCuePoint' | 'seek' | 'restart' | 'setReverse' | 'brake'
  | 'setStartTime' | 'setPitchFader' | 'setTempoRange' | 'pitchBend' | 'setKeyLock' | 'setKeyShift' | 'setBpm' | 'setSync'
  | 'setMaster' | 'setQuantize' | 'beatJump' | 'setJogMode' | 'jogTouch' | 'jogTurn' | 'jogSearch' | 'hotCue'
  | 'deleteHotCue' | 'jumpToCue' | 'deleteCue' | 'loopIn' | 'loopOut' | 'reloop' | 'exitLoop' | 'autoLoop' | 'loopHalve'
  | 'loopDouble' | 'loopMove' | 'loopRoll' | 'setSlip' | 'setCensor' | 'setStemGain' | 'setStemMute';
/** IDeck methods that return a value → request/response. */
export type DeckRequestMethod = 'addMemoryCue' | 'saveLoop';
/** Members served from the renderer mirror or by dedicated messages. */
/** setStems: stems (like PCM in `load`) travel by a dedicated shared-memory message, not JSON. */
export type DeckLocalMember = 'id' | 'getState' | 'getBeatGrid' | 'getWaveform' | 'getCues' | 'on' | 'load' | 'setAnalysis' | 'setBeatGrid'
  | 'setStems' | 'hasStems' | 'getStemMix';

type ArgsOf<T, K extends keyof T> = T[K] extends (...a: infer A) => unknown ? A : never;
export type DeckCommandCall = { [K in DeckCommandMethod]: { deck: DeckId; method: K; args: ArgsOf<IDeck, K> } }[DeckCommandMethod];
export type DeckRequestCall = { [K in DeckRequestMethod]: { deck: DeckId; method: K; args: ArgsOf<IDeck, K> } }[DeckRequestMethod];

// ───────────────────────────── Envelopes ─────────────────────────────
export type EngineRequestName = keyof EngineRequestMap;
export type EngineCommandName = keyof EngineCommandMap;
export type EngineEventName = keyof EngineEventMap;

export type EngineRequest = { [K in EngineRequestName]: { kind: 'req'; id: number; method: K; params: EngineRequestMap[K]['params'] } }[EngineRequestName];
export type EngineCommand = { [K in EngineCommandName]: { kind: 'cmd'; seq: number; method: K; params: EngineCommandMap[K] } }[EngineCommandName];
export type EngineResponse<K extends EngineRequestName = EngineRequestName> =
  | { kind: 'res'; id: number; ok: true; result: EngineRequestMap[K]['result'] }
  | { kind: 'res'; id: number; ok: false; error: NativeError };
export type EngineEvent = { [K in EngineEventName]: { kind: 'evt'; event: K; data: EngineEventMap[K] } }[EngineEventName];

/** Renderer → engine host. */
export type ToEngine = EngineRequest | EngineCommand;
/** Engine host → renderer. */
export type FromEngine = EngineResponse | EngineEvent;

export type ResultOf<K extends EngineRequestName> = EngineRequestMap[K]['result'];
export type ParamsOf<K extends EngineRequestName> = EngineRequestMap[K]['params'];

/** Default request timeouts (ms). Decode and recorder finalisation can be slow. */
export const REQUEST_TIMEOUT_MS: Partial<Record<EngineRequestName, number>> & { default: number } = {
  default: 2000,
  'engine.init': 10000,
  'engine.applySettings': 10000,
  'engine.restore': 15000,
  'pcm.decodeFile': 60000,
  'pcm.decodeBytes': 60000,
  'recorder.stop': 30000,
  'recorder.recover': 60000,
};

/** Max samples per pcm.write / pcm.read message (4 MiB of float32). */
export const PCM_CHUNK_FRAMES = 1 << 20;

// ───────────────────────────── FS channel (renderer ⇄ main) ─────────────────────────────
/**
 * Main enforces an allowlist: a path is readable only under a root the user
 * granted via a dialog or a library folder (persisted by main). Writes are
 * allowed only under the recordings directory and app data.
 */
export interface FsRequestMap {
  'fs.stat': { params: { path: string }; result: { size: number; mtimeMs: number; isFile: boolean; isDirectory: boolean } | null };
  'fs.read': { params: { path: string; offset?: number; length?: number }; result: ArrayBuffer };
  'fs.scan': { params: { root: string; extensions: string[]; recursive: boolean; followSymlinks?: false }; result: { files: { path: string; size: number; mtimeMs: number }[]; truncated: boolean } };
  'fs.watch': { params: { root: string }; result: { watchId: string } };
  'fs.unwatch': { params: { watchId: string }; result: null };
  'fs.reveal': { params: { path: string }; result: null };
  'fs.userDirs': { params: Record<string, never>; result: { music: string; documents: string; recordings: string; appData: string } };
  'fs.roots': { params: Record<string, never>; result: string[] };
  'dialog.openFiles': { params: { title?: string; extensions: string[]; multi: boolean }; result: string[] };
  'dialog.openDirectory': { params: { title?: string }; result: string | null };
  'dialog.saveFile': { params: { title?: string; defaultName: string; extensions: string[] }; result: string | null };
}
export interface FsEventMap {
  'fs.changed': { watchId: string; changes: { path: string; kind: 'added' | 'removed' | 'modified' }[] };
}
export type FsRequestName = keyof FsRequestMap;
/** Shape of the API main exposes to the renderer through contextBridge (window.nexusNative.fs). */
export interface NativeFsApi {
  invoke<K extends FsRequestName>(method: K, params: FsRequestMap[K]['params']): Promise<FsRequestMap[K]['result']>;
  on<K extends keyof FsEventMap>(event: K, cb: (data: FsEventMap[K]) => void): () => void;
}

// ───────────────────────────── Supervisor (main → renderer) ─────────────────────────────
export type SupervisorEvent =
  | { kind: 'engine.port'; generation: number } // a fresh ENGINE MessagePort is attached to this event
  | { kind: 'engine.exited'; generation: number; code: number | null; reason: 'crash' | 'killed' | 'oom' | 'clean' }
  | { kind: 'engine.restarting'; generation: number; attempt: number; delayMs: number }
  | { kind: 'engine.gave-up'; attempts: number; lastError: NativeError }
  | { kind: 'power'; state: 'suspend' | 'resume' | 'on-battery' | 'on-ac' }
  | { kind: 'update'; state: 'available' | 'downloaded' | 'error'; version?: string; message?: string };

/** Supervisor policy (main). Restart with backoff; give up after maxAttempts within windowMs. */
export const SUPERVISOR_POLICY = { backoffMs: [0, 250, 1000, 3000], maxAttempts: 5, windowMs: 60000 } as const;

// ───────────────────────────── Compile-time contract guards ─────────────────────────────
type Exhaustive<Unclassified> = [Unclassified] extends [never] ? true : { unclassified: Unclassified };
type Check<T extends true> = T;

/** Every IDeck member is either a command, a request, or local. */
export type _DeckGuard = Check<Exhaustive<Exclude<keyof IDeck, DeckCommandMethod | DeckRequestMethod | DeckLocalMember>>>;

/** IMixer: setChannel/setMaster → commands; getters/on → local mirror. */
export type _MixerGuard = Check<Exhaustive<Exclude<keyof IMixer, 'setChannel' | 'setMaster' | 'getChannel' | 'getMaster' | 'getMeters' | 'on'>>>;
/** IEffects. */
export type _FxGuard = Check<Exhaustive<Exclude<keyof IEffects, 'setUnit' | 'setSlot' | 'momentary' | 'descriptors' | 'getUnit' | 'on'>>>;
/** ISampler. */
export type _SamplerGuard = Check<Exhaustive<Exclude<keyof ISampler,
  'loadSlot' | 'clearSlot' | 'trigger' | 'stop' | 'setSlot' | 'recordToSlot' | 'setOutputChannel' | 'setMasterVolume' | 'getSlots' | 'on'>>>;
/** IRecorder. */
export type _RecorderGuard = Check<Exhaustive<Exclude<keyof IRecorder, 'start' | 'pause' | 'resume' | 'stop' | 'listRecoverable' | 'recover' | 'getState' | 'on'>>>;
/** IAudioEngine. */
export type _EngineGuard = Check<Exhaustive<Exclude<keyof IAudioEngine,
  'init' | 'resume' | 'decode' | 'getSettings' | 'applySettings' | 'listDevices' | 'getStats' | 'getMasterClock' | 'on' | 'dispose'
  | 'decks' | 'mixer' | 'effects' | 'sampler' | 'recorder'>>>;
/**
 * IControllerManager: transport members are native; profile/mapping/learn
 * members are the existing TS implementation in src/controllers (reused).
 */
export type ControllerTransportMember = 'init' | 'listDevices' | 'requestHidDevice' | 'sendMidi' | 'setClockOut' | 'onMessage' | 'onDevicesChanged' | 'dispose';
export type ControllerLocalMember = 'listProfiles' | 'getProfile' | 'saveProfile' | 'deleteProfile' | 'duplicateProfile' | 'importProfile'
  | 'exportProfile' | 'bindProfile' | 'startLearn' | 'findConflicts';
export type _ControllerGuard = Check<Exhaustive<Exclude<keyof IControllerManager, ControllerTransportMember | ControllerLocalMember>>>;

/** Command-arg compatibility with the shared interfaces (fails to compile if types.ts signatures drift). */
export type _MixerArgs = Check<ArgsOf<IMixer, 'setChannel'> extends [EngineCommandMap['mixer.setChannel']['ch'], EngineCommandMap['mixer.setChannel']['patch']] ? true : never>;
export type _FxArgs = Check<ArgsOf<IEffects, 'setSlot'> extends [number, number, EngineCommandMap['fx.setSlot']['patch']] ? true : never>;
export type _SamplerArgs = Check<ArgsOf<ISampler, 'setSlot'> extends [number, EngineCommandMap['sampler.setSlot']['patch']] ? true : never>;
export type _RecorderArgs = Check<ArgsOf<IRecorder, 'start'>[0] extends Omit<ParamsOf<'recorder.start'>, 'directory'> ? true : never>;

/** Telemetry type is part of the public protocol surface. */
export type TelemetrySnapshot = Telemetry;
