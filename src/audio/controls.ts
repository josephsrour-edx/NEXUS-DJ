/**
 * registerAudioControls: every deck / mixer / fx / sampler / recorder
 * control id of the ARCHITECTURE.md catalog, with feedback getters.
 * Works against the public interfaces only (so a native engine can reuse it).
 */
import { absolute, button, relative, toggle } from '../core/controls';
import type {
  ChannelId, ControlHandler, DeckId, FxTarget, IAudioEngine, IControlRegistry, IDeck, IEffects, TempoRange, XfAssign,
} from '../core/types';
import { LOOP_SIZE_TOKENS, LOOP_SIZES, loopTokenToBeats } from './beatgrid';
import { trimDbToKnob, trimKnobToDb } from './mixmath';

export interface AudioControlOptions {
  /** Where a finished recording goes (default: browser download). */
  onRecordingFinished?: (r: { blob: Blob; fileName: string }) => void;
  onError?: (e: unknown) => void;
}

const TEMPO_RANGES: TempoRange[] = [6, 10, 16, 25, 50, 100];
const JUMP_SIZES = [0.25, 0.5, 1, 2, 4, 8, 16, 32, 64];
const FX_BEATS = [0.125, 0.25, 0.5, 0.75, 1, 2, 4, 8, 16, 32];
const BEND = 0.75; // × 4 % max bend
const BRAKE_SEC = 1;
const XF_CYCLE: XfAssign[] = ['A', 'THRU', 'B'];

const bi = (v01: number) => v01 * 2 - 1;
const unbi = (v: number) => (v + 1) / 2;

function download(r: { blob: Blob; fileName: string }) {
  if (typeof document === 'undefined') return;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(r.blob);
  a.download = r.fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}

function jog(id: string, label: string, apply: (rev: number, touch: boolean | undefined) => void): ControlHandler {
  return { descriptor: { id, label, group: 'deck', kind: 'jog' }, apply: (i) => apply(i.value, i.touch) };
}

export function registerAudioControls(registry: IControlRegistry, engine: IAudioEngine, opts: AudioControlOptions = {}): () => void {
  const off: (() => void)[] = [];
  const reg = (h: ControlHandler) => off.push(registry.register(h));
  const err = opts.onError ?? ((e: unknown) => console.error('[audio controls]', e));

  engine.decks.forEach((d, n) => registerDeck(reg, d, n + 1));
  registerMixer(reg, engine);
  registerFx(reg, engine.effects);

  // ── sampler ──
  let samplerVol = 0.8;
  for (let s = 0; s < 16; s++) {
    reg(button(`sampler.${s + 1}.trigger`, `Sampler ${s + 1}`, 'sampler', (down) => engine.sampler.trigger(s, down),
      () => (engine.sampler.getSlots()[s]?.playing ? 1 : 0)));
    reg(button(`sampler.${s + 1}.stop`, `Sampler ${s + 1} stop`, 'sampler', () => engine.sampler.stop(s), undefined, 'trigger'));
  }
  reg(absolute('sampler.volume', 'Sampler volume', 'sampler', () => samplerVol, (v) => { samplerVol = v; engine.sampler.setMasterVolume(v); }));

  // ── recorder ──
  let recBusy = false;
  reg(toggle('app.record', 'Record', 'recorder', () => engine.recorder.getState().recording, (on) => {
    if (recBusy) return;
    recBusy = true;
    const st = engine.recorder.getState();
    const p = on
      ? engine.recorder.start({ format: st.format, mp3Bitrate: st.mp3Bitrate })
      : engine.recorder.stop().then((r) => (opts.onRecordingFinished ?? download)(r));
    void p.catch(err).finally(() => { recBusy = false; });
  }));

  return () => { for (const f of off) f(); off.length = 0; };
}

function registerDeck(reg: (h: ControlHandler) => void, d: IDeck, N: number) {
  const id = (s: string) => `deck.${N}.${s}`;
  const L = (s: string) => `Deck ${N} ${s}`;
  const st = () => d.getState();
  let loopSize = 4;
  let jumpSize = 4;
  let braked = false;
  const trig = (name: string, label: string, f: () => void, get?: () => number) => reg(button(id(name), L(label), 'deck', f, get, 'trigger'));
  const mom = (name: string, label: string, f: (down: boolean) => void, get?: () => number) => reg(button(id(name), L(label), 'deck', f, get, 'momentary'));
  const tog = (name: string, label: string, get: () => boolean, set: (v: boolean) => void) => reg(toggle(id(name), L(label), 'deck', get, set));

  tog('play', 'play', () => st().playState === 'playing' || st().playState === 'cueing', (v) => (v ? d.play() : d.pause()));
  mom('cue', 'cue', (down) => d.cue(down), () => (st().playState === 'cueing' || (st().playState === 'stopped' && Math.abs(st().position - st().cuePoint) < 0.01) ? 1 : 0));
  trig('cue_set', 'set cue', () => d.setCuePoint());
  trig('restart', 'restart', () => d.restart());
  tog('reverse', 'reverse', () => st().reverse, (v) => d.setReverse(v));
  mom('brake', 'brake', (down) => {
    if (down) { braked = st().playState === 'playing'; if (braked) d.brake(BRAKE_SEC); }
    else if (braked) { braked = false; d.play(); }
  });
  trig('spinback', 'spin back', () => {
    const ext = d as IDeck & { spinback?: (sec: number) => void };
    if (ext.spinback) ext.spinback(1); else d.brake(0.3);
  });
  tog('sync', 'sync', () => st().sync, (v) => d.setSync(v));
  trig('master', 'master', () => d.setMaster(), () => (st().isMaster ? 1 : 0));
  tog('quantize', 'quantize', () => st().quantize, (v) => d.setQuantize(v));
  tog('keylock', 'key lock', () => st().keyLock, (v) => d.setKeyLock(v));
  tog('slip', 'slip', () => st().slip, (v) => d.setSlip(v));
  tog('vinyl', 'vinyl mode', () => st().jogMode === 'vinyl', (v) => d.setJogMode(v ? 'vinyl' : 'cdj'));
  mom('censor', 'censor', (down) => d.setCensor(down), () => (st().censor ? 1 : 0));
  reg(absolute(id('pitch'), L('pitch'), 'deck', () => unbi(st().pitchFader), (v) => d.setPitchFader(bi(v)), true));
  mom('pitch_bend_up', 'pitch bend +', (down) => d.pitchBend(down ? BEND : 0));
  mom('pitch_bend_down', 'pitch bend −', (down) => d.pitchBend(down ? -BEND : 0));
  trig('tempo_range', 'tempo range', () => {
    const i = TEMPO_RANGES.indexOf(st().tempoRange);
    d.setTempoRange(TEMPO_RANGES[(i + 1) % TEMPO_RANGES.length]);
  });
  reg(jog(id('jog'), L('jog'), (rev, touch) => { if (touch !== undefined) d.jogTouch(touch); if (rev) d.jogTurn(rev); }));
  mom('jog_touch', 'jog touch', (down) => d.jogTouch(down), () => (st().jogTouched ? 1 : 0));
  reg(jog(id('jog_search'), L('jog search'), (rev) => { if (rev) d.jogSearch(rev); }));

  const hasHot = (k: number) => d.getCues().some((c) => c.slot === k && (c.kind === 'hot' || c.kind === 'loop'));
  for (let k = 0; k < 8; k++) {
    mom(`hotcue.${k + 1}`, `hot cue ${k + 1}`, (down) => d.hotCue(k, down), () => (hasHot(k) ? 1 : 0));
    trig(`hotcue.${k + 1}.delete`, `delete hot cue ${k + 1}`, () => d.deleteHotCue(k));
  }
  trig('memory_cue', 'memory cue', () => { d.addMemoryCue(); });
  const cueStep = (dir: 1 | -1) => {
    const pos = st().position;
    const secs = [...new Set(d.getCues().filter((c) => c.kind !== 'loop').map((c) => c.sec).concat([0]))].sort((a, b) => a - b);
    const t = dir > 0 ? secs.find((s) => s > pos + 0.05) : [...secs].reverse().find((s) => s < pos - 0.05);
    if (t === undefined) return;
    const cue = d.getCues().find((c) => c.sec === t && c.kind !== 'loop');
    if (cue) d.jumpToCue(cue.id);
    else if (st().playState === 'playing') d.seek(t);
    else d.setCuePoint(t);
  };
  trig('cue_prev', 'previous cue', () => cueStep(-1));
  trig('cue_next', 'next cue', () => cueStep(1));

  const loopActive = () => (st().loop.active ? 1 : 0);
  trig('loop_in', 'loop in', () => d.loopIn(), () => (st().loop.inSec !== null ? 1 : 0));
  trig('loop_out', 'loop out', () => d.loopOut(), loopActive);
  trig('reloop', 'reloop', () => d.reloop(), loopActive);
  trig('loop_exit', 'loop exit', () => d.exitLoop(), loopActive);
  trig('loop_halve', 'loop ½', () => { if (st().loop.inSec !== null && st().loop.outSec !== null) d.loopHalve(); else loopSize = Math.max(1 / 32, loopSize / 2); });
  trig('loop_double', 'loop ×2', () => { if (st().loop.inSec !== null && st().loop.outSec !== null) d.loopDouble(); else loopSize = Math.min(32, loopSize * 2); });
  trig('autoloop', 'auto loop', () => d.autoLoop(loopSize), loopActive);
  reg(relative(id('loop_size'), L('loop size'), 'deck', (steps) => {
    const i = LOOP_SIZES.findIndex((x) => Math.abs(x - loopSize) < 1e-9);
    loopSize = LOOP_SIZES[Math.max(0, Math.min(LOOP_SIZES.length - 1, (i < 0 ? 7 : i) + Math.sign(steps)))];
    if (st().loop.active && !st().loop.roll) d.autoLoop(loopSize);
  }));
  for (const tok of LOOP_SIZE_TOKENS) {
    const beats = loopTokenToBeats(tok);
    const isThis = () => (st().loop.active && st().loop.beats !== null && Math.abs(st().loop.beats! - beats) < 1e-6 ? 1 : 0);
    trig(`autoloop.${tok}`, `auto loop ${tok.replace('_', '/')}`, () => d.autoLoop(beats), () => (isThis() && !st().loop.roll ? 1 : 0));
    mom(`roll.${tok}`, `loop roll ${tok.replace('_', '/')}`, (down) => d.loopRoll(beats, down), () => (isThis() && st().loop.roll ? 1 : 0));
  }
  const moveBeats = () => st().loop.beats ?? jumpSize;
  trig('loop_move_fwd', 'loop move →', () => d.loopMove(moveBeats()));
  trig('loop_move_back', 'loop move ←', () => d.loopMove(-moveBeats()));
  trig('beatjump_fwd', 'beat jump →', () => d.beatJump(jumpSize));
  trig('beatjump_back', 'beat jump ←', () => d.beatJump(-jumpSize));
  reg(relative(id('beatjump_size'), L('beat jump size'), 'deck', (steps) => {
    const i = JUMP_SIZES.indexOf(jumpSize);
    jumpSize = JUMP_SIZES[Math.max(0, Math.min(JUMP_SIZES.length - 1, (i < 0 ? 4 : i) + Math.sign(steps)))];
  }));
  trig('keyshift_up', 'key +1', () => d.setKeyShift(st().keyShift + 1));
  trig('keyshift_down', 'key −1', () => d.setKeyShift(st().keyShift - 1));
  trig('keyshift_reset', 'key reset', () => d.setKeyShift(0), () => (st().keyShift !== 0 ? 1 : 0));
  trig('eject', 'eject', () => { if (st().playState !== 'playing') d.unload(); });
  trig('save_loop', 'save loop', () => { d.saveLoop(); });
}

function registerMixer(reg: (h: ControlHandler) => void, engine: IAudioEngine) {
  const mx = engine.mixer;
  for (let c = 0; c < 4; c++) {
    const ch = c as ChannelId;
    const id = (s: string) => `mixer.${c + 1}.${s}`;
    const L = (s: string) => `Ch ${c + 1} ${s}`;
    const g = () => mx.getChannel(ch);
    reg(absolute(id('trim'), L('trim'), 'mixer', () => trimDbToKnob(g().trim), (v) => mx.setChannel(ch, { trim: trimKnobToDb(v) })));
    for (const band of ['high', 'mid', 'low'] as const) {
      const key = band === 'high' ? 'eqHigh' : band === 'mid' ? 'eqMid' : 'eqLow';
      const kill = band === 'high' ? 'killHigh' : band === 'mid' ? 'killMid' : 'killLow';
      reg(absolute(id(`eq.${band}`), L(`EQ ${band}`), 'mixer', () => unbi(g()[key]), (v) => mx.setChannel(ch, { [key]: bi(v) }), true));
      reg(toggle(id(`kill.${band}`), L(`kill ${band}`), 'mixer', () => g()[kill], (v) => mx.setChannel(ch, { [kill]: v })));
    }
    reg(absolute(id('filter'), L('filter'), 'mixer', () => unbi(g().filter), (v) => mx.setChannel(ch, { filter: bi(v) }), true));
    reg(absolute(id('fader'), L('fader'), 'mixer', () => g().fader, (v) => mx.setChannel(ch, { fader: v })));
    reg(toggle(id('cue'), L('cue'), 'mixer', () => g().cue, (v) => mx.setChannel(ch, { cue: v })));
    reg(button(id('xf_assign'), L('crossfader assign'), 'mixer', () => {
      const i = XF_CYCLE.indexOf(g().xfAssign);
      mx.setChannel(ch, { xfAssign: XF_CYCLE[(i + 1) % XF_CYCLE.length] });
    }, () => (g().xfAssign === 'A' ? 0 : g().xfAssign === 'B' ? 1 : 0.5), 'trigger'));
  }
  const m = () => mx.getMaster();
  reg(absolute('mixer.xfader', 'Crossfader', 'mixer', () => unbi(m().crossfader), (v) => mx.setMaster({ crossfader: bi(v) }), true));
  reg(absolute('mixer.master', 'Master volume', 'mixer', () => m().masterVolume, (v) => mx.setMaster({ masterVolume: v })));
  reg(absolute('mixer.booth', 'Booth volume', 'mixer', () => m().boothVolume, (v) => mx.setMaster({ boothVolume: v })));
  reg(absolute('mixer.phones_vol', 'Headphones volume', 'mixer', () => m().phonesVolume, (v) => mx.setMaster({ phonesVolume: v })));
  reg(absolute('mixer.phones_mix', 'Headphones cue/master', 'mixer', () => m().phonesMix, (v) => mx.setMaster({ phonesMix: v })));
  reg(absolute('mixer.xf_curve', 'Crossfader curve', 'mixer', () => m().xfCurveAmount, (v) => mx.setMaster({ xfCurveAmount: v })));
  reg(toggle('mixer.xf_reverse', 'Crossfader reverse', 'mixer', () => m().xfReverse, (v) => mx.setMaster({ xfReverse: v })));
  reg(absolute('mixer.mic_vol', 'Mic volume', 'mixer', () => m().micVolume, (v) => mx.setMaster({ micVolume: v })));
}

function registerFx(reg: (h: ControlHandler) => void, fx: IEffects) {
  const types = () => {
    const t = fx.descriptors.map((d) => d.type);
    return t.includes('none') ? t : ['none' as const, ...t];
  };
  const cycle = (u: number, slot: number, steps: number) => {
    const t = types();
    const cur = t.indexOf(fx.getUnit(u).slots[slot]?.type ?? 'none');
    const n = t.length;
    fx.setSlot(u, slot, { type: t[(((cur + Math.sign(steps)) % n) + n) % n] });
  };
  const stepBeats = (u: number, dir: number) => {
    const b = fx.getUnit(u).beats;
    let i = FX_BEATS.findIndex((x) => x >= b - 1e-9);
    if (i < 0) i = FX_BEATS.length - 1;
    fx.setUnit(u, { beats: FX_BEATS[Math.max(0, Math.min(FX_BEATS.length - 1, i + (dir > 0 ? 1 : -1)))] });
  };
  const same = (a: FxTarget, b: FxTarget) => a.kind === b.kind && (a.kind !== 'channel' || (b.kind === 'channel' && a.ch === b.ch));
  const hasT = (u: number, t: FxTarget) => fx.getUnit(u).targets.some((x) => same(x, t));
  const toggleT = (u: number, t: FxTarget, on: boolean) => {
    const cur = fx.getUnit(u).targets.filter((x) => !same(x, t));
    fx.setUnit(u, { targets: on ? [...cur, t] : cur });
  };
  const paramDesc = (u: number, k: number, p: number) => {
    const s = fx.getUnit(u).slots[k];
    return { s, d: fx.descriptors.find((x) => x.type === s?.type)?.params[p] };
  };

  for (let u = 0; u < 2; u++) {
    const id = (s: string) => `fx.${u + 1}.${s}`;
    const L = (s: string) => `FX${u + 1} ${s}`;
    reg(toggle(id('on'), L('on'), 'fx', () => fx.getUnit(u).enabled, (v) => fx.setUnit(u, { enabled: v })));
    reg(button(id('momentary'), L('momentary'), 'fx', (down) => fx.momentary(u, down)));
    reg(absolute(id('drywet'), L('dry/wet'), 'fx', () => fx.getUnit(u).dryWet, (v) => fx.setUnit(u, { dryWet: v })));
    reg(button(id('beats_up'), L('beats +'), 'fx', () => stepBeats(u, 1), undefined, 'trigger'));
    reg(button(id('beats_down'), L('beats −'), 'fx', () => stepBeats(u, -1), undefined, 'trigger'));
    reg(relative(id('beats'), L('beats'), 'fx', (steps) => stepBeats(u, steps)));
    reg(relative(id('type'), L('type'), 'fx', (steps) => cycle(u, 0, steps)));
    for (let k = 0; k < 3; k++) {
      reg(toggle(id(`slot.${k + 1}.on`), L(`slot ${k + 1} on`), 'fx', () => !!fx.getUnit(u).slots[k]?.on, (v) => fx.setSlot(u, k, { on: v })));
      reg(relative(id(`slot.${k + 1}.type`), L(`slot ${k + 1} type`), 'fx', (steps) => cycle(u, k, steps)));
      for (let p = 0; p < 3; p++) {
        reg(absolute(id(`slot.${k + 1}.param.${p + 1}`), L(`slot ${k + 1} param ${p + 1}`), 'fx', () => {
          const { s, d } = paramDesc(u, k, p);
          if (!s || !d || d.max === d.min) return 0;
          return ((s.params[d.id] ?? d.default) - d.min) / (d.max - d.min);
        }, (v) => {
          const { d } = paramDesc(u, k, p);
          if (d) fx.setSlot(u, k, { params: { [d.id]: d.min + v * (d.max - d.min) } });
        }));
      }
    }
    for (let c = 0; c < 4; c++) {
      const t: FxTarget = { kind: 'channel', ch: c as DeckId };
      reg(toggle(id(`assign.${c + 1}`), L(`assign ch ${c + 1}`), 'fx', () => hasT(u, t), (v) => toggleT(u, t, v)));
    }
    const mt: FxTarget = { kind: 'master' };
    reg(toggle(id('assign.master'), L('assign master'), 'fx', () => hasT(u, mt), (v) => toggleT(u, mt, v)));
  }
}
