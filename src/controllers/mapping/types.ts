/**
 * Controller-module extensions of the shared contracts (optional fields only,
 * so every core `ControllerProfile` stays valid). See docs/INTERFACE_REQUESTS.md.
 */
import type { ControllerProfile, MappingEntry } from '../../core/types';

export interface HidFeedback {
  /** Output field name of the HID driver (e.g. 'deck1.play'). */
  field: string;
  kind: 'led' | 'value';
  /** Normalised output values written for led on/off (driver scales them). Default 1 / 0. */
  onValue?: number;
  offValue?: number;
}

export interface ExtMappingEntry extends MappingEntry {
  /** LED feedback for HID sources (core `feedback` is MIDI-only). */
  hidFeedback?: HidFeedback;
  /** Jog touch from a HID field (core `touch` is MIDI-only). */
  hidTouch?: { field: string };
}

export type ExtProfile = Omit<ControllerProfile, 'mappings'> & { mappings: ExtMappingEntry[] };

/** Rich per-device runtime info for diagnostics (superset of ControllerDeviceInfo). */
export const DEFAULT_TICKS_PER_REV = 128;
