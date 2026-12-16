import { describe, expect, it } from 'vitest';
import { padInfo, samplerSlotForPad, ROLL_BEATS } from '../../../src/ui/deck/padinfo';
import { matchFromMessage, describeSource } from '../../../src/ui/settings/mapping-editor';
import { describeMessage } from '../../../src/ui/settings/controllers-tab';
import { comboLabel } from '../../../src/ui/settings/keyboard-tab';
import { filterControls } from '../../../src/ui/settings/control-picker';
import { angleDelta } from '../../../src/ui/deck/jog';
import type { ControlDescriptor, CuePoint, DeckState, MidiMessage, SamplerSlotState } from '../../../src/core/types';

const st = (p: Partial<DeckState> = {}): DeckState => ({
  deck: 0, trackId: 't', playState: 'playing', position: 10, duration: 300, rate: 1, pitchFader: 0, tempoRange: 10, keyLock: false, keyShift: 0,
  originalBpm: 120, bpm: 120, sync: false, isMaster: false, quantize: true, slip: false, slipPosition: null, reverse: false, jogMode: 'vinyl', jogTouched: false,
  cuePoint: 0, loop: { active: false, inSec: null, outSec: null, beats: null, roll: false }, beatPhase: 0, beatInBar: 0, endWarning: false, censor: false, ...p,
});

describe('pad info', () => {
  const cues: CuePoint[] = [
    { id: 'a', kind: 'hot', slot: 0, sec: 1, color: '#ff0000', label: 'Intro' },
    { id: 'l', kind: 'loop', slot: 2, sec: 5, endSec: 7, color: '#00ff00' },
  ];
  it('hot cues show colour and label, empty slots are dark', () => {
    expect(padInfo('hotcue', 0, 0, st(), cues, null)).toMatchObject({ label: 'A', color: '#ff0000', lit: true, sub: 'Intro' });
    expect(padInfo('hotcue', 0, 1, st(), cues, null)).toMatchObject({ label: 'B', color: null, lit: false });
    expect(padInfo('hotcue', 0, 2, st(), cues, null)).toMatchObject({ color: '#00ff00', sub: 'loop' });
  });
  it('roll pads light for the active roll size', () => {
    const s = st({ loop: { active: true, inSec: 1, outSec: 1.125, beats: ROLL_BEATS[2], roll: true } });
    expect(padInfo('roll', 0, 2, s, [], null).lit).toBe(true);
    expect(padInfo('roll', 0, 3, s, [], null).lit).toBe(false);
    expect(padInfo('roll', 0, 0, s, [], null).label).toBe('1/16');
  });
  it('sampler pads are banked per deck side', () => {
    expect(samplerSlotForPad(0, 0)).toBe(0);
    expect(samplerSlotForPad(1, 0)).toBe(8);
    expect(samplerSlotForPad(3, 7)).toBe(15);
    const slots = Array.from({ length: 16 }, (_, i) => ({ slot: i, name: `S${i}`, loaded: i === 9, playing: i === 9, mode: 'oneshot', volume: 1, pitch: 0, sync: false, bpm: null, color: '#123456' })) as SamplerSlotState[];
    expect(padInfo('sampler', 1, 1, st(), [], slots)).toMatchObject({ label: 'S10', lit: true, color: '#123456' });
    expect(padInfo('sampler', 0, 1, st(), [], slots)).toMatchObject({ color: null, sub: 'empty' });
  });
  it('key shift pads reflect current shift', () => {
    expect(padInfo('keyshift', 0, 1, st({ keyShift: 2 }), [], null)).toMatchObject({ label: '+2', lit: true });
    expect(padInfo('beatjump', 0, 0, st(), [], null).label).toBe('−1');
  });
});

describe('controller helpers', () => {
  const msg = (p: Partial<MidiMessage>): MidiMessage => ({ deviceId: 'd', deviceName: 'Dev', time: 0, type: 'cc', channel: 0, number: 1, value: 64, data: new Uint8Array([0xb0, 1, 64]), ...p });
  it('learn: message → match', () => {
    expect(matchFromMessage(msg({ type: 'noteon', channel: 2, number: 60 }))).toEqual({ type: 'note', channel: 2, number: 60 });
    expect(matchFromMessage(msg({ type: 'noteoff', number: 61 }))).toEqual({ type: 'note', channel: 0, number: 61 });
    expect(matchFromMessage(msg({ type: 'cc', number: 7, hiRes: true }))).toEqual({ type: 'cc14', channel: 0, number: 7, lsbNumber: 39 });
    expect(matchFromMessage(msg({ type: 'pitchbend', channel: 3 }))).toEqual({ type: 'pitchbend', channel: 3, number: -1 });
    expect(matchFromMessage(msg({ type: 'clock' }))).toBeNull();
  });
  it('source / message descriptions', () => {
    expect(describeSource({ midi: { type: 'cc', channel: 0, number: 19 } })).toBe('CC ch 1 #19');
    expect(describeSource({ midi: { type: 'pitchbend', channel: -1, number: -1 } })).toBe('Pitch bend any ch');
    expect(describeSource({ hid: { field: 'jog_l' } })).toBe('HID jog_l');
    expect(describeMessage(msg({}))).toContain('[b0 01 40]');
    expect(describeMessage({ deviceId: 'h', deviceName: 'H', time: 0, reportId: 1, data: new Uint8Array([1, 255]) })).toBe('hid report 1  [01 ff]');
  });
  it('keyboard combo labels', () => {
    expect(comboLabel({ key: 'k', mods: ['shift', 'ctrl'] })).toBe('Ctrl + Shift + K');
    expect(comboLabel({ key: ' ', mods: [] })).toBe('Space');
    expect(comboLabel({ key: 'ArrowUp', mods: ['alt'] })).toBe('Alt + ArrowUp');
  });
  it('function picker search groups and matches all words', () => {
    const list: ControlDescriptor[] = [
      { id: 'deck.1.play', label: 'Deck 1 play', group: 'deck', kind: 'toggle' },
      { id: 'deck.2.play', label: 'Deck 2 play', group: 'deck', kind: 'toggle' },
      { id: 'mixer.1.eq.low', label: 'EQ low', group: 'mixer', kind: 'absolute', bipolar: true },
    ];
    const r = filterControls(list, 'deck 1 play');
    expect([...r.keys()]).toEqual(['Deck']);
    expect(r.get('Deck')!.map((d) => d.id)).toEqual(['deck.1.play']);
    expect(filterControls(list, 'eq low').get('Mixer')!.length).toBe(1);
    expect(filterControls(list, '').size).toBe(2);
  });
  it('jog angle delta wraps across ±π', () => {
    expect(angleDelta(0, 0, 1, 0, 0, 1)).toBeCloseTo(Math.PI / 2);
    expect(angleDelta(0, 0, -1, 0.01, -1, -0.01)).toBeCloseTo(0.02, 2);
  });
});
