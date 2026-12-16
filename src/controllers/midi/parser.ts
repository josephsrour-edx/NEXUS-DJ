/**
 * Pure MIDI 1.0 parsing (no browser APIs; runs in Node).
 *
 * - `classifyMidi()` turns ONE complete message (what Web MIDI delivers per
 *   `midimessage` event) into a `MidiMessage`.
 * - `MidiStreamParser` parses a RAW byte stream (serial / native transports /
 *   recorded dumps) including running status, real-time bytes interleaved
 *   anywhere (even inside sysex), system common messages and sysex.
 */
import type { MidiMessage, MidiMessageType } from '../../core/types';

export interface MidiMeta { deviceId: string; deviceName: string; time: number }

/** Data bytes expected after a channel-voice status (high nibble). */
const CHANNEL_DATA_LEN: Record<number, number> = { 0x8: 2, 0x9: 2, 0xa: 2, 0xb: 2, 0xc: 1, 0xd: 1, 0xe: 2 };
/** Data bytes expected after a system-common status. */
const SYSTEM_COMMON_LEN: Record<number, number> = { 0xf1: 1, 0xf2: 2, 0xf3: 1, 0xf6: 0 };

export const MIDI_CLOCK = 0xf8;
export const MIDI_START = 0xfa;
export const MIDI_CONTINUE = 0xfb;
export const MIDI_STOP = 0xfc;

/** Classify one complete MIDI message. Unknown / malformed input yields type 'other'. */
export function classifyMidi(data: Uint8Array, meta: MidiMeta): MidiMessage {
  const base = { deviceId: meta.deviceId, deviceName: meta.deviceName, time: meta.time, data };
  if (data.length === 0) return { ...base, type: 'other', channel: -1, number: -1, value: 0 };
  const status = data[0];
  if (status < 0x80) return { ...base, type: 'other', channel: -1, number: -1, value: 0 };
  if (status >= 0xf0) {
    let type: MidiMessageType = 'other';
    let value = 0;
    switch (status) {
      case 0xf0: type = 'sysex'; value = data.length; break;
      case MIDI_CLOCK: type = 'clock'; break;
      case MIDI_START: type = 'start'; break;
      case MIDI_CONTINUE: type = 'continue'; break;
      case MIDI_STOP: type = 'stop'; break;
      case 0xf2: value = ((data[2] ?? 0) << 7) | (data[1] ?? 0); break; // song position (other)
      default: value = data[1] ?? 0;
    }
    return { ...base, type, channel: -1, number: -1, value };
  }
  const hi = status >> 4;
  const channel = status & 0x0f;
  const d1 = data[1] ?? 0;
  const d2 = data[2] ?? 0;
  switch (hi) {
    case 0x8: return { ...base, type: 'noteoff', channel, number: d1, value: d2 };
    case 0x9: return { ...base, type: d2 === 0 ? 'noteoff' : 'noteon', channel, number: d1, value: d2 };
    case 0xa: return { ...base, type: 'polyaftertouch', channel, number: d1, value: d2 };
    case 0xb: return { ...base, type: 'cc', channel, number: d1, value: d2 };
    case 0xc: return { ...base, type: 'program', channel, number: d1, value: d1 };
    case 0xd: return { ...base, type: 'aftertouch', channel, number: -1, value: d1 };
    case 0xe: return { ...base, type: 'pitchbend', channel, number: -1, value: (d2 << 7) | d1, hiRes: true };
    default: return { ...base, type: 'other', channel, number: -1, value: 0 };
  }
}

/**
 * Raw byte-stream parser with running status.
 * Feed arbitrary chunks; complete messages are delivered through `onMessage`.
 */
export class MidiStreamParser {
  private running = 0; // running status byte (channel voice only)
  private buf: number[] = [];
  private need = 0;
  private sysex: number[] | null = null;
  private readonly maxSysex: number;

  constructor(private meta: Omit<MidiMeta, 'time'>, private onMessage: (m: MidiMessage) => void, opts: { maxSysex?: number } = {}) {
    this.maxSysex = opts.maxSysex ?? 65536;
  }

  reset(): void { this.running = 0; this.buf = []; this.need = 0; this.sysex = null; }

  push(bytes: ArrayLike<number>, time: number): void {
    for (let i = 0; i < bytes.length; i++) this.byte(bytes[i] & 0xff, time);
  }

  private emit(arr: number[], time: number) {
    this.onMessage(classifyMidi(Uint8Array.from(arr), { ...this.meta, time }));
  }

  private byte(b: number, time: number) {
    // Real-time messages may appear anywhere and do not affect running status or sysex.
    if (b >= 0xf8) { this.emit([b], time); return; }
    if (this.sysex) {
      if (b === 0xf7) { this.sysex.push(b); this.emit(this.sysex, time); this.sysex = null; return; }
      if (b < 0x80) { if (this.sysex.length < this.maxSysex) this.sysex.push(b); return; }
      // Any other status byte terminates an unterminated sysex (emit what we have).
      this.emit(this.sysex, time);
      this.sysex = null;
    }
    if (b === 0xf0) { this.sysex = [b]; this.running = 0; this.buf = []; this.need = 0; return; }
    if (b >= 0xf0) {
      // System common clears running status.
      this.running = 0;
      const len = SYSTEM_COMMON_LEN[b];
      if (len === undefined) { this.emit([b], time); this.buf = []; this.need = 0; return; } // undefined/0xf7 stray
      if (len === 0) { this.emit([b], time); this.buf = []; this.need = 0; return; }
      this.buf = [b]; this.need = len; return;
    }
    if (b >= 0x80) {
      this.running = b;
      this.buf = [b];
      this.need = CHANNEL_DATA_LEN[b >> 4];
      return;
    }
    // data byte
    if (this.buf.length === 0) {
      if (!this.running) return; // stray data with no status: drop
      this.buf = [this.running];
      this.need = CHANNEL_DATA_LEN[this.running >> 4];
    }
    this.buf.push(b);
    if (this.buf.length - 1 >= this.need) {
      this.emit(this.buf, time);
      this.buf = [];
    }
  }
}

/** Human readable one-line description (for the monitor UI). */
export function describeMidi(m: MidiMessage): string {
  const hex = [...m.data.slice(0, 16)].map((b) => b.toString(16).padStart(2, '0')).join(' ') + (m.data.length > 16 ? ' …' : '');
  const ch = m.channel >= 0 ? ` ch${m.channel + 1}` : '';
  const num = m.number >= 0 ? ` #${m.number}` : '';
  return `${m.type}${ch}${num} = ${m.value}${m.hiRes ? ' (14-bit)' : ''}  [${hex}]`;
}
