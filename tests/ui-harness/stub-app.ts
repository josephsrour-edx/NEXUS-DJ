/** DEV-ONLY: assembles an AppContext from stubs and registers the control catalog against them. */
import type { AppContext, AppEvents, Capabilities, IKeyboardManager } from '../../src/app/context';
import type {
  ControllerDeviceInfo, ControllerProfile, CuePoint, DeckId, HidReport, IAnalyzer, IControllerManager, KeyBinding, LearnCapture, MidiMessage,
  PadMode, TempoRange, TrackId, UiSettings,
} from '../../src/core/types';
import { ControlRegistry, absolute, button, relative, toggle } from '../../src/core/controls';
import { Emitter } from '../../src/core/emitter';
import { StubEngine } from './stub-engine';
import { StubLibrary, analysisFor } from './stub-library';
import { DEFAULT_UI } from '../../src/ui/core/ui';
import { DEFAULT_ANALYSIS_SETTINGS, type AnalysisSettings } from '../../src/core/types';

const SIZES: [string, number][] = [['1_32', 1 / 32], ['1_16', 1 / 16], ['1_8', 1 / 8], ['1_4', 1 / 4], ['1_2', 1 / 2], ['1', 1], ['2', 2], ['4', 4], ['8', 8], ['16', 16], ['32', 32]];
const RANGES: TempoRange[] = [6, 10, 16, 25, 50, 100];
const FX_BEATS = [1 / 8, 1 / 4, 1 / 2, 3 / 4, 1, 2, 4, 8, 16, 32];

function registerCatalog(reg: ControlRegistry, eng: StubEngine, app: { ui: () => UiSettings; setUi: (p: Partial<UiSettings>) => void; loadSel: (d: DeckId) => void }): void {
  eng.decks.forEach((d, i) => {
    const n = i + 1;
    const id = (s: string) => `deck.${n}.${s}`;
    const st = () => d.getState();
    reg.register(toggle(id('play'), `Deck ${n} play`, 'deck', () => st().playState === 'playing', () => d.togglePlay()));
    reg.register(button(id('cue'), `Deck ${n} cue`, 'deck', (down) => d.cue(down)));
    reg.register(toggle(id('sync'), 'Sync', 'deck', () => st().sync, (v) => d.setSync(v)));
    reg.register(button(id('master'), 'Master', 'deck', () => { eng.decks.forEach((x) => x.st = { ...x.st, isMaster: false }); d.setMaster(); }, () => (st().isMaster ? 1 : 0), 'trigger'));
    reg.register(toggle(id('quantize'), 'Quantize', 'deck', () => st().quantize, (v) => d.setQuantize(v)));
    reg.register(toggle(id('keylock'), 'Key lock', 'deck', () => st().keyLock, (v) => d.setKeyLock(v)));
    reg.register(toggle(id('slip'), 'Slip', 'deck', () => st().slip, (v) => d.setSlip(v)));
    reg.register(toggle(id('reverse'), 'Reverse', 'deck', () => st().reverse, (v) => d.setReverse(v)));
    reg.register(toggle(id('vinyl'), 'Vinyl mode', 'deck', () => st().jogMode === 'vinyl', (v) => d.setJogMode(v ? 'vinyl' : 'cdj')));
    reg.register(absolute(id('pitch'), 'Tempo', 'deck', () => (st().pitchFader + 1) / 2, (v) => d.setPitchFader(v * 2 - 1), true));
    reg.register(button(id('pitch_bend_up'), 'Bend +', 'deck', (dn) => d.pitchBend(dn ? 1 : 0)));
    reg.register(button(id('pitch_bend_down'), 'Bend -', 'deck', (dn) => d.pitchBend(dn ? -1 : 0)));
    reg.register(button(id('tempo_range'), 'Tempo range', 'deck', () => d.setTempoRange(RANGES[(RANGES.indexOf(st().tempoRange) + 1) % RANGES.length]), undefined, 'trigger'));
    reg.register({ descriptor: { id: id('jog'), label: 'Jog', group: 'deck', kind: 'jog' }, apply: (i) => d.jogTurn(i.value) });
    reg.register(button(id('jog_touch'), 'Jog touch', 'deck', (dn) => d.jogTouch(dn)));
    reg.register({ descriptor: { id: id('jog_search'), label: 'Jog search', group: 'deck', kind: 'jog' }, apply: (i) => d.jogSearch(i.value) });
    for (let k = 1; k <= 8; k++) {
      reg.register(button(id(`hotcue.${k}`), `Hot cue ${k}`, 'deck', (dn) => d.hotCue(k - 1, dn)));
      reg.register(button(id(`hotcue.${k}.delete`), `Delete hot cue ${k}`, 'deck', () => d.deleteHotCue(k - 1), undefined, 'trigger'));
      reg.register(button(id(`pad.${k}`), `Pad ${k}`, 'pads', (dn) => {
        const m = app.ui().padMode[i];
        if (m === 'hotcue') d.hotCue(k - 1, dn);
        else if (m === 'roll') d.loopRoll([1 / 16, 1 / 8, 1 / 4, 1 / 2, 1, 2, 4, 8][k - 1], dn);
        else if (m === 'beatjump' && dn) d.beatJump([-1, 1, -2, 2, -4, 4, -8, 8][k - 1]);
        else if (m === 'keyshift' && dn) d.setKeyShift([1, 2, 3, 4, -1, -2, -3, -4][k - 1]);
        else if (m === 'sampler') eng.sampler.trigger((i % 2) * 8 + k - 1, dn);
      }));
    }
    for (const m of ['hotcue', 'savedloop', 'roll', 'sampler', 'slicer', 'beatjump', 'keyshift', 'custom'] as PadMode[]) {
      reg.register(button(id(`pad_mode.${m}`), `Pad mode ${m}`, 'pads', () => { const pm = [...app.ui().padMode] as PadMode[]; pm[i] = m; app.setUi({ padMode: pm }); }, undefined, 'trigger'));
    }
    const trig = (name: string, fn: () => void) => reg.register(button(id(name), name, 'deck', fn, undefined, 'trigger'));
    trig('memory_cue', () => d.addMemoryCue()); trig('cue_prev', () => {}); trig('cue_next', () => {});
    trig('loop_in', () => d.loopIn()); trig('loop_out', () => d.loopOut()); trig('reloop', () => d.reloop()); trig('loop_exit', () => d.exitLoop());
    trig('loop_halve', () => d.loopHalve()); trig('loop_double', () => d.loopDouble()); trig('autoloop', () => d.autoLoop(d.loopSizeBeats));
    trig('loop_move_fwd', () => d.loopMove(1)); trig('loop_move_back', () => d.loopMove(-1));
    trig('beatjump_fwd', () => d.beatJump(d.beatJumpBeats)); trig('beatjump_back', () => d.beatJump(-d.beatJumpBeats));
    trig('keyshift_up', () => d.setKeyShift(st().keyShift + 1)); trig('keyshift_down', () => d.setKeyShift(st().keyShift - 1)); trig('keyshift_reset', () => d.setKeyShift(0));
    trig('eject', () => d.unload()); trig('save_loop', () => {}); trig('restart', () => d.restart()); trig('cue_set', () => d.setCuePoint());
    trig('load', () => app.loadSel(i as DeckId));
    reg.register(relative(id('loop_size'), 'Loop size', 'deck', (s) => { if (s > 0) d.loopDouble(); else if (s < 0) d.loopHalve(); }));
    reg.register(relative(id('beatjump_size'), 'Beat jump size', 'deck', (s) => { d.beatJumpBeats = Math.max(1 / 8, Math.min(64, s > 0 ? d.beatJumpBeats * 2 : d.beatJumpBeats / 2)); }));
    for (const [suf, b] of SIZES) {
      reg.register(button(id(`autoloop.${suf}`), `Auto loop ${suf}`, 'deck', () => d.autoLoop(b), undefined, 'trigger'));
      reg.register(button(id(`roll.${suf}`), `Roll ${suf}`, 'deck', (dn) => d.loopRoll(b, dn)));
    }
  });
  const mx = eng.mixer;
  for (let c = 0; c < 4; c++) {
    const C = c + 1;
    const ch = () => mx.getChannel(c as DeckId);
    reg.register(absolute(`mixer.${C}.trim`, 'Trim', 'mixer', () => (ch().trim + 24) / 36, (v) => mx.setChannel(c as DeckId, { trim: v * 36 - 24 })));
    for (const [band, key, kill] of [['high', 'eqHigh', 'killHigh'], ['mid', 'eqMid', 'killMid'], ['low', 'eqLow', 'killLow']] as const) {
      reg.register(absolute(`mixer.${C}.eq.${band}`, `EQ ${band}`, 'mixer', () => (ch()[key] + 1) / 2, (v) => mx.setChannel(c as DeckId, { [key]: v * 2 - 1 }), true));
      reg.register(toggle(`mixer.${C}.kill.${band}`, `Kill ${band}`, 'mixer', () => ch()[kill], (v) => mx.setChannel(c as DeckId, { [kill]: v })));
    }
    reg.register(absolute(`mixer.${C}.filter`, 'Filter', 'mixer', () => (ch().filter + 1) / 2, (v) => mx.setChannel(c as DeckId, { filter: v * 2 - 1 }), true));
    reg.register(absolute(`mixer.${C}.fader`, 'Fader', 'mixer', () => ch().fader, (v) => mx.setChannel(c as DeckId, { fader: v })));
    reg.register(toggle(`mixer.${C}.cue`, 'Cue', 'mixer', () => ch().cue, (v) => mx.setChannel(c as DeckId, { cue: v })));
    reg.register(button(`mixer.${C}.xf_assign`, 'XF assign', 'mixer', () => { const o = ['A', 'THRU', 'B'] as const; mx.setChannel(c as DeckId, { xfAssign: o[(o.indexOf(ch().xfAssign) + 1) % 3] }); }, undefined, 'trigger'));
  }
  const ma = () => mx.getMaster();
  reg.register(absolute('mixer.xfader', 'Crossfader', 'mixer', () => (ma().crossfader + 1) / 2, (v) => mx.setMaster({ crossfader: v * 2 - 1 }), true));
  reg.register(absolute('mixer.master', 'Master', 'mixer', () => ma().masterVolume, (v) => mx.setMaster({ masterVolume: v })));
  reg.register(absolute('mixer.booth', 'Booth', 'mixer', () => ma().boothVolume, (v) => mx.setMaster({ boothVolume: v })));
  reg.register(absolute('mixer.phones_vol', 'Phones', 'mixer', () => ma().phonesVolume, (v) => mx.setMaster({ phonesVolume: v })));
  reg.register(absolute('mixer.phones_mix', 'Phones mix', 'mixer', () => ma().phonesMix, (v) => mx.setMaster({ phonesMix: v })));
  reg.register(absolute('mixer.xf_curve', 'XF curve', 'mixer', () => ma().xfCurveAmount, (v) => mx.setMaster({ xfCurveAmount: v, xfCurve: v < 0.25 ? 'smooth' : v < 0.5 ? 'linear' : v < 0.8 ? 'sharp' : 'cut' })));
  reg.register(toggle('mixer.xf_reverse', 'XF reverse', 'mixer', () => ma().xfReverse, (v) => mx.setMaster({ xfReverse: v })));
  const fx = eng.effects;
  for (let u = 0; u < 2; u++) {
    const U = u + 1;
    const un = () => fx.getUnit(u);
    reg.register(toggle(`fx.${U}.on`, 'FX on', 'fx', () => un().enabled, (v) => fx.setUnit(u, { enabled: v })));
    reg.register(button(`fx.${U}.momentary`, 'FX hold', 'fx', (dn) => fx.momentary(u, dn)));
    reg.register(absolute(`fx.${U}.drywet`, 'Dry/wet', 'fx', () => un().dryWet, (v) => fx.setUnit(u, { dryWet: v })));
    const step = (dir: number) => { const i = FX_BEATS.indexOf(un().beats); fx.setUnit(u, { beats: FX_BEATS[Math.max(0, Math.min(FX_BEATS.length - 1, i + dir))] }); };
    reg.register(button(`fx.${U}.beats_up`, 'Beats +', 'fx', () => step(1), undefined, 'trigger'));
    reg.register(button(`fx.${U}.beats_down`, 'Beats -', 'fx', () => step(-1), undefined, 'trigger'));
    for (let k = 0; k < 3; k++) {
      reg.register(toggle(`fx.${U}.slot.${k + 1}.on`, 'Slot on', 'fx', () => un().slots[k].on, (v) => fx.setSlot(u, k, { on: v })));
      reg.register(relative(`fx.${U}.slot.${k + 1}.type`, 'Slot type', 'fx', (s) => { const ds = fx.descriptors; const i = ds.findIndex((x) => x.type === un().slots[k].type); fx.setSlot(u, k, { type: ds[(i + Math.sign(s) + ds.length) % ds.length].type }); }));
      for (let p = 0; p < 3; p++) {
        const pd = () => fx.descriptors.find((x) => x.type === un().slots[k].type)?.params[p];
        reg.register(absolute(`fx.${U}.slot.${k + 1}.param.${p + 1}`, 'Param', 'fx', () => { const d = pd(); return d ? ((un().slots[k].params[d.id] ?? d.default) - d.min) / (d.max - d.min) : 0; }, (v) => { const d = pd(); if (d) fx.setSlot(u, k, { params: { ...un().slots[k].params, [d.id]: d.min + v * (d.max - d.min) } }); }));
      }
    }
    for (let c = 0; c < 4; c++) {
      const has = () => un().targets.some((t) => t.kind === 'channel' && t.ch === c);
      reg.register(toggle(`fx.${U}.assign.${c + 1}`, 'FX assign', 'fx', has, (v) => fx.setUnit(u, { targets: v ? [...un().targets, { kind: 'channel', ch: c as DeckId }] : un().targets.filter((t) => !(t.kind === 'channel' && t.ch === c)) })));
    }
    const hm = () => un().targets.some((t) => t.kind === 'master');
    reg.register(toggle(`fx.${U}.assign.master`, 'FX master', 'fx', hm, (v) => fx.setUnit(u, { targets: v ? [...un().targets, { kind: 'master' }] : un().targets.filter((t) => t.kind !== 'master') })));
  }
  for (let s = 0; s < 16; s++) {
    reg.register(button(`sampler.${s + 1}.trigger`, `Sampler ${s + 1}`, 'sampler', (dn) => eng.sampler.trigger(s, dn), () => (eng.sampler.slots[s].playing ? 1 : 0)));
    reg.register(button(`sampler.${s + 1}.stop`, 'Stop', 'sampler', () => eng.sampler.stop(s), undefined, 'trigger'));
  }
  let sv = 0.8;
  reg.register(absolute('sampler.volume', 'Sampler volume', 'sampler', () => sv, (v) => { sv = v; }));
  reg.register(toggle('app.record', 'Record', 'recorder', () => eng.recorder.st.recording, (v) => { if (v) void eng.recorder.start({ format: 'wav16' }); else void eng.recorder.stop(); }));
}

class StubControllers implements IControllerManager {
  private devCbs = new Set<(d: ControllerDeviceInfo[]) => void>();
  private msgCbs = new Set<(m: MidiMessage | HidReport) => void>();
  profiles: ControllerProfile[] = [{
    id: 'generic-midi', name: 'Generic 2-deck MIDI', version: 1, author: 'NEXUS', match: { namePatterns: ['.*'] }, transport: 'midi', support: 'generic', createdAt: 0, updatedAt: 0,
    modifiers: [{ layer: 'shift', source: { type: 'note', channel: 0, number: 63 }, mode: 'momentary' }],
    mappings: [
      { id: 'm1', midi: { type: 'note', channel: 0, number: 11 }, layer: '', control: 'deck.1.play', feedback: { midi: { type: 'note', channel: 0, number: 11 }, onValue: 127, offValue: 0, kind: 'led' } },
      { id: 'm2', midi: { type: 'note', channel: 0, number: 12 }, layer: '', control: 'deck.1.cue' },
      { id: 'm3', midi: { type: 'cc', channel: 0, number: 19 }, layer: '', control: 'mixer.1.fader', transform: { softTakeover: true } },
      { id: 'm4', midi: { type: 'cc', channel: 0, number: 34 }, layer: '', control: 'deck.1.jog', transform: { encoder: 'offset-64', ticksPerRev: 2048 } },
      { id: 'm5', midi: { type: 'cc', channel: 0, number: 19 }, layer: '', control: 'mixer.2.fader' },
    ],
  }];
  devices: ControllerDeviceInfo[] = [
    { id: 'midi-1', name: 'DJ Controller MIDI 1', manufacturer: 'Generic', transport: 'midi', direction: 'both', connected: true, profileId: 'generic-midi' },
    { id: 'midi-2', name: 'Pad Controller', manufacturer: 'Generic', transport: 'midi', direction: 'input', connected: false, profileId: null },
  ];
  constructor() {
    let v = 0;
    setInterval(() => { v = (v + 7) % 128; const m: MidiMessage = { deviceId: 'midi-1', deviceName: 'DJ Controller MIDI 1', time: performance.now(), type: 'cc', channel: 0, number: 19, value: v, data: new Uint8Array([0xb0, 19, v]) }; for (const cb of this.msgCbs) cb(m); }, 700);
  }
  async init() { return { midi: true, hid: true, sysex: false }; }
  listDevices() { return this.devices; }
  async requestHidDevice() { return null; }
  listProfiles() { return this.profiles; }
  getProfile(id: string) { return this.profiles.find((p) => p.id === id); }
  async saveProfile(p: ControllerProfile) { this.profiles = [...this.profiles.filter((x) => x.id !== p.id), p]; }
  async deleteProfile(id: string) { this.profiles = this.profiles.filter((p) => p.id !== id); }
  async duplicateProfile(id: string, name: string) { const p = { ...this.getProfile(id)!, id: `${id}-copy${Date.now()}`, name }; this.profiles.push(p); return p; }
  async importProfile(json: string) { const p = JSON.parse(json) as ControllerProfile; this.profiles.push(p); return p; }
  exportProfile(id: string) { return JSON.stringify(this.getProfile(id), null, 2); }
  bindProfile(dev: string, pid: string | null) { this.devices = this.devices.map((d) => (d.id === dev ? { ...d, profileId: pid } : d)); }
  startLearn(cb: (c: LearnCapture) => void) {
    const t = setTimeout(() => cb({ message: { deviceId: 'midi-1', deviceName: 'DJ Controller MIDI 1', time: performance.now(), type: 'noteon', channel: 1, number: 54, value: 127, data: new Uint8Array([0x91, 54, 127]) }, suggestion: {} }), 1500);
    return () => clearTimeout(t);
  }
  findConflicts(id: string) { return id === 'generic-midi' ? [{ entryIds: ['m3', 'm5'], reason: 'CC ch1 #19 mapped twice in base layer' }] : []; }
  onMessage(cb: (m: MidiMessage | HidReport) => void) { this.msgCbs.add(cb); return () => this.msgCbs.delete(cb); }
  onDevicesChanged(cb: (d: ControllerDeviceInfo[]) => void) { this.devCbs.add(cb); return () => this.devCbs.delete(cb); }
  sendMidi() {}
  setClockOut() {}
  dispose() {}
}

class StubKeyboard implements IKeyboardManager {
  b: KeyBinding[] = [
    { id: 'k1', key: 'z', mods: [], control: 'deck.1.play' }, { id: 'k2', key: 'x', mods: [], control: 'deck.1.cue' },
    { id: 'k3', key: 'm', mods: [], control: 'deck.2.play' }, { id: 'k4', key: 'ArrowDown', mods: [], control: 'app.browser.scroll', value: 1 },
    { id: 'k5', key: 'ArrowUp', mods: [], control: 'app.browser.scroll', value: -1 }, { id: 'k6', key: 'Tab', mods: ['shift'], control: 'app.layout.next' },
  ];
  getBindings() { return this.b; }
  async setBindings(b: KeyBinding[]) { this.b = b; }
  async resetDefaults() {}
  setEnabled() {}
  capture(): Promise<Pick<KeyBinding, 'key' | 'mods'>> {
    return new Promise((res) => {
      const h = (e: KeyboardEvent) => { e.preventDefault(); window.removeEventListener('keydown', h, true); const mods: KeyBinding['mods'] = []; if (e.shiftKey) mods.push('shift'); if (e.ctrlKey) mods.push('ctrl'); if (e.altKey) mods.push('alt'); if (e.metaKey) mods.push('meta'); res({ key: e.key, mods }); };
      window.addEventListener('keydown', h, true);
    });
  }
}

export interface HarnessOptions { tracks: number; ui: Partial<UiSettings>; preload: boolean; play: boolean }

export function createStubContext(o: HarnessOptions): { ctx: AppContext; engine: StubEngine } {
  const engine = new StubEngine();
  const library = new StubLibrary(o.tracks);
  const events = new Emitter<AppEvents>();
  const controls = new ControlRegistry(50);
  let ui: UiSettings = { ...DEFAULT_UI, ...o.ui };
  let analysisSettings: AnalysisSettings = { ...DEFAULT_ANALYSIS_SETTINGS };
  let selection: TrackId[] = [];
  const caps: Capabilities = { audioWorklet: true, setSinkId: true, sharedArrayBuffer: true, webMidi: true, webMidiSysex: false, webHid: true, fileSystemAccess: true, offscreenCanvas: true, persistentStorage: false };
  const loadTrack = async (deck: DeckId, id: TrackId) => {
    events.emit('track-loading', deck, id);
    const t = (await library.getTrack(id))!;
    const a = analysisFor(t);
    const cues: CuePoint[] = deck === 3 ? [] : [
      { id: `c${deck}a`, kind: 'hot', slot: 0, sec: a.beatGrid.anchors[0].sec, color: '#e8373e', label: 'Intro' },
      { id: `c${deck}b`, kind: 'hot', slot: 1, sec: 32 * 240 / a.bpm / 4 * 4 + 0.12, color: '#2fcf5e', label: 'Build' },
      { id: `c${deck}c`, kind: 'hot', slot: 3, sec: 64 * 240 / a.bpm + 0.12, color: '#2f8bff', label: 'Break' },
      { id: `c${deck}d`, kind: 'loop', slot: 4, sec: 48 * 240 / a.bpm + 0.12, endSec: 49 * 240 / a.bpm + 0.12, color: '#ff9d1c', label: '4 beat' },
      { id: `c${deck}e`, kind: 'memory', sec: 96 * 240 / a.bpm + 0.12, color: '#ff3d3d' },
    ];
    await engine.decks[deck].load({ trackId: id, pcm: { sampleRate: 44100, channels: [], length: 0, duration: a.duration }, analysis: deck === 3 && o.preload ? { ...a, waveform: null as never } : a, cues });
    if (deck === 3 && o.preload) engine.decks[3].wf = null; // show the "analysing…" state on deck 4
    events.emit('track-loaded', deck, id);
  };
  const ctx: AppContext = {
    engine, library, analyzer: {} as IAnalyzer, controllers: new StubControllers(), controls, keyboard: new StubKeyboard(), events,
    loadTrack, loadSample: async (slot, id) => { const t = await library.getTrack(id); engine.sampler.setSlot(slot, {}); engine.sampler.slots[slot] = { ...engine.sampler.slots[slot], loaded: true, name: t?.title ?? 'Sample' }; },
    analyze: (ids) => { for (const id of ids) events.emit('analysis-progress', { trackId: id, stage: 'tempo', progress: 0.4 }); },
    getAnalysisSettings: () => analysisSettings,
    setAnalysisSettings: (p) => { analysisSettings = { ...analysisSettings, ...p }; events.emit('analysis-settings', analysisSettings); },
    getUiSettings: () => ui,
    setUiSettings: (p) => { ui = { ...ui, ...p }; events.emit('ui-settings', ui); },
    getBrowserSelection: () => selection,
    setBrowserSelection: (ids) => { selection = ids; events.emit('browser-selection', ids); },
    capabilities: caps,
  };
  registerCatalog(controls, engine, { ui: () => ui, setUi: (p) => ctx.setUiSettings(p), loadSel: (d) => { if (selection[0]) void loadTrack(d, selection[0]); } });
  if (o.preload) {
    void (async () => {
      await loadTrack(0, 't0'); await loadTrack(1, 't1'); await loadTrack(2, 't2'); await loadTrack(3, 't3');
      const d = engine.decks;
      d[0].seek(75.3); d[1].seek(140.7); d[2].seek(30); d[3].seek(12);
      d[0].st = { ...d[0].st, isMaster: true, sync: true };
      d[1].st = { ...d[1].st, sync: true };
      d[1].setPitchFader(0.12);
      d[0].autoLoop(4);
      d[2].setSlip(true);
      d[1].seek(d[1].st.duration - 25);
      if (o.play) { d[0].play(); d[1].play(); d[2].play(); }
      engine.recorder.st = { ...engine.recorder.st, recording: o.play, elapsedSec: 754 };
    })();
  }
  return { ctx, engine };
}
