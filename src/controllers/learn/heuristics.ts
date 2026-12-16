/**
 * MIDI/HID learn heuristics (pure). Observes the stream of messages coming
 * from the control the user is moving and suggests a MidiMatch + transform:
 *  - buttons: note on/off pairs, or CCs that only toggle between 0 and ≥64
 *  - 14-bit faders/knobs: CC n immediately followed by CC n+32 (either order)
 *  - pitch bend: 14-bit absolute
 *  - relative encoders vs absolute knobs: absolute knobs move through
 *    neighbouring values and practically never repeat a value; encoders repeat
 *    the same few "step" values. The value clusters identify the encoding.
 *  - jog wheels: relative streams at a high message rate (optionally with a
 *    touch note right before the stream).
 * Suggestions refine as more messages arrive; `confidence` grows with evidence.
 */
import type { EncoderMode, LearnCapture, MappingEntry, MappingTransform, MidiMatch, MidiMessage } from '../../core/types';
import { DEFAULT_TICKS_PER_REV } from '../mapping/types';

export type LearnKind = 'button' | 'absolute' | 'absolute14' | 'encoder' | 'jog' | 'unknown';

export interface LearnAnalysis {
  kind: LearnKind;
  confidence: number; // 0..1
  reason: string;
  encoder?: EncoderMode;
  messages: number;
  ratePerSec: number;
}

export interface RichLearnCapture extends LearnCapture { analysis: LearnAnalysis }

interface Stat { values: number[]; times: number[]; first: number }

export interface LearnOptions {
  /** History window for a source. */
  windowMs?: number;
  /** Max gap between the two halves of a 14-bit CC. */
  pairWindowMs?: number;
  /** Messages per second above which a relative stream is considered a jog wheel. */
  jogRate?: number;
}

export class LearnAnalyzer {
  private stats = new Map<string, Stat>();
  private pairs = new Map<string, { msb: number; lsb: number; count: number }>(); // ch:msb
  private lastCc: MidiMessage | null = null;
  private lastNoteOn: MidiMessage | null = null;
  private readonly windowMs: number;
  private readonly pairWindowMs: number;
  private readonly jogRate: number;

  constructor(o: LearnOptions = {}) {
    this.windowMs = o.windowMs ?? 2000;
    this.pairWindowMs = o.pairWindowMs ?? 4;
    this.jogRate = o.jogRate ?? 40;
  }

  reset(): void { this.stats.clear(); this.pairs.clear(); this.lastCc = null; this.lastNoteOn = null; }

  /** Feed a message; returns a capture or null for messages that cannot be learned (clock, etc.). */
  push(m: MidiMessage): RichLearnCapture | null {
    if (m.type === 'clock' || m.type === 'start' || m.type === 'stop' || m.type === 'continue' || m.type === 'other' || m.type === 'aftertouch' || m.type === 'polyaftertouch') return null;
    if (m.type === 'sysex') return { message: m, suggestion: {}, analysis: { kind: 'unknown', confidence: 0, reason: 'sysex cannot be mapped directly', messages: 1, ratePerSec: 0 } };

    if (m.type === 'noteon' || m.type === 'noteoff') {
      if (m.type === 'noteon') this.lastNoteOn = m;
      const st = this.record(`note:${m.channel}:${m.number}`, m);
      const sawBoth = st.values.some((v) => v > 0) && st.values.some((v) => v === 0);
      return this.capture(m, { type: 'note', channel: m.channel, number: m.number }, {}, {
        kind: 'button', confidence: sawBoth ? 0.95 : 0.7, reason: sawBoth ? 'note on/off pair' : 'note message', messages: st.values.length, ratePerSec: rate(st),
      });
    }
    if (m.type === 'program') {
      const st = this.record(`program:${m.channel}`, m);
      return this.capture(m, { type: 'program', channel: m.channel, number: m.number }, { buttonMode: 'trigger' }, { kind: 'button', confidence: 0.6, reason: 'program change', messages: st.values.length, ratePerSec: rate(st) });
    }
    if (m.type === 'pitchbend') {
      const st = this.record(`pb:${m.channel}`, m);
      return this.capture(m, { type: 'pitchbend', channel: m.channel, number: -1 }, { softTakeover: true }, { kind: 'absolute14', confidence: 0.9, reason: '14-bit pitch bend', messages: st.values.length, ratePerSec: rate(st) });
    }
    // CC
    const pair = this.detectPair(m);
    this.lastCc = m;
    if (pair) {
      const key = `cc14:${m.channel}:${pair.msb}`;
      const st = this.record(key, m);
      const p = this.pairs.get(`${m.channel}:${pair.msb}`)!;
      return this.capture(m, { type: 'cc14', channel: m.channel, number: pair.msb, lsbNumber: pair.lsb }, { softTakeover: true }, {
        kind: 'absolute14', confidence: Math.min(0.95, 0.5 + p.count * 0.1), reason: `CC ${pair.msb}+${pair.lsb} arrive together (14-bit)`, messages: st.values.length, ratePerSec: rate(st),
      });
    }
    const st = this.record(`cc:${m.channel}:${m.number}`, m);
    const a = classifyCcValues(st.values, rate(st), this.jogRate);
    const match: MidiMatch = { type: 'cc', channel: m.channel, number: m.number };
    const transform: MappingTransform = {};
    let touch: MidiMatch | undefined;
    if (a.kind === 'encoder' || a.kind === 'jog') transform.encoder = a.encoder;
    if (a.kind === 'jog') {
      transform.ticksPerRev = DEFAULT_TICKS_PER_REV;
      transform.sensitivity = 1;
      const n = this.lastNoteOn;
      if (n && n.channel === m.channel && st.first - n.time < 1000 && st.first >= n.time) touch = { type: 'note', channel: n.channel, number: n.number };
    }
    if (a.kind === 'absolute') transform.softTakeover = true;
    const cap = this.capture(m, match, transform, { ...a, messages: st.values.length, ratePerSec: rate(st) });
    if (touch) cap.suggestion.touch = touch;
    return cap;
  }

  private record(key: string, m: MidiMessage): Stat {
    let st = this.stats.get(key);
    if (!st) this.stats.set(key, (st = { values: [], times: [], first: m.time }));
    st.values.push(m.value);
    st.times.push(m.time);
    while (st.times.length > 2 && m.time - st.times[0] > this.windowMs) { st.times.shift(); st.values.shift(); }
    if (st.values.length > 64) { st.values.shift(); st.times.shift(); }
    return st;
  }

  private detectPair(m: MidiMessage): { msb: number; lsb: number } | null {
    const known = this.pairs.get(`${m.channel}:${m.number}`) ?? this.pairs.get(`${m.channel}:${m.number - 32}`);
    if (known && (known.msb === m.number || known.lsb === m.number)) {
      const prev = this.lastCc;
      if (prev && prev.channel === m.channel && m.time - prev.time <= this.pairWindowMs && (prev.number === known.msb || prev.number === known.lsb) && prev.number !== m.number) known.count++;
      return known;
    }
    const prev = this.lastCc;
    if (!prev || prev.channel !== m.channel || m.time - prev.time > this.pairWindowMs) return null;
    const lo = Math.min(prev.number, m.number);
    const hi = Math.max(prev.number, m.number);
    if (hi - lo !== 32 || lo > 31) return null;
    const p = { msb: lo, lsb: hi, count: 1 };
    this.pairs.set(`${m.channel}:${lo}`, p);
    this.stats.delete(`cc:${m.channel}:${lo}`);
    this.stats.delete(`cc:${m.channel}:${hi}`);
    return p;
  }

  private capture(m: MidiMessage, midi: MidiMatch, transform: MappingTransform, analysis: LearnAnalysis): RichLearnCapture {
    const suggestion: Partial<MappingEntry> = { midi, layer: '' };
    if (Object.keys(transform).length) suggestion.transform = transform;
    return { message: m, suggestion, analysis };
  }
}

function rate(st: Stat): number {
  if (st.times.length < 2) return 0;
  const span = st.times[st.times.length - 1] - st.times[0];
  return span > 0 ? ((st.times.length - 1) * 1000) / span : 0;
}

/** Classify a history of 7-bit CC values from one source. */
export function classifyCcValues(values: number[], ratePerSec: number, jogRate = 40): Omit<LearnAnalysis, 'messages' | 'ratePerSec'> {
  const n = values.length;
  const distinct = new Set(values);
  if (n === 0) return { kind: 'unknown', confidence: 0, reason: 'no data' };
  // button: only 0 and one high value
  if ([...distinct].every((v) => v === 0 || v >= 64) && distinct.size <= 2 && (distinct.has(0) || n === 1)) {
    if (n === 1 && !distinct.has(127)) return { kind: 'unknown', confidence: 0.2, reason: 'single CC value; move the control more' };
    return { kind: 'button', confidence: distinct.size === 2 ? 0.85 : 0.4, reason: 'CC toggles between 0 and a high value' };
  }
  let repeats = 0;
  let smooth = 0;
  for (let i = 1; i < n; i++) {
    const d = values[i] - values[i - 1];
    if (d === 0) repeats++;
    if (d !== 0 && Math.abs(d) <= 8) smooth++;
  }
  const inR = (lo: number, hi: number) => values.filter((v) => v >= lo && v <= hi).length;
  const low = inR(1, 31); // small positive
  const twosNeg = inR(97, 127);
  const offNeg = inR(33, 63);
  const offPos = inR(65, 95);
  const clusteredRel = low + twosNeg === n || offNeg + offPos === n || low + offPos === n;
  const smoothFrac = n > 1 ? smooth / (n - 1) : 0;
  const twoClusters = (low > 0 && twosNeg > 0) || (offNeg > 0 && offPos > 0) || (low > 0 && offPos > 0);
  // absolute knobs essentially never repeat a value; a smooth run across 63→65 is an absolute knob
  const relative = n >= 2 && clusteredRel && (repeats > 0 || (twoClusters && smoothFrac < 0.7));
  if (relative) {
    let encoder: EncoderMode;
    if (low > 0 && offPos > 0) encoder = 'sign-bit';
    else if (offNeg + offPos === n) encoder = 'offset-64';
    else encoder = 'twos-complement';
    const isJog = ratePerSec >= jogRate && n >= 8;
    return { kind: isJog ? 'jog' : 'encoder', encoder, confidence: Math.min(0.95, 0.4 + n * 0.05), reason: `${isJog ? 'high-rate ' : ''}relative values (${encoder})` };
  }
  if (n >= 2 && smoothFrac >= 0.7) return { kind: 'absolute', confidence: Math.min(0.95, 0.4 + n * 0.08), reason: 'values move through neighbouring positions' };
  return { kind: n >= 3 ? 'absolute' : 'unknown', confidence: 0.3, reason: 'not enough evidence yet; keep moving the control' };
}

/** HID learn: suggestion for a driver field whose kind is known. */
export function suggestHid(deviceId: string, field: string, kind: 'button' | 'absolute' | 'relative' | 'jog', value: number): RichLearnCapture {
  const transform: MappingTransform = {};
  if (kind === 'absolute') transform.softTakeover = true;
  if (kind === 'jog') { transform.ticksPerRev = DEFAULT_TICKS_PER_REV; transform.sensitivity = 1; }
  const learnKind: LearnKind = kind === 'relative' ? 'encoder' : kind;
  return {
    message: null,
    hidField: { deviceId, field, value },
    suggestion: { hid: { field }, layer: '', ...(Object.keys(transform).length ? { transform } : {}) },
    analysis: { kind: learnKind, confidence: 0.8, reason: `HID ${kind} field`, messages: 1, ratePerSec: 0 },
  };
}
