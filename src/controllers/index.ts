/**
 * Public API of the controllers module (MIDI / HID).
 *
 *   const controllers = createControllerManager({ registry, storage, clock: () => engine.getMasterClock() });
 *   await controllers.init();
 */
import type { IControlRegistry } from '../core/types';
import { createManager, type ControllerManager, type ControllerManagerOptions } from './manager';

export function createControllerManager(opts: {
  registry: IControlRegistry;
  storage: { get<T>(k: string): Promise<T | undefined>; set<T>(k: string, v: T): Promise<void> };
} & Partial<Omit<ControllerManagerOptions, 'registry' | 'storage'>>): ControllerManager {
  return createManager(opts);
}

export type { ControllerManager, ControllerManagerOptions, DeviceDetails } from './manager';
export { LearnSession, type LearnState, type SelectOptions } from './learn/session';
export { LearnAnalyzer, classifyCcValues, type RichLearnCapture, type LearnAnalysis, type LearnKind } from './learn/heuristics';
export { MappingEngine } from './mapping/engine';
export { findConflicts, conflictsForCandidate, type Conflict } from './mapping/conflicts';
export { decodeRelative, absoluteValue, jogRevolutions, JogCalibrator, SoftTakeover } from './mapping/transform';
export type { ExtMappingEntry, ExtProfile, HidFeedback } from './mapping/types';
export { DEFAULT_TICKS_PER_REV } from './mapping/types';
export { describeMatch } from './mapping/match';
export { classifyMidi, describeMidi, MidiStreamParser } from './midi/parser';
export { Cc14Pairer } from './midi/cc14';
export { encodeMidi } from './midi/encode';
export { MidiClockOut, type ClockSource } from './midi/clock';
export { GenericHidDriver, LayoutHidDriver, HidDriverRegistry, GENERIC_HID_DRIVER_ID, type HidLayout } from './hid/drivers';
export { parseProfileJson, exportProfileJson, validateProfile, ProfileValidationError, PROFILE_SCHEMA_VERSION } from './profiles/schema';
export { GENERIC_MIDI_PROFILE_ID, GENERIC_HID_PROFILE_ID } from './profiles/builtin';
