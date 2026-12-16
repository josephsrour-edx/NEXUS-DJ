/** Documented HID report layouts shipped as JSON data. */
import type { HidLayout } from '../drivers';
import s2mk3 from './ni-traktor-s2-mk3.json';

export const BUILTIN_HID_LAYOUTS: HidLayout[] = [s2mk3 as unknown as HidLayout];
