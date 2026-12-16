import { describe, it, expect, beforeEach } from 'vitest';
import { ControlRegistry, button } from '../../../src/core/controls';
import type { BeatGrid, CuePoint, DeckId, IAudioEngine, PadMode, UiSettings } from '../../../src/core/types';
import { Pads, ROLL_SIZES, JUMP_BEATS, KEY_SHIFTS, PAD_MODES, DEFAULT_CUSTOM_PADS } from '../../../src/app/pads';

type Call = [string, ...unknown[]];

/** Records every deck/sampler call; state is plain data the test can edit. */
function fakeDeck(log: Call[], d: number) {
  const st = { position: 0, slip: false, originalBpm: 120 as number | null, keyShift: 0, loop: { active: false, roll: false, beats: null as number | null } };
  let cues: CuePoint[] = [];
  let grid: BeatGrid | null = { anchors: [{ sec: 0, bpm: 120, beatIndex: 0 }], beatsPerBar: 4, downbeatPhase: 0 };
  const rec = (name: string) => (...a: unknown[]) => { log.push([`${d}.${name}`, ...a]); };
  return {
    st,
    setCues: (c: CuePoint[]) => { cues = c; },
    setGrid: (g: BeatGrid | null) => { grid = g; },
    getState: () => st,
    getCues: () => cues,
    getBeatGrid: () => grid,
    hotCue: rec('hotCue'), deleteHotCue: rec('deleteHotCue'), deleteCue: rec('deleteCue'), jumpToCue: rec('jumpToCue'),
    saveLoop: rec('saveLoop'), loopRoll: rec('loopRoll'), beatJump: rec('beatJump'), setKeyShift: rec('setKeyShift'),
    seek: (s: number) => { st.position = s; log.push([`${d}.seek`, s]); },
    setSlip: (on: boolean) => { st.slip = on; log.push([`${d}.setSlip`, on]); },
  };
}

describe('Pads', () => {
  let log: Call[];
  let controls: ControlRegistry;
  let ui: Partial<UiSettings>;
  let decks: ReturnType<typeof fakeDeck>[];
  let slots: { slot: number; name: string | null; loaded: boolean; playing: boolean; color: string }[];
  let custom: string[][];
  let pads: Pads;

  const press = (deck: number, pad: number, shift = false) => {
    controls.dispatch(`deck.${deck}.${shift ? 'shift_pad' : 'pad'}.${pad}`, { value: 1, source: 'midi' });
    controls.dispatch(`deck.${deck}.${shift ? 'shift_pad' : 'pad'}.${pad}`, { value: 0, source: 'midi' });
  };
  const mode = (deck: number, m: PadMode) => controls.dispatch(`deck.${deck}.pad_mode.${m}`, { value: 1, source: 'ui' });

  beforeEach(() => {
    log = [];
    controls = new ControlRegistry();
    ui = {};
    decks = [0, 1, 2, 3].map((d) => fakeDeck(log, d));
    slots = Array.from({ length: 16 }, (_, i) => ({ slot: i, name: i === 9 ? 'Horn' : null, loaded: i === 9, playing: false, color: '#ff00ff' }));
    custom = [0, 1, 2, 3].map(() => [...DEFAULT_CUSTOM_PADS]);
    const engine = {
      decks,
      sampler: { trigger: (s: number, down: boolean) => log.push(['sampler.trigger', s, down]), stop: (s: number) => log.push(['sampler.stop', s]), getSlots: () => slots },
    } as unknown as IAudioEngine;
    pads = new Pads({ engine, controls, getUi: () => ui as UiSettings, setUi: (p) => { ui = { ...ui, ...p }; }, getCustom: (d: DeckId) => custom[d] });
  });

  it('registers pad, shift pad and pad mode controls for 4 decks', () => {
    const ids = controls.list().map((c) => c.id);
    expect(ids).toHaveLength(4 * (8 + 8 + PAD_MODES.length));
    expect(ids).toContain('deck.4.pad.8');
    expect(ids).toContain('deck.1.shift_pad.1');
    expect(ids).toContain('deck.3.pad_mode.slicer');
    expect(controls.get('deck.1.pad.1')!.descriptor.kind).toBe('momentary');
    expect(controls.get('deck.1.pad_mode.roll')!.descriptor.kind).toBe('trigger');
  });

  it('defaults to hot cue mode; pads press/release hot cues, shift deletes on press only', () => {
    expect(pads.mode(0)).toBe('hotcue');
    press(1, 3);
    press(1, 3, true);
    expect(log).toEqual([['0.hotCue', 2, true], ['0.hotCue', 2, false], ['0.deleteHotCue', 2]]);
  });

  it('pad mode controls switch one deck only and report feedback', () => {
    mode(2, 'roll');
    expect(ui.padMode).toEqual(['hotcue', 'roll', 'hotcue', 'hotcue']);
    expect(controls.get('deck.2.pad_mode.roll')!.getValue!()).toBe(1);
    expect(controls.get('deck.2.pad_mode.hotcue')!.getValue!()).toBe(0);
    expect(controls.get('deck.1.pad_mode.hotcue')!.getValue!()).toBe(1);
  });

  it('roll: momentary loop roll at the pad size, shift doubles it', () => {
    mode(1, 'roll');
    press(1, 1); press(1, 5, true);
    expect(log).toEqual([['0.loopRoll', ROLL_SIZES[0], true], ['0.loopRoll', ROLL_SIZES[0], false], ['0.loopRoll', ROLL_SIZES[4] * 2, true], ['0.loopRoll', ROLL_SIZES[4] * 2, false]]);
    decks[0].st.loop = { active: true, roll: true, beats: ROLL_SIZES[2] };
    expect(pads.info(0, 2)!.lit).toBe(true);
    expect(pads.info(0, 3)!.lit).toBe(false);
    expect(pads.info(0, 0)!.label).toBe('1/16');
  });

  it('beat jump and key shift act on press only; shift multiplies jump by 4 / resets key', () => {
    mode(1, 'beatjump');
    press(1, 2); press(1, 6, true);
    mode(1, 'keyshift');
    press(1, 3); press(1, 3, true);
    expect(log).toEqual([['0.beatJump', JUMP_BEATS[1]], ['0.beatJump', JUMP_BEATS[5] * 4], ['0.setKeyShift', KEY_SHIFTS[2]], ['0.setKeyShift', 0]]);
    decks[0].st.keyShift = KEY_SHIFTS[2];
    expect(pads.info(0, 2)!.lit).toBe(true);
    expect(pads.info(0, 7)!.label).toBe('Reset');
  });

  it('sampler: decks 1/3 use slots 1-8, decks 2/4 slots 9-16; shift stops', () => {
    mode(2, 'sampler'); mode(3, 'sampler');
    press(2, 2); press(2, 2, true); press(3, 1);
    expect(log).toEqual([['sampler.trigger', 9, true], ['sampler.trigger', 9, false], ['sampler.stop', 9], ['sampler.trigger', 0, true], ['sampler.trigger', 0, false]]);
    expect(pads.info(1, 1)).toEqual({ label: 'Horn', color: '#ff00ff', lit: false });
    expect(pads.info(1, 0)!.color).toBeNull();
  });

  it('saved loops: slotted loops keep their pad, unslotted fill free pads in time order; empty pad saves the active loop', () => {
    mode(1, 'savedloop');
    decks[0].setCues([
      { id: 'late', kind: 'loop', sec: 40, endSec: 42, color: '#111111' },
      { id: 's1', kind: 'loop', slot: 1, sec: 50, endSec: 52, color: '#222222', label: 'Slot1' },
      { id: 'early', kind: 'loop', sec: 10, endSec: 12, color: '#333333' },
      { id: 'hot', kind: 'hot', slot: 0, sec: 1, color: '#444444' },
    ]);
    press(1, 1); press(1, 2); press(1, 3);
    expect(log).toEqual([['0.jumpToCue', 'early'], ['0.jumpToCue', 's1'], ['0.jumpToCue', 'late']]);
    expect(pads.info(0, 1)).toEqual({ label: 'Slot1', color: '#222222', lit: true });
    log.length = 0;
    press(1, 5); // empty pad, no active loop → nothing
    decks[0].st.loop = { active: true, roll: false, beats: 4 };
    press(1, 5);
    press(1, 1, true);
    expect(log).toEqual([['0.saveLoop', 4], ['0.deleteCue', 'early']]);
    expect(pads.info(0, 6)).toEqual({ label: 'Save', color: null, lit: false });
  });

  it('slicer: slices the current bar into beats, rolls 1 beat with slip, restores on release', () => {
    mode(1, 'slicer');
    decks[0].st.position = 5.3; // 120 BPM: beat 10 → bar starts at beat 8 = 4.0 s
    const ctl = 'deck.1.pad.4';
    controls.dispatch(ctl, { value: 1, source: 'midi' });
    expect(log).toEqual([['0.setSlip', true], ['0.seek', 5.5], ['0.loopRoll', 1, true]]);
    // second pad while the first is held: re-slices from the same bar
    controls.dispatch('deck.1.pad.2', { value: 1, source: 'midi' });
    expect(log.slice(3)).toEqual([['0.loopRoll', 1, false], ['0.seek', 4.5], ['0.loopRoll', 1, true]]);
    log.length = 0;
    controls.dispatch(ctl, { value: 0, source: 'midi' });
    expect(log).toEqual([]);
    controls.dispatch('deck.1.pad.2', { value: 0, source: 'midi' });
    expect(log).toEqual([['0.loopRoll', 1, false], ['0.setSlip', false]]);
  });

  it('slicer keeps slip on when it was already on, and does nothing without a grid', () => {
    mode(1, 'slicer');
    decks[0].st.slip = true;
    press(1, 1);
    expect(log.filter((c) => c[0] === '0.setSlip')).toEqual([['0.setSlip', true]]);
    log.length = 0;
    decks[0].setGrid(null);
    press(1, 1);
    expect(log).toEqual([]);
  });

  it('custom mode dispatches the configured deck control', () => {
    const got: [string, number][] = [];
    controls.register(button('deck.2.loop_in', 'in', 'deck', (down) => got.push(['loop_in', down ? 1 : 0])));
    mode(2, 'custom');
    press(2, 1);
    expect(got).toEqual([['loop_in', 1], ['loop_in', 0]]);
    expect(pads.info(1, 6)!.label).toBe('beatjump back');
  });

  it('hot cue info: lit with label/colour when set, letter otherwise', () => {
    decks[0].setCues([{ id: 'a', kind: 'hot', slot: 1, sec: 3, color: '#00ff00', label: 'Drop' }, { id: 'm', kind: 'memory', sec: 2, color: '#0000ff' }]);
    expect(pads.info(0, 1)).toEqual({ label: 'Drop', color: '#00ff00', lit: true });
    expect(pads.info(0, 0)).toEqual({ label: 'A', color: null, lit: false });
    expect(controls.get('deck.1.pad.2')!.getValue!()).toBe(1);
  });

  it('destroy unregisters every control', () => {
    pads.destroy();
    expect(controls.list()).toHaveLength(0);
  });
});
