export interface ExpectedControl { id: string; kind: string; bipolar?: boolean; owner: 'audio' | 'app' | 'ui' }
export const LOOP_SIZES: string[];
export const PAD_MODES: string[];
export function expectedControls(): ExpectedControl[];
export function diffControls(listed: { id: string; kind: string; bipolar?: boolean }[]): { expected: number; missing: ExpectedControl[]; wrongKind: { id: string; expected: string; got: string }[]; wrongBipolar: string[]; extra: string[] };
