/** 4-channel mixer: trim, 3-band EQ + kills, filter, FX assign, cue, VU, fader, crossfader assign; master section. */
import type { ChannelId, ChannelState, MasterState } from '../../core/types';
import { h, setText, Scope } from '../core/dom';
import type { Ui } from '../core/ui';
import { ctlButton, fader, knob } from '../widgets/controls';
import { vuMeter } from '../widgets/meter';
import { recorderPanel } from './recorder';

const eqFmt = (v: number) => {
  const b = v * 2 - 1;
  if (b <= -0.995) return 'KILL';
  if (b >= 0) return `+${(b * 6).toFixed(1)}`;
  return (20 * Math.log10(1 + b)).toFixed(1);
};
const bipFmt = (v: number) => { const b = Math.round((v * 2 - 1) * 100); return b === 0 ? '0' : `${b > 0 ? 'HP ' : 'LP '}${Math.abs(b)}`; };
const pctFmt = (v: number) => `${Math.round(v * 100)}`;

function channelStrip(u: Ui, scope: Scope, ch: ChannelId, compact: boolean): HTMLElement {
  const c = ch + 1;
  const id = (s: string) => `mixer.${c}.${s}`;
  const mx = u.app.engine.mixer;
  const get = (): ChannelState | null => { try { return mx.getChannel(ch); } catch { return null; } };
  const eqRow = (band: 'high' | 'mid' | 'low', label: string, key: 'eqHigh' | 'eqMid' | 'eqLow', kill: 'killHigh' | 'killMid' | 'killLow') =>
    h('div', { class: 'eq-row' },
      knob(u, scope, { id: id(`eq.${band}`), label, bipolar: true, size: 'sm', format: eqFmt, title: `Ch ${c} EQ ${band} (double-click = flat)`, read: () => { const s = get(); return s ? (s[key] + 1) / 2 : null; } }),
      ctlButton(u, scope, { id: id(`kill.${band}`), label: 'K', title: `Kill ${band}`, className: 'kill adv', lit: () => !!get()?.[kill] }));
  const xfLabel = h('span');
  const strip = h('div', { class: `ch-strip${compact ? ' compact' : ''}`, data: { ch: String(ch) } },
    h('div', { class: 'ch-num', text: String(c) }),
    Object.assign(knob(u, scope, { id: id('trim'), label: 'TRIM', size: 'sm', def: 2 / 3, title: `Ch ${c} trim (gain)`, format: () => { const s = get(); return s ? `${s.trim > 0 ? '+' : ''}${s.trim.toFixed(1)}` : ''; } }), { className: 'nx-knob sm trim adv' }),
    eqRow('high', 'HI', 'eqHigh', 'killHigh'),
    eqRow('mid', 'MID', 'eqMid', 'killMid'),
    eqRow('low', 'LOW', 'eqLow', 'killLow'),
    knob(u, scope, { id: id('filter'), label: 'FILTER', bipolar: true, size: 'sm', format: bipFmt, color: '#ffb21f', title: `Ch ${c} colour filter (left LPF, right HPF)`, read: () => { const s = get(); return s ? (s.filter + 1) / 2 : null; } }),
    h('div', { class: 'ch-fxassign adv' },
      ctlButton(u, scope, { id: `fx.1.assign.${c}`, label: 'FX1', title: `Assign channel ${c} to FX 1`, className: 'xs' }),
      ctlButton(u, scope, { id: `fx.2.assign.${c}`, label: 'FX2', title: `Assign channel ${c} to FX 2`, className: 'xs' })),
    ctlButton(u, scope, { id: id('cue'), label: 'CUE', title: `Ch ${c} headphone cue (PFL)`, className: 'pfl', lit: () => !!get()?.cue }),
    h('div', { class: 'ch-fader-row' },
      vuMeter(u, scope, { read: () => mx.getMeters().channels[ch], stereo: false, title: `Ch ${c} level` }),
      fader(u, scope, { id: id('fader'), className: 'ch-fader', title: `Ch ${c} fader`, read: () => get()?.fader ?? null })),
    ctlButton(u, scope, { id: id('xf_assign'), label: xfLabel, title: 'Crossfader assign (A / THRU / B)', className: 'xs xf-assign adv', lit: () => get()?.xfAssign !== 'THRU' }));
  scope.add(u.loop.add(() => {
    setText(xfLabel, get()?.xfAssign ?? 'THRU');
    strip.style.setProperty('--deck', u.deckColor(ch));
  }));
  return strip;
}

function masterSection(u: Ui, scope: Scope): HTMLElement {
  const mx = u.app.engine.mixer;
  const m = (): MasterState | null => { try { return mx.getMaster(); } catch { return null; } };
  return h('div', { class: 'master-sec' },
    h('div', { class: 'sec-title', text: 'MASTER' }),
    h('div', { class: 'master-vu' },
      vuMeter(u, scope, { read: () => mx.getMeters().master, stereo: true, className: 'tall', title: 'Master level (L/R)' })),
    h('div', { class: 'knob-row' },
      knob(u, scope, { id: 'mixer.master', label: 'MASTER', size: 'sm', def: 0.8, format: pctFmt, read: () => m()?.masterVolume ?? null }),
      Object.assign(knob(u, scope, { id: 'mixer.booth', label: 'BOOTH', size: 'sm', def: 0.8, format: pctFmt, read: () => m()?.boothVolume ?? null }), { className: 'nx-knob sm adv' })),
    h('div', { class: 'sec-title', text: 'PHONES' }),
    h('div', { class: 'knob-row' },
      knob(u, scope, { id: 'mixer.phones_mix', label: 'CUE/MST', size: 'sm', def: 0.5, title: 'Headphone mix: cue ↔ master', format: pctFmt, read: () => m()?.phonesMix ?? null }),
      knob(u, scope, { id: 'mixer.phones_vol', label: 'LEVEL', size: 'sm', def: 0.6, format: pctFmt, read: () => m()?.phonesVolume ?? null })),
    recorderPanel(u, scope));
}

export function crossfaderSection(u: Ui, scope: Scope): HTMLElement {
  const mx = u.app.engine.mixer;
  const el = h('div', { class: 'xf-sec' },
    h('span', { class: 'xf-side', text: 'A' }),
    fader(u, scope, { id: 'mixer.xfader', vertical: false, bipolar: true, className: 'xfader', title: 'Crossfader (double-click to centre)', read: () => { try { return (mx.getMaster().crossfader + 1) / 2; } catch { return null; } } }),
    h('span', { class: 'xf-side', text: 'B' }),
    Object.assign(knob(u, scope, { id: 'mixer.xf_curve', label: 'CURVE', size: 'xs', def: 0.5, title: 'Crossfader curve (smooth ↔ sharp cut)', format: () => { try { return mx.getMaster().xfCurve; } catch { return ''; } } }), { className: 'nx-knob xs adv' }),
    ctlButton(u, scope, { id: 'mixer.xf_reverse', label: 'REV', title: 'Crossfader reverse (hamster)', className: 'xs adv' }));
  return el;
}

export function mixerPanel(u: Ui, scope: Scope, channels: ChannelId[], compact = false): HTMLElement {
  const strips = h('div', { class: 'ch-strips', style: { gridTemplateColumns: `repeat(${channels.length}, minmax(0, 1fr))` } });
  for (const ch of channels) strips.append(channelStrip(u, scope, ch, compact));
  return h('section', { class: `mixer${compact ? ' compact' : ''}`, aria: { label: 'Mixer' } },
    h('div', { class: 'mixer-main' }, strips, masterSection(u, scope)),
    crossfaderSection(u, scope));
}
