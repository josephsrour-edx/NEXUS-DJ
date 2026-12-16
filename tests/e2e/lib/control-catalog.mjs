// Expected control ids, derived from docs/ARCHITECTURE.md "Control id catalog" (MUST be registered exactly).
// Shared by e2e (01-boot) and unit QA tests (profiles reference only real ids).
export const LOOP_SIZES = ['1_32', '1_16', '1_8', '1_4', '1_2', '1', '2', '4', '8', '16', '32'];
export const STEMS = ['vocals', 'drums', 'bass', 'melody'];
export const PAD_MODES = ['hotcue', 'savedloop', 'roll', 'sampler', 'slicer', 'beatjump', 'keyshift', 'custom'];

/** @returns {{ id: string, kind: string, bipolar?: boolean, owner: 'audio'|'app'|'ui' }[]} */
export function expectedControls() {
  const out = [];
  const add = (id, kind, owner, extra = {}) => out.push({ id, kind, owner, ...extra });
  for (let n = 1; n <= 4; n++) {
    const d = (name, kind, extra) => add(`deck.${n}.${name}`, kind, 'audio', extra);
    d('play', 'toggle'); d('cue', 'momentary'); d('cue_set', 'trigger'); d('restart', 'trigger');
    d('reverse', 'toggle'); d('brake', 'momentary'); d('spinback', 'trigger');
    d('sync', 'toggle'); d('master', 'trigger'); d('quantize', 'toggle'); d('keylock', 'toggle');
    d('slip', 'toggle'); d('vinyl', 'toggle'); d('censor', 'momentary');
    d('pitch', 'absolute', { bipolar: true }); d('pitch_bend_up', 'momentary'); d('pitch_bend_down', 'momentary'); d('tempo_range', 'trigger');
    d('jog', 'jog'); d('jog_touch', 'momentary'); d('jog_search', 'jog');
    for (let k = 1; k <= 8; k++) { d(`hotcue.${k}`, 'momentary'); d(`hotcue.${k}.delete`, 'trigger'); }
    d('memory_cue', 'trigger'); d('cue_prev', 'trigger'); d('cue_next', 'trigger');
    for (const x of ['loop_in', 'loop_out', 'reloop', 'loop_exit', 'loop_halve', 'loop_double']) d(x, 'trigger');
    d('autoloop', 'trigger'); d('loop_size', 'relative');
    for (const s of LOOP_SIZES) { d(`autoloop.${s}`, 'trigger'); d(`roll.${s}`, 'momentary'); }
    for (const x of ['loop_move_fwd', 'loop_move_back', 'beatjump_fwd', 'beatjump_back']) d(x, 'trigger');
    d('beatjump_size', 'relative');
    for (const x of ['keyshift_up', 'keyshift_down', 'keyshift_reset', 'eject', 'save_loop']) d(x, 'trigger');
    // app (architect)
    add(`deck.${n}.load`, 'trigger', 'app');
    for (let k = 1; k <= 8; k++) { add(`deck.${n}.pad.${k}`, 'momentary', 'app'); add(`deck.${n}.shift_pad.${k}`, 'momentary', 'app'); }
    for (const m of PAD_MODES) add(`deck.${n}.pad_mode.${m}`, 'trigger', 'app');
    for (const st of STEMS) { add(`deck.${n}.stem.${st}`, 'toggle', 'app'); add(`deck.${n}.stem.${st}.vol`, 'absolute', 'app'); }
    for (const x of ['acapella', 'instrumental', 'reset']) add(`deck.${n}.stem.${x}`, 'trigger', 'app');
  }
  for (let c = 1; c <= 4; c++) {
    const m = (name, kind, extra) => add(`mixer.${c}.${name}`, kind, 'audio', extra);
    m('trim', 'absolute'); for (const b of ['high', 'mid', 'low']) { m(`eq.${b}`, 'absolute', { bipolar: true }); m(`kill.${b}`, 'toggle'); }
    m('filter', 'absolute', { bipolar: true }); m('fader', 'absolute'); m('cue', 'toggle'); m('xf_assign', 'trigger');
  }
  add('mixer.xfader', 'absolute', 'audio', { bipolar: true });
  for (const x of ['master', 'booth', 'phones_vol', 'phones_mix', 'xf_curve', 'mic_vol']) add(`mixer.${x}`, 'absolute', 'audio');
  add('mixer.xf_reverse', 'toggle', 'audio');
  for (let u = 1; u <= 2; u++) {
    const f = (name, kind) => add(`fx.${u}.${name}`, kind, 'audio');
    f('on', 'toggle'); f('momentary', 'momentary'); f('drywet', 'absolute'); f('beats_up', 'trigger'); f('beats_down', 'trigger'); f('beats', 'relative'); f('type', 'relative');
    for (let k = 1; k <= 3; k++) { f(`slot.${k}.on`, 'toggle'); f(`slot.${k}.type`, 'relative'); for (let p = 1; p <= 3; p++) f(`slot.${k}.param.${p}`, 'absolute'); }
    for (let c = 1; c <= 4; c++) f(`assign.${c}`, 'toggle');
    f('assign.master', 'toggle');
  }
  for (let s = 1; s <= 16; s++) { add(`sampler.${s}.trigger`, 'momentary', 'audio'); add(`sampler.${s}.stop`, 'trigger', 'audio'); }
  add('sampler.volume', 'absolute', 'audio');
  add('app.record', 'toggle', 'audio');
  add('app.browser.scroll', 'relative', 'ui'); add('app.browser.up', 'trigger', 'ui'); add('app.browser.down', 'trigger', 'ui');
  add('app.browser.focus_next', 'trigger', 'ui'); add('app.layout.next', 'trigger', 'ui'); add('app.fullscreen', 'toggle', 'ui'); add('app.view.library', 'toggle', 'ui');
  return out;
}

/** Compare a registry listing ({id, kind, bipolar}) against the catalog. */
export function diffControls(listed) {
  const exp = expectedControls(); const byId = new Map(listed.map((d) => [d.id, d]));
  const missing = exp.filter((e) => !byId.has(e.id));
  const wrongKind = exp.filter((e) => byId.has(e.id) && byId.get(e.id).kind !== e.kind).map((e) => ({ id: e.id, expected: e.kind, got: byId.get(e.id).kind }));
  const wrongBipolar = exp.filter((e) => e.bipolar && byId.has(e.id) && !byId.get(e.id).bipolar).map((e) => e.id);
  const known = new Set(exp.map((e) => e.id));
  const extra = listed.filter((d) => !known.has(d.id)).map((d) => d.id);
  return { expected: exp.length, missing, wrongKind, wrongBipolar, extra };
}
