/** Built-in profiles shipped as JSON data (no mappings in code). */
import type { ExtProfile } from '../mapping/types';
import genericMidi from './generic-midi.json';
import genericHid from './generic-hid.json';
import template2to4 from './template-2deck-4deck.json';
import casioXwDj1 from './casio-xw-dj1.json';
import s2mk3 from './ni-traktor-s2-mk3.json';

export const BUILTIN_PROFILES: ExtProfile[] = [genericMidi, genericHid, template2to4, casioXwDj1, s2mk3] as unknown as ExtProfile[];
export const GENERIC_MIDI_PROFILE_ID = 'builtin.generic-midi';
export const GENERIC_HID_PROFILE_ID = 'builtin.generic-hid';
